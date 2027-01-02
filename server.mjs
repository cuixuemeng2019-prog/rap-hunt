import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname);
const PORT = Number(process.env.PORT || 8080);

const LIVE_DATA_FILES = new Set(['news.json', 'flash.json', 'releases.json', 'reviews.json', 'concerts.json', 'mvs.json']);
const RAW_DATA_BASE = 'https://raw.githubusercontent.com/cuixuemeng2019-prog/rap-hunt/main/data/';
const DATA_CACHE_TTL_MS = 3 * 60 * 1000;
const dataCache = new Map();
const refreshingPromises = new Map();
const staticCache = new Map();

const BLOCKED_FILES = new Set([
  'server.mjs',
  'package.json',
  'package-lock.json',
  'firestore.rules',
  'firebase-blueprint.json',
  '.firebaserc',
  '.gcloudignore',
  '.gitignore',
  'requirements.txt',
]);

const BLOCKED_PREFIXES = ['.git', '.github', 'scripts', 'cloudflare-cron', '__pycache__', '.venv', 'venv'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wsz': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt', '.xml']);

function buildCompressedEntry(rawBuf, compressible) {
  const etag = `"${crypto.createHash('sha1').update(rawBuf).digest('hex').slice(0, 16)}"`;
  if (!compressible || rawBuf.length < 512) {
    return { raw: rawBuf, br: null, gz: null, etag };
  }
  const br = zlib.brotliCompressSync(rawBuf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
  });
  const gz = zlib.gzipSync(rawBuf, { level: 6 });
  return { raw: rawBuf, br, gz, etag };
}

function sendEntry(req, res, entry, { contentType, cacheControl }) {
  const baseHeaders = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    ETag: entry.etag,
    'X-Content-Type-Options': 'nosniff',
  };
  if (entry.br || entry.gz) {
    baseHeaders.Vary = 'Accept-Encoding';
  }

  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch.includes(entry.etag)) {
    res.writeHead(304, baseHeaders);
    res.end();
    return;
  }

  const acceptEnc = String(req.headers['accept-encoding'] || '');
  let body = entry.raw;
  if (entry.br && /\bbr\b/i.test(acceptEnc)) {
    body = entry.br;
    baseHeaders['Content-Encoding'] = 'br';
  } else if (entry.gz && /\bgzip\b/i.test(acceptEnc)) {
    body = entry.gz;
    baseHeaders['Content-Encoding'] = 'gzip';
  }

  baseHeaders['Content-Length'] = String(body.length);
  res.writeHead(200, baseHeaders);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function refreshLiveDataInBackground(filename) {
  if (refreshingPromises.has(filename)) {
    return refreshingPromises.get(filename);
  }
  const task = (async () => {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const resp = await fetch(`${RAW_DATA_BASE}${filename}?t=${Date.now()}`, {
          signal: controller.signal,
          cache: 'no-store',
          headers: { 'User-Agent': 'DopeMusicCN-CloudRun/1.0' },
        });
        clearTimeout(timer);
        if (resp.ok) {
          const buf = Buffer.from(await resp.arrayBuffer());
          JSON.parse(buf.toString('utf8'));
          const entry = buildCompressedEntry(buf, true);
          dataCache.set(filename, { entry, fetchedAt: Date.now() });
          return;
        }
      } catch {
        // Retry once on transient upstream error
      }
    }
  })().finally(() => {
    refreshingPromises.delete(filename);
  });
  refreshingPromises.set(filename, task);
  return task;
}

async function getLiveDataEntry(filename, { force = false } = {}) {
  const now = Date.now();
  const cached = dataCache.get(filename);
  if (cached) {
    if (force || cached.fetchedAt === 0) {
      await refreshLiveDataInBackground(filename);
      return dataCache.get(filename).entry;
    }
    // Stale-While-Revalidate in memory: return warm live cache immediately, refresh upstream asynchronously
    if (now - cached.fetchedAt >= DATA_CACHE_TTL_MS) {
      refreshLiveDataInBackground(filename);
    }
    return cached.entry;
  }

  // Fallback: load local bundled JSON, then await live GitHub refresh before serving
  const localBuf = await fs.readFile(path.join(ROOT, 'data', filename));
  const entry = buildCompressedEntry(localBuf, true);
  dataCache.set(filename, { entry, fetchedAt: 0 });
  await refreshLiveDataInBackground(filename);
  return dataCache.get(filename).entry;
}

async function prewarmDataCache() {
  await Promise.all(
    [...LIVE_DATA_FILES].map(async (filename) => {
      try {
        const localBuf = await fs.readFile(path.join(ROOT, 'data', filename));
        const entry = buildCompressedEntry(localBuf, true);
        dataCache.set(filename, { entry, fetchedAt: 0 });
        await refreshLiveDataInBackground(filename);
      } catch {
        // Ignore missing local file
      }
    })
  );
}

async function getStaticEntry(absPath, ext, stat) {
  const cached = staticCache.get(absPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.entry;
  }
  const rawBuf = await fs.readFile(absPath);
  const entry = buildCompressedEntry(rawBuf, COMPRESSIBLE_EXTS.has(ext));
  staticCache.set(absPath, { mtimeMs: stat.mtimeMs, size: stat.size, entry });
  return entry;
}

const ALLOWED_IMG_DOMAINS = [
  'twimg.com',
  'dzcdn.net',
  'mzstatic.com',
  'scdn.co',
  'discogs.com',
  'archive.org',
  'hiphopa.net',
  'respecta.is',
  'fastly.net',
  'wikimedia.org',
  'wikipedia.org',
  'ytimg.com',
  'ggpht.com',
  'googleusercontent.com',
  'allhiphop.com',
  'hiphopmagz.com',
  'townsquare.media',
  'pitchfork.com',
  'rollingstone.com',
  'blackamericaweb.com',
  'hiphopdx.com',
  'hotnewhiphop.com',
  'xxlmag.com',
  'complex.com',
  'thefader.com',
  'stereogum.com',
  'consequence.net',
  'billboard.com',
  'rapradar.com',
  'rapreviews.com',
  'undergroundhiphopblog.com',
  'assetcdn.net',
  'uproxx.com',
  'vibe.com',
  'thesource.com',
  's3.amazonaws.com',
  'cloudfront.net',
  'wp.com',
  'gravatar.com',
  'substackcdn.com',
  'imgur.com',
  'revolt.tv',
  'aem.live',
  'hnhh.co',
  'ticketm.net',
  'ticketmaster.co.uk',
  'ticketmaster.com',
  'ticketmaster.eu',
  'showstart.com',
  'rollingloud.com',
  'campingworldstadium.com',
  'livenation.com',
  's3.eu-west-1.amazonaws.com',
  'static.pollstar.com',
  'latfro.com',
  'flavourmag.co.uk',
  'fabukmagazine.com',
  'ticketline.pt',
  'brightonandsoutheastmusic.uk',
  'legendofthesnowman.com',
  'images.bubbleup.com',
  'img.cooplive.com',
  'fusicology.com',
  'website-files.com',
  'bizzle-entertainment.co.uk',
  'wtlcfm.com',
  'hdslb.com',
  'bilivideo.com',
];

const IMG_CACHE_MAX_ENTRIES = 180;
const IMG_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const IMG_MAX_SINGLE_BYTES = 6 * 1024 * 1024;
const imgCache = new Map();
let imgCacheTotalBytes = 0;

function isAllowedImageHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) {
    return false;
  }
  return ALLOWED_IMG_DOMAINS.some((dom) => h === dom || h.endsWith(`.${dom}`));
}

function getCachedImage(key) {
  const hit = imgCache.get(key);
  if (!hit) return null;
  imgCache.delete(key);
  imgCache.set(key, hit);
  return hit;
}

function setCachedImage(key, value) {
  if (value.buf.length > 2 * 1024 * 1024) return;
  if (imgCache.has(key)) {
    imgCacheTotalBytes -= imgCache.get(key).buf.length;
    imgCache.delete(key);
  }
  while (
    imgCache.size >= IMG_CACHE_MAX_ENTRIES ||
    imgCacheTotalBytes + value.buf.length > IMG_CACHE_MAX_BYTES
  ) {
    const oldestKey = imgCache.keys().next().value;
    if (!oldestKey) break;
    imgCacheTotalBytes -= imgCache.get(oldestKey).buf.length;
    imgCache.delete(oldestKey);
  }
  imgCache.set(key, value);
  imgCacheTotalBytes += value.buf.length;
}

async function _fetchSingleImageUrl(urlObj, { allowRedirectCheck = true, extraAllowedHost = '' } = {}) {
  let currentUrl = urlObj;
  for (let hop = 0; hop < 4; hop += 1) {
    if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') return null;
    const hostOk =
      isAllowedImageHost(currentUrl.hostname) ||
      (extraAllowedHost && currentUrl.hostname.toLowerCase() === extraAllowedHost);
    if (allowRedirectCheck && !hostOk) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    };
    if (currentUrl.hostname.endsWith('showstart.com')) {
      headers.Referer = 'https://www.showstart.com/';
    } else if (currentUrl.hostname.endsWith('hdslb.com') || currentUrl.hostname.endsWith('bilivideo.com')) {
      headers.Referer = 'https://www.bilibili.com/';
    } else if (
      currentUrl.hostname.endsWith('hiphopa.net') ||
      currentUrl.hostname.endsWith('respecta.is') ||
      currentUrl.hostname.endsWith('allhiphop.com')
    ) {
      headers.Referer = `${currentUrl.origin}/`;
    }

    let resp;
    try {
      resp = await fetch(currentUrl.toString(), {
        signal: controller.signal,
        redirect: 'manual',
        headers,
      });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) return null;
      currentUrl = new URL(loc, currentUrl);
      continue;
    }

    if (!resp.ok) return null;
    const contentType = String(resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) return null;

    const contentLen = Number(resp.headers.get('content-length') || 0);
    if (contentLen > IMG_MAX_SINGLE_BYTES) return null;

    let buf;
    try {
      buf = Buffer.from(await resp.arrayBuffer());
    } catch {
      return null;
    }
    if (!buf.length || buf.length > IMG_MAX_SINGLE_BYTES) return null;

    const etag = `"${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}"`;
    return { buf, contentType, etag };
  }
  return null;
}

const PHOTON_FIRST_HOSTS = ['hiphopa.net'];
const IMG_WIDTH_BUCKETS = [120, 240, 480, 720, 1200];

function normalizeImageWidth(rawW) {
  const n = Number(rawW);
  if (!Number.isFinite(n) || n <= 0) return 0;
  for (const b of IMG_WIDTH_BUCKETS) {
    if (n <= b) return b;
  }
  return IMG_WIDTH_BUCKETS[IMG_WIDTH_BUCKETS.length - 1];
}

function buildNativeResizedUrl(target, width) {
  if (!width) return null;
  const host = target.hostname.toLowerCase();
  const s = target.toString();
  if (host.endsWith('dzcdn.net') && /\/\d+x\d+-/.test(target.pathname)) {
    const sz = width <= 250 ? 250 : width <= 500 ? 500 : 1000;
    if (sz < 1000) return new URL(s.replace(/\/\d+x\d+-/, `/${sz}x${sz}-`));
  }
  if (host.endsWith('mzstatic.com') && /\/\d+x\d+bb\./i.test(target.pathname)) {
    const sz = Math.min(width, 720);
    return new URL(s.replace(/\/\d+x\d+bb\./i, `/${sz}x${sz}bb.`));
  }
  if (host === 'pbs.twimg.com' && target.pathname.startsWith('/media/')) {
    const u = new URL(s);
    u.searchParams.set('name', width <= 480 ? 'small' : 'medium');
    return u;
  }
  if (host.endsWith('showstart.com') && target.pathname.startsWith('/img/')) {
    const u = new URL(`${target.origin}${target.pathname}`);
    u.search = `imageMogr2/thumbnail/${width}x`;
    return u;
  }
  return null;
}

async function fetchAllowlistedImage(rawUrl, { width = 0 } = {}) {
  let target;
  try {
    target = new URL(rawUrl);
  } catch {
    return null;
  }
  if ((target.protocol !== 'http:' && target.protocol !== 'https:') || !isAllowedImageHost(target.hostname)) {
    return null;
  }

  const hostLower = target.hostname.toLowerCase();
  const preferCdnFirst = PHOTON_FIRST_HOSTS.some((dom) => hostLower === dom || hostLower.endsWith(`.${dom}`));

  if (width > 0) {
    // 1) Fast native CDN resize when supported (dzcdn, mzstatic, pbs.twimg)
    const nativeResized = buildNativeResizedUrl(target, width);
    if (nativeResized && !preferCdnFirst) {
      const viaNative = await _fetchSingleImageUrl(nativeResized, { allowRedirectCheck: true });
      if (viaNative) return viaNative;
    }

    // 2) On-the-fly resize + WebP compression via wsrv.nl (never enlarges smaller images)
    try {
      const wsrvResizeUrl = new URL(
        `https://wsrv.nl/?url=${encodeURIComponent(`${target.host}${target.pathname}${target.search}`)}&w=${width}&output=webp&q=80&we`
      );
      const viaWsrvResize = await _fetchSingleImageUrl(wsrvResizeUrl, {
        allowRedirectCheck: true,
        extraAllowedHost: 'wsrv.nl',
      });
      if (viaWsrvResize) return viaWsrvResize;
    } catch {
      // Ignore fallback error
    }

    // 3) Photon CDN resize fallback
    if (!hostLower.endsWith('wp.com')) {
      try {
        const sep = target.search ? '&' : '?';
        const photonResizeUrl = new URL(
          `https://i0.wp.com/${target.host}${target.pathname}${target.search}${sep}w=${width}&quality=80`
        );
        const viaPhotonResize = await _fetchSingleImageUrl(photonResizeUrl, { allowRedirectCheck: true });
        if (viaPhotonResize) return viaPhotonResize;
      } catch {
        // Ignore fallback error
      }
    }
  }

  if (!preferCdnFirst) {
    const direct = await _fetchSingleImageUrl(target, { allowRedirectCheck: true });
    if (direct) return direct;
  }

  // Fallback via WordPress Photon CDN (i0.wp.com) when origin blocks datacenter IPs (e.g. hiphopa.net, allhiphop.com)
  if (!hostLower.endsWith('wp.com')) {
    try {
      const photonUrl = new URL(`https://i0.wp.com/${target.host}${target.pathname}${target.search}`);
      const viaPhoton = await _fetchSingleImageUrl(photonUrl, { allowRedirectCheck: true });
      if (viaPhoton) return viaPhoton;
    } catch {
      // Ignore fallback error
    }
  }

  // Secondary fallback via wsrv.nl for already-allowlisted origins
  try {
    const wsrvUrl = new URL(`https://wsrv.nl/?url=${encodeURIComponent(`${target.host}${target.pathname}${target.search}`)}`);
    const viaWsrv = await _fetchSingleImageUrl(wsrvUrl, {
      allowRedirectCheck: true,
      extraAllowedHost: 'wsrv.nl',
    });
    if (viaWsrv) return viaWsrv;
  } catch {
    // Ignore fallback error
  }

  if (preferCdnFirst) {
    const direct = await _fetchSingleImageUrl(target, { allowRedirectCheck: true });
    if (direct) return direct;
  }
  return null;
}

async function handleImageProxy(req, res, reqUrl) {
  const rawUrl = (reqUrl.searchParams.get('url') || '').trim();
  if (!rawUrl || rawUrl.length > 2048) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Invalid URL');
    return;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !isAllowedImageHost(parsed.hostname)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden Host');
    return;
  }

  const width = normalizeImageWidth(reqUrl.searchParams.get('w'));
  const cacheKey = width ? `${parsed.toString()}|w=${width}` : parsed.toString();
  let img = getCachedImage(cacheKey);
  if (!img) {
    try {
      img = await fetchAllowlistedImage(parsed.toString(), { width });
    } catch {
      img = null;
    }
    if (!img) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Image Upstream Failed');
      return;
    }
    setCachedImage(cacheKey, img);
  }

  const headers = {
    'Content-Type': img.contentType,
    'Cache-Control': 'public, max-age=604800, immutable',
    ETag: img.etag,
    'X-Content-Type-Options': 'nosniff',
  };
  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch.includes(img.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  headers['Content-Length'] = String(img.buf.length);
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : img.buf);
}

let releasesIndexCache = { etag: '', list: [], liteList: [], byId: new Map(), newTotal: 0, classicTotal: 0 };

function isReleaseClassicItem(item) {
  const minNewYear = new Date().getFullYear() - 1;
  const rawYear = String((item?.release_details && item.release_details.year) || '').trim();
  const years = rawYear.match(/\b(19|20)\d{2}\b/g);
  if (years && years.length) {
    const earliest = Math.min(...years.map(Number));
    return earliest < minNewYear;
  }
  const pub = String(item?.published_at || '');
  const m = pub.match(/^(19|20)\d{2}/);
  if (m) return Number(m[0]) < minNewYear;
  return false;
}

function toLiteRelease(item) {
  const rd = item && typeof item.release_details === 'object' && item.release_details ? item.release_details : null;
  const liteRd = rd
    ? {
        ...(rd.year ? { year: rd.year } : {}),
        ...(rd.genre ? { genre: rd.genre } : {}),
        ...(rd.artist ? { artist: rd.artist } : {}),
      }
    : undefined;
  return {
    id: item.id || item.url,
    url: item.url,
    title: item.title,
    artist: item.artist || '',
    source: item.source || '',
    published_at: item.published_at || '',
    summary: item.summary || '',
    image: item.image || null,
    image_type: item.image_type || 'none',
    release_type: item.release_type || 'Album',
    tags: Array.isArray(item.tags) ? item.tags : [],
    category: 'release',
    ...(liteRd && Object.keys(liteRd).length ? { release_details: liteRd } : {}),
    ...(item.spotify_id ? { spotify_id: item.spotify_id } : {}),
    ...(item.netease_id ? { netease_id: item.netease_id } : {}),
    _lite: true,
  };
}

async function getReleasesIndex({ force = false } = {}) {
  const entry = await getLiveDataEntry('releases.json', { force });
  if (releasesIndexCache.etag === entry.etag && releasesIndexCache.list.length) {
    return releasesIndexCache;
  }
  const parsed = JSON.parse(entry.raw.toString('utf8'));
  const list = Array.isArray(parsed) ? parsed : [];
  const byId = new Map();
  const liteList = [];
  let newTotal = 0;
  let classicTotal = 0;

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const key = String(item.url || item.id || '');
    if (key) byId.set(key, item);
    if (item.id && String(item.id) !== key) byId.set(String(item.id), item);
    if (isReleaseClassicItem(item)) classicTotal += 1;
    else newTotal += 1;
    liteList.push(toLiteRelease(item));
  }

  releasesIndexCache = { etag: entry.etag, list, liteList, byId, newTotal, classicTotal };
  return releasesIndexCache;
}

async function handleReleasesListApi(req, res, reqUrl) {
  const forceRefresh = reqUrl.searchParams.has('t');
  const idx = await getReleasesIndex({ force: forceRefresh });
  const page = Math.max(1, Number.parseInt(reqUrl.searchParams.get('page') || '1', 10) || 1);
  const size = Math.min(100, Math.max(1, Number.parseInt(reqUrl.searchParams.get('size') || '24', 10) || 24));
  const group = String(reqUrl.searchParams.get('group') || 'all').toLowerCase();
  const q = String(reqUrl.searchParams.get('q') || '').trim().toLowerCase();

  let filtered = idx.liteList;
  if (group === 'new') {
    filtered = filtered.filter((it) => !isReleaseClassicItem(it));
  } else if (group === 'classic') {
    filtered = filtered.filter((it) => isReleaseClassicItem(it));
  }
  if (q) {
    filtered = filtered.filter((it) => {
      const hay = [
        it.title,
        it.artist,
        it.summary,
        it.source,
        it.release_details?.artist,
        it.release_details?.genre,
        it.release_details?.year,
        ...(it.tags || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  const total = filtered.length;
  const start = (page - 1) * size;
  const items = filtered.slice(start, start + size);
  const payload = {
    total,
    allTotal: idx.liteList.length,
    newTotal: idx.newTotal,
    classicTotal: idx.classicTotal,
    page,
    size,
    hasMore: start + items.length < total,
    items,
  };
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  const entry = buildCompressedEntry(buf, true);
  sendEntry(req, res, entry, {
    contentType: 'application/json; charset=utf-8',
    cacheControl: forceRefresh ? 'no-store' : 'no-cache, must-revalidate',
  });
}

async function handleReleaseDetailApi(req, res, reqUrl) {
  const id = (reqUrl.searchParams.get('id') || '').trim();
  if (!id || id.length > 1024) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Missing release id' }));
    return;
  }
  const idx = await getReleasesIndex();
  const item = idx.byId.get(id);
  if (!item) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Release not found' }));
    return;
  }
  const buf = Buffer.from(JSON.stringify(item), 'utf8');
  const entry = buildCompressedEntry(buf, true);
  sendEntry(req, res, entry, {
    contentType: 'application/json; charset=utf-8',
    cacheControl: 'no-cache, must-revalidate',
  });
}

function send404(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

const RADIO_STATIONS = {
  hot108: {
    name: 'Hot 108 JAMZ',
    url: 'http://sc.hot108.com:4000/',
  },
  '181beat': {
    name: '181.FM The Beat',
    url: 'https://listen.181fm.com/181-beat_128k.mp3',
  },
  '181oldschool': {
    name: '181.FM Old School Hip-Hop',
    url: 'https://listen.181fm.com/181-oldschool_128k.mp3',
  },
  powerhitz: {
    name: 'PowerHitz 1Power',
    url: 'https://live.powerhitz.com/1power',
  },
  muzichub: {
    name: 'Hip Hop Muzic Hub',
    url: 'https://c11.radioboss.fm:8187/stream',
  },
};

async function handleRadioStreamProxy(req, res, reqUrl) {
  const stationId = String(reqUrl.searchParams.get('station') || '').trim().toLowerCase();
  const station = RADIO_STATIONS[stationId];
  if (!station) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Unknown station' }));
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range',
    });
    res.end();
    return;
  }

  if (typeof req.setTimeout === 'function') req.setTimeout(0);
  if (typeof res.setTimeout === 'function') res.setTimeout(0);
  if (req.socket && typeof req.socket.setNoDelay === 'function') {
    req.socket.setNoDelay(true);
  }

  const controller = new AbortController();
  const connectTimeout = setTimeout(() => controller.abort(), 12000);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(connectTimeout);
    try {
      controller.abort();
    } catch {
      // ignore
    }
  };
  res.on('close', () => {
    if (!res.writableEnded) cleanup();
  });

  try {
    const upstream = await fetch(station.url, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        Accept: 'audio/mpeg, audio/*;q=0.9, */*;q=0.5',
      },
    });
    clearTimeout(connectTimeout);

    if (!upstream.ok || (!upstream.body && req.method !== 'HEAD')) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        res.end('Radio stream unavailable');
      }
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'audio/mpeg';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store, no-cache',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    });
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.on('error', () => {
      try {
        res.end();
      } catch {
        // ignore
      }
    });
    res.on('close', () => {
      nodeStream.destroy();
      cleanup();
    });
    nodeStream.pipe(res);
  } catch {
    clearTimeout(connectTimeout);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      res.end('Radio stream error');
    } else {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
  }
}

const RADIO_NOW_CACHE = new Map();
const RADIO_NOW_INFLIGHT = new Map();
const RADIO_NOW_TTL_MS = 12 * 1000;

function cleanIcyStreamTitle(raw) {
  let s = String(raw || '').replace(/\0/g, '').trim();
  if (!s) return '';
  // Strip common station promo prefixes (e.g., Hot 108 app banner)
  s = s.replace(/^We\s+UPDATED\s+Our\s+Free\s+App\s*-\s*Download\s+Now\s+[^\s-]+\s*-\s*/i, '');
  s = s.replace(/\s{2,}/g, ' ').trim();
  return s;
}

async function probeRadioIcyTitle(station) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let reader = null;
  try {
    const upstream = await fetch(station.url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        'Icy-MetaData': '1',
      },
    });
    if (!upstream.ok || !upstream.body) return '';
    const metaInt = Number.parseInt(upstream.headers.get('icy-metaint') || '', 10);
    if (!Number.isFinite(metaInt) || metaInt <= 0 || metaInt > 262144) {
      return '';
    }

    reader = upstream.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    let targetBytes = metaInt + 1;
    let metaLen = -1;

    while (totalBytes < targetBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      chunks.push(Buffer.from(value));
      totalBytes += value.byteLength;
      if (metaLen < 0 && totalBytes >= metaInt + 1) {
        const merged = Buffer.concat(chunks, totalBytes);
        metaLen = merged[metaInt] * 16;
        targetBytes = metaInt + 1 + metaLen;
        if (metaLen === 0) break;
      }
    }

    if (metaLen > 0 && totalBytes >= metaInt + 1 + metaLen) {
      const merged = Buffer.concat(chunks, totalBytes);
      const metaRaw = merged.subarray(metaInt + 1, metaInt + 1 + metaLen).toString('utf8');
      const m = metaRaw.match(/StreamTitle='([\s\S]*?)';/i) || metaRaw.match(/StreamTitle='([^']*)'/i);
      return cleanIcyStreamTitle(m ? m[1] : '');
    }
    return '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
    }
    try {
      controller.abort();
    } catch {
      // ignore
    }
  }
}

async function handleRadioNowPlayingApi(req, res, reqUrl) {
  const stationId = String(reqUrl.searchParams.get('station') || '').trim().toLowerCase();
  const station = RADIO_STATIONS[stationId];
  if (!station) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ error: 'Unknown station' }));
    return;
  }

  const now = Date.now();
  const cached = RADIO_NOW_CACHE.get(stationId);
  if (cached && now - cached.fetchedAt < RADIO_NOW_TTL_MS) {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=10',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify(cached.payload));
    return;
  }

  let promise = RADIO_NOW_INFLIGHT.get(stationId);
  if (!promise) {
    promise = probeRadioIcyTitle(station)
      .then((title) => {
        const payload = {
          station: stationId,
          name: station.name,
          title,
          updatedAt: new Date().toISOString(),
        };
        RADIO_NOW_CACHE.set(stationId, { fetchedAt: Date.now(), payload });
        return payload;
      })
      .finally(() => {
        RADIO_NOW_INFLIGHT.delete(stationId);
      });
    RADIO_NOW_INFLIGHT.set(stationId, promise);
  }

  const payload = await promise;
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=10',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(payload));
}

const BILI_INFO_CACHE = new Map();
const BILI_INFO_TTL_MS = 10 * 60 * 1000;

function formatDurationLabel(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function extractBvidFromInput(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : '';
}

async function handleBiliInfoApi(req, res, reqUrl) {
  const raw = reqUrl.searchParams.get('bvid') || reqUrl.searchParams.get('url') || '';
  const bvid = extractBvidFromInput(raw);
  if (!bvid) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '无效的 B站 BV 号或链接' }));
    return;
  }

  const cached = BILI_INFO_CACHE.get(bvid);
  if (cached && Date.now() - cached.ts < BILI_INFO_TTL_MS) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
    res.end(JSON.stringify(cached.payload));
    return;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Referer: 'https://www.bilibili.com/',
      },
    });
    clearTimeout(timer);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = await resp.json();
    if (json.code !== 0 || !json.data) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: json.message || '未找到该 B站视频' }));
      return;
    }
    const d = json.data;
    const pic = String(d.pic || '').replace(/^http:\/\//i, 'https://');
    const payload = {
      ok: true,
      bvid: d.bvid || bvid,
      aid: d.aid || 0,
      cid: d.cid || 0,
      title: String(d.title || '').trim(),
      pic,
      duration: Number(d.duration) || 0,
      duration_label: formatDurationLabel(d.duration || 0),
      owner: String((d.owner && d.owner.name) || '').trim(),
      pubdate: Number(d.pubdate) || 0,
    };
    BILI_INFO_CACHE.set(bvid, { ts: Date.now(), payload });
    if (BILI_INFO_CACHE.size > 120) {
      const oldest = BILI_INFO_CACHE.keys().next().value;
      if (oldest) BILI_INFO_CACHE.delete(oldest);
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
    res.end(JSON.stringify(payload));
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: `拉取 B站信息失败：${err.message || err}` }));
  }
}

function parseRawLyricsInput(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  // 1) SRT format check
  if (/\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}/.test(text)) {
    const blocks = text.split(/\n{2,}/);
    const out = [];
    for (const blk of blocks) {
      const lines = blk.split('\n').map((s) => s.trim()).filter(Boolean);
      const timeIdx = lines.findIndex((l) => /\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(l));
      if (timeIdx === -1) continue;
      const m = lines[timeIdx].match(/(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/);
      if (!m) continue;
      const t = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
      const body = lines.slice(timeIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (body) out.push({ t: Math.round(t * 10) / 10, en: body });
    }
    if (out.length) return out.slice(0, 120);
  }

  // 2) LRC [mm:ss] or plain lines
  const rows = text.split('\n').map((s) => s.trim()).filter(Boolean);
  const out = [];
  let fallbackSec = 0;
  for (const row of rows) {
    if (/^\[(ti|ar|al|by|offset):/i.test(row)) continue;
    const m = row.match(/^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/);
    if (m) {
      const t = Number(m[1]) * 60 + Number(m[2]);
      const en = (m[3] || '').trim();
      if (en) out.push({ t: Math.round(t * 10) / 10, en });
      fallbackSec = Math.max(fallbackSec, t + 6);
    } else {
      out.push({ t: fallbackSec, en: row });
      fallbackSec += 8;
    }
  }
  return out.slice(0, 120);
}

async function readJsonBody(req, maxBytes = 96 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function handleMvAiPackageApi(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Gemini-Key',
    });
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: `请求体解析失败：${err.message}` }));
    return;
  }

  const artist = String(body.artist || '').trim();
  const song = String(body.song || '').trim();
  const director = String(body.director || '').trim();
  const year = String(body.year || '').trim();
  const parsedLines = parseRawLyricsInput(body.rawLyrics || '');

  const apiKey = String(process.env.GEMINI_API_KEY || req.headers['x-gemini-key'] || '').trim();
  if (!apiKey) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: false,
        needs_key: true,
        parsed_lines: parsedLines,
        error: '服务端未配置 GEMINI_API_KEY，请在输入框填入你的 Gemini API Key（仅保存在本地浏览器）后再试。',
      })
    );
    return;
  }

  const linesJson = JSON.stringify(parsedLines);
  const prompt = [
    '你是资深中文 Hip-Hop / 说唱音乐编辑与双语字幕译者（服务于 DopeMusicCN 网站）。',
    `请为这支说唱 MV 做高质量中文编辑包装：艺人=${artist || '未知'}，曲名=${song || '未知'}，年份=${year || '未知'}，导演=${director || '未知'}。`,
    '严格只返回一个 JSON 对象，不要包含 Markdown 代码块或任何额外解释，字段结构如下：',
    '{',
    '  "headline": "20-36字吸引人的中文编辑标题（格式如：艺人《曲名》：一句话核心亮点）",',
    '  "editorial": "80-150字编辑部导语与视觉/音乐亮点解析，克制专业，禁用夸张营销词与「熟肉」字样",',
    '  "lyrics": [',
    '    { "t": 秒数数字, "en": "原英文歌词", "zh": "地道自然的中文说唱语境翻译", "note_title": "仅在有典故/双关/采样时填写6-16字标题，否则空字符串", "note": "仅在有典故/双关/采样时填写30-80字中文拆解，否则空字符串" }',
    '  ]',
    '}',
    parsedLines.length
      ? `请逐条翻译下面 ${parsedLines.length} 句带时间戳歌词（保持 t 和 en 不变，挑选其中最有价值的 3-6 句补充 note_title 和 note）：\n${linesJson}`
      : '用户未提供歌词，请返回空 lyrics 数组 []，仅生成 headline 和 editorial。',
  ].join('\n');

  const models = [
    process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash',
  ];
  let lastErr = 'Gemini 调用失败';

  for (const model of [...new Set(models.filter(Boolean))]) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 35000);
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.35,
            responseMimeType: 'application/json',
          },
        }),
      });
      clearTimeout(timer);
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        lastErr = `Gemini (${model}) HTTP ${resp.status}: ${errText.slice(0, 160)}`;
        continue;
      }
      const data = await resp.json();
      const text =
        data?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('')
          .trim() || '';
      if (!text) {
        lastErr = `Gemini (${model}) 返回为空`;
        continue;
      }
      const cleaned = text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      const outLyrics = Array.isArray(parsed.lyrics)
        ? parsed.lyrics
            .filter((row) => row && (row.en || row.zh))
            .map((row, idx) => ({
              t: Number.isFinite(Number(row.t)) ? Number(row.t) : parsedLines[idx]?.t ?? idx * 8,
              en: String(row.en || parsedLines[idx]?.en || '').trim(),
              zh: String(row.zh || '').trim(),
              ...(row.note ? { note_title: String(row.note_title || '典故拆解').trim(), note: String(row.note).trim() } : {}),
            }))
        : parsedLines.map((l) => ({ t: l.t, en: l.en, zh: '' }));

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          model,
          headline: String(parsed.headline || `${artist}《${song}》`).trim(),
          editorial: String(parsed.editorial || '').trim(),
          lyrics: outLyrics,
        })
      );
      return;
    } catch (err) {
      lastErr = err.message || String(err);
    }
  }

  res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: false, error: lastErr, parsed_lines: parsedLines }));
}

const server = http.createServer(async (req, res) => {
  try {
    const method = req.method || 'GET';
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    let pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/api/mv/ai-package') {
      await handleMvAiPackageApi(req, res);
      return;
    }

    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    if (pathname === '/api/mv/bili-info') {
      await handleBiliInfoApi(req, res, reqUrl);
      return;
    }
    if (pathname === '/api/img') {
      await handleImageProxy(req, res, reqUrl);
      return;
    }
    if (pathname === '/api/radio') {
      await handleRadioStreamProxy(req, res, reqUrl);
      return;
    }
    if (pathname === '/api/radio/now') {
      await handleRadioNowPlayingApi(req, res, reqUrl);
      return;
    }
    if (pathname === '/api/releases') {
      await handleReleasesListApi(req, res, reqUrl);
      return;
    }
    if (pathname === '/api/release') {
      await handleReleaseDetailApi(req, res, reqUrl);
      return;
    }
    if (pathname === '/') pathname = '/index.html';
    if (pathname === '/auth' || pathname === '/login') pathname = '/auth.html';
    if (pathname === '/admin') pathname = '/admin.html';
    if (pathname === '/concerts') pathname = '/concerts.html';
    if (pathname === '/mv') pathname = '/mv.html';

    const cleanRel = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^[/\\]+/, '');
    if (!cleanRel || cleanRel.includes('\0')) {
      send404(res);
      return;
    }

    const segments = cleanRel.split(path.sep);
    if (segments.some((seg) => seg.startsWith('.') || BLOCKED_PREFIXES.includes(seg))) {
      send404(res);
      return;
    }
    if (segments.length === 1 && BLOCKED_FILES.has(segments[0])) {
      send404(res);
      return;
    }

    // Serve hourly-updated data JSONs with pre-compressed br/gzip, ETag 304, and non-blocking SWR
    if (segments.length === 2 && segments[0] === 'data' && LIVE_DATA_FILES.has(segments[1])) {
      const forceRefresh = reqUrl.searchParams.has('t');
      const entry = await getLiveDataEntry(segments[1], { force: forceRefresh });
      sendEntry(req, res, entry, {
        contentType: 'application/json; charset=utf-8',
        cacheControl: forceRefresh ? 'no-store' : 'no-cache, must-revalidate',
      });
      return;
    }

    const absPath = path.resolve(ROOT, cleanRel);
    if (!absPath.startsWith(ROOT + path.sep) && absPath !== ROOT) {
      send404(res);
      return;
    }

    const stat = await fs.stat(absPath);
    if (!stat.isFile()) {
      send404(res);
      return;
    }

    const ext = path.extname(absPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl =
      ext === '.html' || segments[0] === 'firebase-applet-config.json'
        ? 'no-cache'
        : ext === '.woff2' || ext === '.png' || ext === '.jpg' || ext === '.webp'
        ? 'public, max-age=604800, immutable'
        : 'public, max-age=300, stale-while-revalidate=86400';

    const entry = await getStaticEntry(absPath, ext, stat);
    sendEntry(req, res, entry, { contentType, cacheControl });
  } catch {
    send404(res);
  }
});

prewarmDataCache().finally(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`DopeMusicCN listening on http://0.0.0.0:${PORT}`);
  });
});

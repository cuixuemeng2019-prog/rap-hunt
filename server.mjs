import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname);
const PORT = Number(process.env.PORT || 8080);

const LIVE_DATA_FILES = new Set(['news.json', 'flash.json', 'releases.json', 'reviews.json']);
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
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg']);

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

function send404(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

const server = http.createServer(async (req, res) => {
  try {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    let pathname = decodeURIComponent(reqUrl.pathname);
    if (pathname === '/') pathname = '/index.html';
    if (pathname === '/auth' || pathname === '/login') pathname = '/auth.html';
    if (pathname === '/admin') pathname = '/admin.html';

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

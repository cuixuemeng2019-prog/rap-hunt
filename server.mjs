import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname);
const PORT = Number(process.env.PORT || 8080);

const LIVE_DATA_FILES = new Set(['news.json', 'flash.json', 'releases.json', 'reviews.json']);
const RAW_DATA_BASE = 'https://raw.githubusercontent.com/cuixuemeng2019-prog/rap-hunt/main/data/';
const DATA_CACHE_TTL_MS = 5 * 60 * 1000;
const dataCache = new Map();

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

const BLOCKED_PREFIXES = ['.git', '.github', 'scripts', '__pycache__', '.venv', 'venv'];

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

async function fetchLiveData(filename) {
  const now = Date.now();
  const cached = dataCache.get(filename);
  if (cached && now - cached.fetchedAt < DATA_CACHE_TTL_MS) {
    return cached.body;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(`${RAW_DATA_BASE}${filename}`, {
      signal: controller.signal,
      headers: { 'User-Agent': 'DopeMusicCN-CloudRun/1.0' },
    });
    clearTimeout(timer);
    if (resp.ok) {
      const buf = Buffer.from(await resp.arrayBuffer());
      JSON.parse(buf.toString('utf8'));
      dataCache.set(filename, { body: buf, fetchedAt: now });
      return buf;
    }
  } catch {
    // Fall back to cached or local JSON
  }
  if (cached) return cached.body;
  return fs.readFile(path.join(ROOT, 'data', filename));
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

    // Serve hourly-updated data JSONs from GitHub raw with 5-min cache and local fallback
    if (segments.length === 2 && segments[0] === 'data' && LIVE_DATA_FILES.has(segments[1])) {
      const body = await fetchLiveData(segments[1]);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=120',
      });
      res.end(method === 'HEAD' ? undefined : body);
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
        ? 'public, max-age=86400'
        : 'public, max-age=300';

    const body = await fs.readFile(absPath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(method === 'HEAD' ? undefined : body);
  } catch {
    send404(res);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DopeMusicCN listening on http://0.0.0.0:${PORT}`);
});

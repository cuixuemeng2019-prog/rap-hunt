import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
import {
  createXhsStudioState,
  openItemInXhsStudio,
  renderXhsStudioView,
} from './xhs-studio.js?v=20270102a';
import {
  createMvStudioState,
  renderMvStudioView,
} from './mv-studio.js?v=20270102a';

const ADMIN_EMAIL = 'cuixuemeng2019@gmail.com';
const CHANNELS = {
  news: { label: '官方资讯', commentType: 'news' },
  flash: { label: '实时X', commentType: 'flash' },
  releases: { label: '音乐分享', commentType: 'release' },
  reviews: { label: '乐评解析', commentType: 'review' },
  concerts: { label: '演出信息', commentType: 'news' },
};
const COMMENT_CHANNEL_LABELS = {
  news: '官方资讯',
  flash: '实时X',
  release: '音乐分享',
  review: '乐评解析',
};
const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

const HTTPS_URL_RE = /^https:\/\/[A-Za-z0-9_-]+([.][A-Za-z0-9_-]+)*(:[0-9]{1,5})?([/?#][^\s"'<>]*)?$/;
const HTTP_OR_HTTPS_RE = /^https?:\/\/[A-Za-z0-9_-]+([.][A-Za-z0-9_-]+)*(:[0-9]{1,5})?([/?#][^\s"'<>]*)?$/;

let auth = null;
let db = null;

const state = {
  user: null,
  isAdmin: false,
  loading: true,
  activeView: 'overview', // 'overview' | 'content' | 'users' | 'comments' | 'xhs' | 'mv'
  scraped: { news: [], flash: [], releases: [], reviews: [], concerts: [], mvs: [] },
  cmsItems: [],
  users: [],
  comments: [],
  banner: { text: '', type: 'ok' },
  contentFilter: { channel: 'news', status: 'all', q: '', limit: 40 },
  userFilter: { status: 'all', q: '' },
  commentFilter: { channel: 'all', status: 'all', q: '', authorId: '', authorLabel: '' },
  editor: null, // { kind: 'custom' | 'override', docId: string|null, existingDoc: object|null, scrapedItem: object|null }
  editingUser: null,
  xhs: createXhsStudioState(),
  mv: createMvStudioState(),
};

/* ==========================================
   THEME & HOST NORMALIZATION
   ========================================== */
function initTheme() {
  const saved = localStorage.getItem('raphunt_theme');
  const isDark = saved === 'dark';
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  const btn = document.getElementById('adminThemeToggle');
  if (btn) btn.textContent = isDark ? '☀' : '◐';
}

function toggleTheme() {
  const nextDark = document.documentElement.dataset.theme !== 'dark';
  document.documentElement.dataset.theme = nextDark ? 'dark' : 'light';
  localStorage.setItem('raphunt_theme', nextDark ? 'dark' : 'light');
  const btn = document.getElementById('adminThemeToggle');
  if (btn) btn.textContent = nextDark ? '☀' : '◐';
}

function normalizeLocalhost() {
  const u = new URL(window.location.href);
  if (u.hostname === '127.0.0.1') {
    u.hostname = 'localhost';
    window.location.replace(u.toString());
    return false;
  }
  return true;
}

/* ==========================================
   UTILITIES
   ========================================== */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAdminUser(u) {
  return Boolean(u && u.email === ADMIN_EMAIL && u.emailVerified);
}

function timestampToMs(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  const parsed = Date.parse(String(ts));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function formatDateTime(ts) {
  const ms = timestampToMs(ts);
  if (!ms) return '—';
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

function toDatetimeLocalValue(isoOrMs) {
  const ms = timestampToMs(isoOrMs) || Date.now();
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day}T${hh}:${mm}`;
}

function fromDatetimeLocalValue(val) {
  if (!val) return new Date().toISOString();
  const parsed = new Date(val);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function getInitial(name) {
  const s = String(name || '').trim();
  return s ? s.slice(0, 1).toUpperCase() : 'U';
}

function sanitizeHttpsUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length <= 2048 && HTTPS_URL_RE.test(s)) return s;
  return '';
}

function sanitizeSourceUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length <= 1024 && HTTP_OR_HTTPS_RE.test(s)) return s;
  return '';
}

function fnv1a16Hex(input) {
  const rawKey = String(input || '').trim().toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < rawKey.length; i++) {
    const ch = rawKey.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function makeOverrideDocId(channel, sourceUrl) {
  return `ovr_${channel}_${fnv1a16Hex(sourceUrl)}`;
}

function makeCustomDocId() {
  const ts = Date.now().toString(36).replace(/[^a-z0-9]/g, '');
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `pub_${ts}_${rand}`;
}

function extractBodyTextFromScraped(item) {
  if (!item || typeof item !== 'object') return '';
  const blocks = Array.isArray(item.content_blocks) ? item.content_blocks : [];
  const parts = [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'heading' && b.content) {
      parts.push(`## ${String(b.content).trim()}`);
    } else if (b.type === 'subheading' && b.content) {
      parts.push(`### ${String(b.content).trim()}`);
    } else if (b.type === 'quote' && b.content) {
      parts.push(`> ${String(b.content).trim()}`);
    } else if (b.type === 'divider') {
      parts.push('---');
    } else if (b.type === 'image' && b.url) {
      const cleanUrl = sanitizeHttpsUrl(String(b.url).trim());
      if (cleanUrl) {
        const cleanAlt = String(b.alt || '')
          .replace(/[\[\]|]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80);
        parts.push(`![${cleanAlt}](${cleanUrl})`);
      }
    } else if (b.type === 'text' && b.content) {
      parts.push(String(b.content).trim());
    }
  }
  if (parts.length) return parts.join('\n\n').slice(0, 30000);
  return String(item.summary || '').trim().slice(0, 30000);
}

/* ==========================================
   CMS TYPOGRAPHY, RICH TEXT & IMAGE HELPERS
   ========================================== */
const CMS_FONT_MAP = {
  default: '',
  serif: "'Newsreader', 'Songti SC', 'STSong', Georgia, serif",
  sans: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
  song: "'Songti SC', 'STSong', 'Noto Serif SC', 'SimSun', Georgia, serif",
  kai: "'Kaiti SC', 'STKaiti', 'KaiTi', 'FangSong', serif",
  mono: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
};
const CMS_ALIGN_SET = new Set(['left', 'justify', 'center']);
const CMS_STYLE_RE = /^<!--cms-style:(\{[^\n]{2,300}\})-->\s*/;
const DATA_IMAGE_RE = /^data:image\/(?:webp|jpeg|png|gif);base64,[A-Za-z0-9+/=]+$/i;
const BODY_IMG_TOKEN_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;

function isSafeBodyImageUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  if (DATA_IMAGE_RE.test(s)) return true;
  return Boolean(sanitizeHttpsUrl(s));
}

function sanitizeCmsStyle(raw) {
  const out = { fontFamily: 'default', fontSize: 0, lineHeight: 0, textAlign: 'left' };
  if (!raw || typeof raw !== 'object') return out;
  const fam = String(raw.fontFamily || '').trim();
  if (fam && fam !== 'default' && Object.prototype.hasOwnProperty.call(CMS_FONT_MAP, fam)) {
    out.fontFamily = fam;
  }
  const fs = Number(raw.fontSize);
  if (Number.isFinite(fs) && fs >= 13 && fs <= 24) {
    out.fontSize = Math.round(fs);
  }
  const lh = Number(raw.lineHeight);
  if (Number.isFinite(lh) && lh >= 1.2 && lh <= 2.6) {
    out.lineHeight = Math.round(lh * 10) / 10;
  }
  const al = String(raw.textAlign || '').trim();
  if (CMS_ALIGN_SET.has(al)) {
    out.textAlign = al;
  }
  return out;
}

function splitCmsStyleHeader(rawBody) {
  const s = String(rawBody || '');
  const m = s.match(CMS_STYLE_RE);
  if (!m) {
    return { style: sanitizeCmsStyle(null), body: s };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(m[1]);
  } catch {
    parsed = null;
  }
  return { style: sanitizeCmsStyle(parsed), body: s.slice(m[0].length) };
}

function composeCmsBodyText(style, body) {
  const cleanBody = String(body || '').replace(CMS_STYLE_RE, '').trim();
  const s = sanitizeCmsStyle(style);
  const compact = {};
  if (s.fontFamily !== 'default') compact.fontFamily = s.fontFamily;
  if (s.fontSize > 0) compact.fontSize = s.fontSize;
  if (s.lineHeight > 0) compact.lineHeight = s.lineHeight;
  if (s.textAlign !== 'left') compact.textAlign = s.textAlign;
  if (!Object.keys(compact).length) return cleanBody;
  const header = `<!--cms-style:${JSON.stringify(compact)}-->`;
  return cleanBody ? `${header}\n\n${cleanBody}` : header;
}

function parseImageMeta(rawAlt) {
  const txt = String(rawAlt || '').trim();
  const m = txt.match(/^(.*?)\|(full|medium|small)$/i);
  if (m) {
    return { alt: m[1].trim(), size: m[2].toLowerCase() };
  }
  return { alt: txt, size: 'full' };
}

function formatImageToken(url, alt, size) {
  const cleanAlt = String(alt || '').replace(/[\[\]|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  const cleanSize = size === 'medium' || size === 'small' ? size : 'full';
  const label = cleanSize === 'full' ? cleanAlt : `${cleanAlt}|${cleanSize}`;
  return `![${label}](${String(url || '').trim()})`;
}

function parseCmsBodyBlocks(rawBody) {
  const { style, body } = splitCmsStyleHeader(rawBody);
  const clean = body.trim();
  if (!clean) return { style, blocks: [] };
  const blocks = clean
    .split(/\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      if (chunk === '---' || chunk === '***') {
        return { type: 'divider' };
      }
      const imgMatch = chunk.match(BODY_IMG_TOKEN_RE);
      if (imgMatch && isSafeBodyImageUrl(imgMatch[2])) {
        const meta = parseImageMeta(imgMatch[1]);
        return { type: 'image', url: imgMatch[2].trim(), alt: meta.alt, size: meta.size };
      }
      if (chunk.startsWith('### ')) {
        return { type: 'subheading', content: chunk.slice(4).trim() };
      }
      if (chunk.startsWith('## ')) {
        return { type: 'heading', content: chunk.slice(3).trim() };
      }
      if (chunk.startsWith('> ')) {
        const qText = chunk
          .split('\n')
          .map((line) => line.replace(/^>\s?/, ''))
          .join('\n')
          .trim();
        return { type: 'quote', content: qText };
      }
      return { type: 'text', content: chunk };
    });
  return { style, blocks };
}

function renderCmsInlineCore(escapedText) {
  let s = escapedText;
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\+\+([^+]+)\+\+/g, '<u>$1</u>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  for (let pass = 0; pass < 4; pass += 1) {
    const prev = s;
    s = s.replace(/\[font=(serif|sans|song|kai|mono)\]((?:(?!\[font=)[\s\S])*?)\[\/font\]/g, (m, fam, inner) => {
      const stack = CMS_FONT_MAP[fam];
      return stack ? `<span data-cms-font="${fam}" style="font-family:${stack}">${inner}</span>` : inner;
    });
    s = s.replace(/\[size=(\d{2})\]((?:(?!\[size=)[\s\S])*?)\[\/size\]/g, (m, szStr, inner) => {
      const px = Math.max(12, Math.min(28, Number(szStr) || 16));
      return `<span data-cms-size="${px}" style="font-size:${px}px">${inner}</span>`;
    });
    if (s === prev) break;
  }
  return s;
}

function renderCmsInlineRichText(text) {
  const links = [];
  let s = escapeHtml(text || '');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (match, label, url) => {
    const idx =
      links.push(
        `<a href="${url}" target="_blank" rel="noopener noreferrer" class="article-inline-link">${renderCmsInlineCore(label)}</a>`
      ) - 1;
    return `\u0000CMSLINK${idx}\u0000`;
  });
  s = renderCmsInlineCore(s);
  s = s.replace(/\u0000CMSLINK(\d+)\u0000/g, (m, i) => links[Number(i)] || '');
  s = s.replace(/\n/g, '<br/>');
  return s;
}

const DELETED_TAG = '__deleted__';
const CONCERT_TAG = '__concert__';
const CONCERT_META_RE = /^<!--cms-concert:(\{[^\n]{2,1400}\})-->\s*/;

function isCmsDocDeleted(docItem) {
  return Boolean(docItem && docItem.hidden === true && Array.isArray(docItem.tags) && docItem.tags.includes(DELETED_TAG));
}

function isCmsDocConcert(docItem) {
  return Boolean(docItem && Array.isArray(docItem.tags) && docItem.tags.includes(CONCERT_TAG));
}

function logicalChannelOf(docItem) {
  if (isCmsDocConcert(docItem)) return 'concerts';
  if (docItem && Array.isArray(docItem.tags) && docItem.tags.includes('__mv__')) return 'mv';
  return docItem?.channel || 'news';
}

function storageChannelOf(ch) {
  return ch === 'concerts' ? 'news' : ch;
}

function visibleTagsOf(tags) {
  return (Array.isArray(tags) ? tags : []).filter((t) => t && t !== DELETED_TAG && t !== CONCERT_TAG);
}

function buildFirestoreTags(logicalCh, userTags = [], { deleted = false } = {}) {
  const out = [];
  if (logicalCh === 'concerts') out.push(CONCERT_TAG);
  if (deleted) {
    out.push(DELETED_TAG);
    return out;
  }
  const seen = new Set(out);
  for (const raw of Array.isArray(userTags) ? userTags : []) {
    const clean = String(raw || '').trim().slice(0, 32);
    if (!clean || clean === DELETED_TAG || clean === CONCERT_TAG || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 10) break;
  }
  return out;
}

function splitConcertMetaHeader(rawBody) {
  const s = String(rawBody || '');
  const m = s.match(CONCERT_META_RE);
  if (!m) return { meta: {}, rest: s };
  let parsed = {};
  try {
    const obj = JSON.parse(m[1]);
    if (obj && typeof obj === 'object') parsed = obj;
  } catch {
    parsed = {};
  }
  return { meta: parsed, rest: s.slice(m[0].length) };
}

function sanitizeConcertMeta(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const region = ['CN', 'US', 'UK', 'EU', 'ASIA'].includes(src.region) ? src.region : 'CN';
  const type = ['tour', 'festival', 'club'].includes(src.type) ? src.type : 'tour';
  const status = ['onsale', 'low', 'presale', 'soldout'].includes(src.status) ? src.status : 'onsale';
  const tourPoster = sanitizeHttpsUrl(src.tour_poster || '');
  const clean = {
    artist: String(src.artist || '').trim().slice(0, 80),
    region,
    city: String(src.city || '').trim().slice(0, 60),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(src.date || '').trim()) ? String(src.date).trim() : '',
    end_date: /^\d{4}-\d{2}-\d{2}$/.test(String(src.end_date || '').trim()) ? String(src.end_date).trim() : '',
    time: /^\d{2}:\d{2}$/.test(String(src.time || '').trim()) ? String(src.time).trim() : '',
    venue: String(src.venue || '').trim().slice(0, 100),
    type,
    status,
    price_range: String(src.price_range || '').trim().slice(0, 60),
    support: String(src.support || '').trim().slice(0, 120),
    tour_poster: tourPoster ? tourPoster.slice(0, 1024) : '',
  };
  const compact = {};
  for (const [k, v] of Object.entries(clean)) {
    if (v) compact[k] = v;
  }
  return compact;
}

function composeConcertMetaHeader(meta) {
  const compact = sanitizeConcertMeta(meta);
  if (!Object.keys(compact).length) return '';
  const json = JSON.stringify(compact);
  if (json.length > 1380) {
    delete compact.tour_poster;
    delete compact.support;
  }
  return `<!--cms-concert:${JSON.stringify(compact)}-->`;
}

function setConcertFieldsVisible(visible) {
  const box = document.getElementById('cmsConcertFields');
  if (box) box.classList.toggle('is-hidden', !visible);
}

function populateConcertFields(meta = {}) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val ?? '';
  };
  setVal('cmsConcertArtist', m.artist || '');
  setVal('cmsConcertRegion', ['CN', 'US', 'UK', 'EU', 'ASIA'].includes(m.region) ? m.region : 'CN');
  setVal('cmsConcertCity', m.city || '');
  setVal('cmsConcertDate', /^\d{4}-\d{2}-\d{2}$/.test(m.date || '') ? m.date : '');
  setVal('cmsConcertEndDate', /^\d{4}-\d{2}-\d{2}$/.test(m.end_date || '') ? m.end_date : '');
  setVal('cmsConcertTime', /^\d{2}:\d{2}$/.test(m.time || '') ? m.time : '19:30');
  setVal('cmsConcertVenue', m.venue || '');
  setVal('cmsConcertType', ['tour', 'festival', 'club'].includes(m.type) ? m.type : 'tour');
  setVal('cmsConcertStatus', ['onsale', 'low', 'presale', 'soldout'].includes(m.status) ? m.status : 'onsale');
  setVal('cmsConcertPrice', m.price_range || '');
  setVal('cmsConcertSupport', m.support || '');
  setVal('cmsConcertTourPoster', m.tour_poster || '');
}

function readConcertFieldsFromForm() {
  const val = (id) => String(document.getElementById(id)?.value || '').trim();
  return sanitizeConcertMeta({
    artist: val('cmsConcertArtist'),
    region: val('cmsConcertRegion'),
    city: val('cmsConcertCity'),
    date: val('cmsConcertDate'),
    end_date: val('cmsConcertEndDate'),
    time: val('cmsConcertTime'),
    venue: val('cmsConcertVenue'),
    type: val('cmsConcertType'),
    status: val('cmsConcertStatus'),
    price_range: val('cmsConcertPrice'),
    support: val('cmsConcertSupport'),
    tour_poster: val('cmsConcertTourPoster'),
  });
}

function getDeletedKeySet() {
  const set = new Set();
  for (const c of state.cmsItems) {
    if (c.mode === 'override' && c.sourceUrl && isCmsDocDeleted(c)) {
      set.add(`${logicalChannelOf(c)}::${c.sourceUrl}`);
    }
  }
  return set;
}

function countActiveScraped(channel, deletedKeys = getDeletedKeySet()) {
  const list = state.scraped[channel] || [];
  let n = 0;
  for (const item of list) {
    if (!deletedKeys.has(`${channel}::${item.url}`)) n += 1;
  }
  return n;
}

function parseTagsInput(raw) {
  return String(raw || '')
    .split(/[,，、#]+/)
    .map((t) => t.trim().slice(0, 32))
    .filter((t) => t && t !== DELETED_TAG && t !== CONCERT_TAG)
    .slice(0, 10);
}

function handleFirestoreError(error, operationType, path) {
  const u = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function formatUserFacingError(err, fallback = '操作失败，请稍后重试') {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (msg.includes('Missing or insufficient permissions') || msg.includes('permission-denied')) {
    return '权限校验未通过，请确认输入格式合法且使用管理员账号登录。';
  }
  if (msg.includes('the client is offline') || msg.includes('unavailable')) {
    return '云端数据库连接超时，请检查网络后点击右上角「同步」重试。';
  }
  return fallback;
}

function setBanner(text = '', type = 'ok') {
  state.banner = { text, type };
  const el = document.getElementById('adminBanner');
  if (!el) return;
  if (!text) {
    el.className = 'admin-banner is-hidden';
    el.textContent = '';
    return;
  }
  el.textContent = text;
  el.className = `admin-banner admin-banner--${type === 'error' ? 'error' : 'ok'}`;
}

/* ==========================================
   DATA LOADING
   ========================================== */
async function loadJsonSafe(path) {
  try {
    const resp = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function loadConcertsJsonSafe(path) {
  try {
    const resp = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
    if (!resp.ok) return [];
    const data = await resp.json();
    const list = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
    return list
      .filter((i) => i && i.url)
      .map((item) => ({
        ...item,
        summary: item.subtitle || [item.city, item.venue, item.date].filter(Boolean).join(' · '),
        published_at: item.date ? `${item.date}T${item.time || '19:30'}:00` : '',
        tags: [item.region, item.city, item.type_label].filter(Boolean),
      }));
  } catch {
    return [];
  }
}

async function loadAllAdminData({ silent = false } = {}) {
  if (!state.isAdmin || !db) return;
  const syncBtn = document.getElementById('adminSyncBtn');
  if (syncBtn) {
    syncBtn.disabled = true;
    syncBtn.textContent = '同步中…';
  }

  try {
    const [news, flash, releases, reviews, concerts, mvs, cmsSnap, usersSnap, privSnap, commentsSnap] = await Promise.all([
      loadJsonSafe('./data/news.json'),
      loadJsonSafe('./data/flash.json'),
      loadJsonSafe('./data/releases.json'),
      loadJsonSafe('./data/reviews.json'),
      loadConcertsJsonSafe('./data/concerts.json'),
      loadJsonSafe('./data/mvs.json'),
      getDocs(query(collection(db, 'cms_items'), limit(500))),
      getDocs(query(collection(db, 'users'), limit(200))),
      getDocs(query(collection(db, 'users_private'), limit(200))),
      getDocs(query(collection(db, 'comments'), orderBy('createdAt', 'desc'), limit(300))),
    ]);

    state.scraped = {
      news: news.filter((i) => i && i.url),
      flash: flash.filter((i) => i && i.url),
      releases: releases.filter((i) => i && i.url),
      reviews: reviews.filter((i) => i && i.url),
      concerts,
      mvs: Array.isArray(mvs) ? mvs.filter((i) => i && i.bvid) : [],
    };

    const cmsItems = cmsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    cmsItems.sort((a, b) => timestampToMs(b.updatedAt || b.createdAt) - timestampToMs(a.updatedAt || a.createdAt));
    state.cmsItems = cmsItems;

    const emailMap = new Map();
    privSnap.docs.forEach((d) => emailMap.set(d.id, d.data()?.email || ''));
    const users = usersSnap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      email: emailMap.get(d.id) || '',
    }));
    users.sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
    state.users = users;

    state.comments = commentsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    state.loading = false;
    if (!silent) setBanner('已同步最新全站数据与云端记录', 'ok');
    updateSidebarBadges();
    renderActiveView();
  } catch (err) {
    state.loading = false;
    setBanner(formatUserFacingError(err, '同步后台数据失败'), 'error');
    handleFirestoreError(err, OperationType.LIST, 'admin_dashboard');
  } finally {
    if (syncBtn) {
      syncBtn.disabled = false;
      syncBtn.textContent = '↻ 同步';
    }
  }
}

function updateSidebarBadges() {
  const deletedKeys = getDeletedKeySet();
  const totalContent =
    countActiveScraped('news', deletedKeys) +
    countActiveScraped('flash', deletedKeys) +
    countActiveScraped('releases', deletedKeys) +
    countActiveScraped('reviews', deletedKeys) +
    countActiveScraped('concerts', deletedKeys) +
    state.cmsItems.filter((x) => x.mode === 'custom' && !isCmsDocDeleted(x)).length;
  const cEl = document.getElementById('navBadgeContent');
  const uEl = document.getElementById('navBadgeUsers');
  const mEl = document.getElementById('navBadgeComments');
  if (cEl) cEl.textContent = String(totalContent);
  if (uEl) uEl.textContent = String(state.users.length);
  if (mEl) mEl.textContent = String(state.comments.length);
}

/* ==========================================
   GATE & SHELL RENDERING
   ========================================== */
function renderGate({ title, desc, actionsHtml = '' }) {
  document.getElementById('adminShell')?.classList.add('is-hidden');
  document.getElementById('adminSyncBtn')?.classList.add('is-hidden');
  const gate = document.getElementById('adminGate');
  gate?.classList.remove('is-hidden');
  const tEl = document.getElementById('gateTitle');
  const dEl = document.getElementById('gateDesc');
  const aEl = document.getElementById('gateActions');
  if (tEl) tEl.textContent = title;
  if (dEl) dEl.textContent = desc;
  if (aEl) {
    aEl.innerHTML = actionsHtml;
    aEl.classList.toggle('is-hidden', !actionsHtml);
  }
}

function showWorkspace() {
  document.getElementById('adminGate')?.classList.add('is-hidden');
  document.getElementById('adminShell')?.classList.remove('is-hidden');
  document.getElementById('adminSyncBtn')?.classList.remove('is-hidden');
  const userBox = document.getElementById('topbarAdminUser');
  const emailEl = document.getElementById('topbarAdminEmail');
  if (userBox) userBox.classList.remove('is-hidden');
  if (emailEl) emailEl.textContent = state.user?.email || '';
}

function setActiveView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.sidebar-nav-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.nav === viewName);
  });
  closeMobileSidebar();
  renderActiveView();
}

function rowToXhsItem(r) {
  const base = r.scrapedItem ? { ...r.scrapedItem } : {};
  return {
    ...base,
    id: r.rowKey,
    url: r.sourceUrl || base.url || r.rowKey,
    title: r.title || base.title || '',
    summary: r.summary || base.summary || '',
    source: r.source || base.source || '',
    image: r.image || base.image || '',
    tags: Array.isArray(r.tags) ? r.tags : base.tags || [],
    published_at: r.publishedAt || base.published_at || '',
    bodyText: (r.cmsDoc && r.cmsDoc.bodyText) || base.bodyText || '',
  };
}

function getXhsChannelItems(channel) {
  const rows = buildMergedContentRows(channel);
  return rows
    .filter((r) => !r.deleted && !r.hidden && r.published !== false)
    .map(rowToXhsItem);
}

async function saveMvToCms({ docId, docMode, bvid, title, summary, source, image, tags, bodyText, pinned }) {
  const mode = docMode === 'override' ? 'override' : 'custom';
  const finalId =
    docId ||
    (mode === 'override' ? `ovr_mv_${bvid}` : `pub_mv_${bvid}_${Date.now().toString(36)}`);
  const existingIdx = state.cmsItems.findIndex((c) => c.id === finalId);
  const safeImage = image && HTTPS_URL_RE.test(image) ? image : '';
  const sourceUrl = `https://www.bilibili.com/video/${bvid}`;
  const cleanTags = Array.isArray(tags)
    ? tags.map((t) => String(t || '').trim().slice(0, 32)).filter(Boolean).slice(0, 10)
    : ['__mv__'];

  if (existingIdx >= 0) {
    const updates = {
      sourceUrl,
      title: String(title || '').slice(0, 220),
      summary: String(summary || '').slice(0, 600),
      source: String(source || 'DopeMusicCN 编辑部').slice(0, 80),
      image: safeImage,
      tags: cleanTags,
      bodyText: String(bodyText || '').slice(0, 30000),
      hidden: false,
      pinned: Boolean(pinned),
      published: true,
      updatedBy: state.user.uid,
      updatedAt: serverTimestamp(),
    };
    await updateDoc(doc(db, 'cms_items', finalId), updates);
    state.cmsItems[existingIdx] = { ...state.cmsItems[existingIdx], ...updates, updatedAt: new Date() };
  } else {
    const payload = {
      channel: 'news',
      mode,
      sourceUrl,
      title: String(title || '').slice(0, 220),
      summary: String(summary || '').slice(0, 600),
      source: String(source || 'DopeMusicCN 编辑部').slice(0, 80),
      image: safeImage,
      tags: cleanTags,
      bodyText: String(bodyText || '').slice(0, 30000),
      hidden: false,
      pinned: Boolean(pinned),
      published: true,
      publishedAt: new Date().toISOString().slice(0, 40),
      updatedBy: state.user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'cms_items', finalId), payload);
    state.cmsItems.unshift({ id: finalId, ...payload, createdAt: new Date(), updatedAt: new Date() });
  }
}

async function deleteMvFromCms(mv) {
  if (!mv || !mv.bvid) return;
  if (mv.isCustom && mv.docId) {
    await deleteDoc(doc(db, 'cms_items', mv.docId));
    state.cmsItems = state.cmsItems.filter((c) => c.id !== mv.docId);
  } else {
    const ovId = mv.docId || `ovr_mv_${mv.bvid}`;
    const payload = {
      channel: 'news',
      mode: 'override',
      sourceUrl: `https://www.bilibili.com/video/${mv.bvid}`,
      title: String(mv.title || mv.bvid).slice(0, 220),
      summary: '',
      source: String(mv.artist || '').slice(0, 80),
      image: '',
      tags: ['__mv__', DELETED_TAG],
      bodyText: '',
      hidden: true,
      pinned: false,
      published: true,
      publishedAt: new Date().toISOString().slice(0, 40),
      updatedBy: state.user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'cms_items', ovId), payload);
    const idx = state.cmsItems.findIndex((c) => c.id === ovId);
    if (idx >= 0) state.cmsItems[idx] = { id: ovId, ...payload, updatedAt: new Date() };
    else state.cmsItems.unshift({ id: ovId, ...payload, createdAt: new Date(), updatedAt: new Date() });
  }
  renderActiveView();
}

function renderActiveView() {
  const root = document.getElementById('adminViewRoot');
  if (!root) return;
  if (state.loading) {
    root.innerHTML = `<div class="empty-box">正在加载后台数据…</div>`;
    return;
  }
  if (state.activeView === 'content') {
    renderContentView(root);
  } else if (state.activeView === 'users') {
    renderUsersView(root);
  } else if (state.activeView === 'comments') {
    renderCommentsView(root);
  } else if (state.activeView === 'xhs') {
    renderXhsStudioView(root, {
      studioState: state.xhs,
      getChannelItems: getXhsChannelItems,
      setBanner,
    });
  } else if (state.activeView === 'mv') {
    renderMvStudioView(root, {
      studioState: state.mv,
      scrapedMvs: state.scraped.mvs || [],
      cmsItems: state.cmsItems,
      saveMvToCms,
      deleteMvFromCms,
      openInXhs: (mv) => {
        openItemInXhsStudio(
          state.xhs,
          {
            title: mv.title || `${mv.artist}《${mv.song}》`,
            summary: mv.editorial || '',
            source: mv.artist || 'DopeMusicCN',
            image: mv.image || '',
            url: `https://dopemusiccn.cloud.run/mv.html?id=${encodeURIComponent(mv.id || mv.bvid)}`,
            published_at: mv.published_at || new Date().toISOString(),
            bodyText: mv.editorial || '',
          },
          'news'
        );
        setActiveView('xhs');
      },
      setBanner,
    });
  } else {
    renderOverviewView(root);
  }
}

/* ==========================================
   VIEW 1: OVERVIEW
   ========================================== */
function renderOverviewView(root) {
  const totalUsers = state.users.length;
  const mutedUsers = state.users.filter((u) => u.status === 'muted').length;
  const totalComments = state.comments.length;
  const hiddenComments = state.comments.filter((c) => c.status === 'hidden').length;
  const deletedKeys = getDeletedKeySet();
  const activeNews = countActiveScraped('news', deletedKeys);
  const activeFlash = countActiveScraped('flash', deletedKeys);
  const activeReleases = countActiveScraped('releases', deletedKeys);
  const activeReviews = countActiveScraped('reviews', deletedKeys);
  const activeConcerts = countActiveScraped('concerts', deletedKeys);
  const scrapedTotal = activeNews + activeFlash + activeReleases + activeReviews + activeConcerts;
  const customCount = state.cmsItems.filter((c) => c.mode === 'custom' && c.published && !isCmsDocDeleted(c)).length;
  const draftCount = state.cmsItems.filter((c) => !c.published && !isCmsDocDeleted(c)).length;
  const overrideCount = state.cmsItems.filter((c) => c.mode === 'override' && !c.hidden && !isCmsDocDeleted(c)).length;
  const hiddenItemsCount = state.cmsItems.filter((c) => c.hidden && !isCmsDocDeleted(c)).length;
  const deletedItemsCount = state.cmsItems.filter((c) => isCmsDocDeleted(c)).length;

  const recentUsers = state.users.slice(0, 5);
  const recentComments = state.comments.slice(0, 5);

  root.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">数据概览</h1>
        <p class="view-subtitle">实时掌握 DopeMusicCN 全站注册用户、内容运营与社区评论状态</p>
      </div>
      <div class="view-actions">
        <button type="button" class="admin-btn" data-jump-view="content">管理内容与新闻</button>
        <button type="button" class="admin-primary-btn" id="overviewNewPostBtn">＋ 发布原创内容</button>
      </div>
    </div>

    <section class="kpi-grid" aria-label="核心统计指标">
      <article class="kpi-card">
        <div class="kpi-label">注册用户总数</div>
        <div class="kpi-value">${totalUsers}</div>
        <div class="kpi-sub">正常 ${totalUsers - mutedUsers} · 已禁言 ${mutedUsers}</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-label">社区评论总数</div>
        <div class="kpi-value">${totalComments}</div>
        <div class="kpi-sub">公开显示 ${totalComments - hiddenComments} · 已隐藏 ${hiddenComments}</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-label">抓取源全站条目</div>
        <div class="kpi-value">${scrapedTotal}</div>
        <div class="kpi-sub">资讯 ${activeNews} · X推 ${activeFlash} · 音乐 ${activeReleases} · 乐评 ${activeReviews} · 演出 ${activeConcerts}</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-label">后台编辑与原创</div>
        <div class="kpi-value">${state.cmsItems.length - deletedItemsCount}</div>
        <div class="kpi-sub">原创 ${customCount} · 修订 ${overrideCount} · 隐藏 ${hiddenItemsCount}${deletedItemsCount ? ` · 已删 ${deletedItemsCount}` : ''}</div>
      </article>
    </section>

    <div class="overview-grid">
      <section class="admin-card">
        <div class="admin-card-head">
          <h2 class="admin-card-title">最新注册用户</h2>
          <button type="button" class="admin-card-link" data-jump-view="users">全部用户 →</button>
        </div>
        <div class="data-list">
          ${
            recentUsers.length
              ? recentUsers
                  .map(
                    (u) => `
                <article class="data-row">
                  <div class="row-main">
                    <div class="row-avatar">${escapeHtml(getInitial(u.displayName || u.email))}</div>
                    <div class="row-body">
                      <div class="row-title-line">
                        <span class="row-title">${escapeHtml(u.displayName || '未命名')}</span>
                        ${
                          u.status === 'muted'
                            ? `<span class="pill pill--danger">已禁言</span>`
                            : `<span class="pill pill--ok">正常</span>`
                        }
                        ${u.email === ADMIN_EMAIL ? `<span class="pill pill--accent">管理员</span>` : ''}
                      </div>
                      <div class="row-meta-line">
                        <span class="meta-mono">${escapeHtml(u.email || '—')}</span>
                        <span>·</span>
                        <span>${escapeHtml(formatDateTime(u.createdAt))}</span>
                      </div>
                    </div>
                  </div>
                  <div class="row-actions">
                    <button type="button" class="admin-btn admin-btn--sm" data-open-user-edit="${escapeHtml(u.id)}">编辑</button>
                  </div>
                </article>
              `
                  )
                  .join('')
              : `<div class="empty-box">暂无注册用户</div>`
          }
        </div>
      </section>

      <section class="admin-card">
        <div class="admin-card-head">
          <h2 class="admin-card-title">最新乐迷评论</h2>
          <button type="button" class="admin-card-link" data-jump-view="comments">全部评论 →</button>
        </div>
        <div class="data-list">
          ${
            recentComments.length
              ? recentComments
                  .map(
                    (c) => `
                <article class="data-row ${c.status === 'hidden' ? 'data-row--hidden' : ''}">
                  <div class="row-main">
                    <div class="row-body">
                      <div class="row-title-line">
                        <span class="pill pill--neutral">${escapeHtml(COMMENT_CHANNEL_LABELS[c.itemType] || '内容')}</span>
                        <span class="row-title">${escapeHtml(c.authorName || '乐迷')}</span>
                        ${
                          c.status === 'hidden'
                            ? `<span class="pill pill--danger">已隐藏</span>`
                            : `<span class="pill pill--ok">显示中</span>`
                        }
                      </div>
                      <p class="row-summary">${escapeHtml(c.content || '')}</p>
                      <div class="row-meta-line">
                        <span>${escapeHtml(String(c.itemTitle || '').slice(0, 46))}</span>
                        <span>·</span>
                        <span>${escapeHtml(formatDateTime(c.createdAt))}</span>
                      </div>
                    </div>
                  </div>
                  <div class="row-actions">
                    <button type="button" class="admin-btn admin-btn--sm" data-quick-toggle-comment="${escapeHtml(c.id)}" data-next-status="${c.status === 'hidden' ? 'visible' : 'hidden'}">
                      ${c.status === 'hidden' ? '恢复' : '隐藏'}
                    </button>
                  </div>
                </article>
              `
                  )
                  .join('')
              : `<div class="empty-box">暂无评论记录</div>`
          }
        </div>
      </section>
    </div>
  `;

  root.querySelector('#overviewNewPostBtn')?.addEventListener('click', () => openCmsEditorForCustom('news'));
  root.querySelectorAll('[data-jump-view]').forEach((btn) => {
    btn.addEventListener('click', () => setActiveView(btn.dataset.jumpView));
  });
  root.querySelectorAll('[data-open-user-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openUserEditModal(btn.dataset.openUserEdit));
  });
  root.querySelectorAll('[data-quick-toggle-comment]').forEach((btn) => {
    btn.addEventListener('click', () => toggleCommentStatus(btn.dataset.quickToggleComment, btn.dataset.nextStatus));
  });
}

/* ==========================================
   VIEW 2: CONTENT & NEWS CMS
   ========================================== */
function buildMergedContentRows(channelFilter) {
  const overrideMap = new Map();
  for (const docItem of state.cmsItems) {
    if (docItem.mode === 'override' && docItem.sourceUrl) {
      overrideMap.set(`${logicalChannelOf(docItem)}::${docItem.sourceUrl}`, docItem);
    }
  }

  const rows = [];
  if (channelFilter === 'cms_only') {
    for (const c of state.cmsItems) {
      const deleted = isCmsDocDeleted(c);
      rows.push({
        rowKey: c.id,
        kind: c.mode,
        channel: logicalChannelOf(c),
        cmsDoc: c,
        scrapedItem: null,
        title: c.title || '(无标题)',
        summary: c.summary || '',
        source: c.source || 'DopeMusicCN 编辑部',
        image: c.image || '',
        tags: visibleTagsOf(c.tags),
        sourceUrl: c.sourceUrl || '',
        publishedAt: c.publishedAt || formatDateTime(c.createdAt),
        sortMs: timestampToMs(c.updatedAt || c.createdAt || c.publishedAt),
        pinned: Boolean(c.pinned),
        hidden: Boolean(c.hidden),
        deleted,
        published: Boolean(c.published),
      });
    }
    rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.sortMs - a.sortMs);
    return rows;
  }

  const channelsToInclude = channelFilter === 'all' ? Object.keys(CHANNELS) : [channelFilter];

  for (const ch of channelsToInclude) {
    // 1) Custom CMS posts for this channel
    for (const c of state.cmsItems) {
      if (c.mode !== 'custom' || logicalChannelOf(c) !== ch) continue;
      const deleted = isCmsDocDeleted(c);
      const concertMeta = ch === 'concerts' ? splitConcertMetaHeader(c.bodyText).meta : null;
      const effectivePubAt =
        ch === 'concerts' && concertMeta?.date
          ? `${concertMeta.date}T${concertMeta.time || '19:30'}:00`
          : c.publishedAt || '';
      rows.push({
        rowKey: c.id,
        kind: 'custom',
        channel: ch,
        cmsDoc: c,
        scrapedItem: null,
        title: c.title || '(无标题)',
        summary:
          c.summary ||
          (concertMeta ? [concertMeta.artist, concertMeta.city, concertMeta.venue, concertMeta.date].filter(Boolean).join(' · ') : ''),
        source: c.source || 'DopeMusicCN 编辑部',
        image: c.image || '',
        tags: visibleTagsOf(c.tags),
        sourceUrl: c.sourceUrl || '',
        publishedAt: effectivePubAt,
        sortMs: timestampToMs(effectivePubAt || c.createdAt),
        pinned: Boolean(c.pinned),
        hidden: Boolean(c.hidden),
        deleted,
        published: Boolean(c.published),
      });
    }

    // 2) Scraped feed items merged with any override
    const scrapedList = state.scraped[ch] || [];
    for (const item of scrapedList) {
      const ov = overrideMap.get(`${ch}::${item.url}`) || null;
      const deleted = isCmsDocDeleted(ov);
      const effectiveTitle = ov && ov.title ? ov.title : item.title || '(无标题)';
      const effectiveSummary = ov && ov.summary ? ov.summary : item.summary || '';
      const effectiveSource = ov && ov.source ? ov.source : item.source || '';
      const effectiveImage = ov && ov.image ? ov.image : item.image || '';
      const ovVisibleTags = ov ? visibleTagsOf(ov.tags) : [];
      const effectiveTags = ovVisibleTags.length ? ovVisibleTags : visibleTagsOf(item.tags);
      const effectivePublishedAt = ov && ov.publishedAt ? ov.publishedAt : item.published_at || '';

      rows.push({
        rowKey: ov ? ov.id : makeOverrideDocId(ch, item.url),
        kind: ov ? 'override' : 'scraped',
        channel: ch,
        cmsDoc: ov,
        scrapedItem: item,
        title: effectiveTitle,
        summary: effectiveSummary,
        source: effectiveSource,
        image: effectiveImage,
        tags: effectiveTags,
        sourceUrl: item.url,
        publishedAt: effectivePublishedAt,
        sortMs: timestampToMs(effectivePublishedAt),
        pinned: Boolean(ov && ov.pinned),
        hidden: Boolean(ov && ov.hidden),
        deleted,
        published: ov ? Boolean(ov.published) : true,
      });
    }
  }

  if (channelFilter === 'concerts') {
    rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.sortMs || Infinity) - (b.sortMs || Infinity));
  } else {
    rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.sortMs - a.sortMs);
  }
  return rows;
}

function renderContentView(root) {
  const f = state.contentFilter;
  const allRows = buildMergedContentRows(f.channel);
  const qLow = f.q.trim().toLowerCase();

  const filtered = allRows.filter((r) => {
    if (f.status === 'deleted') {
      if (!r.deleted) return false;
    } else {
      if (r.deleted) return false;
      if (f.status === 'edited' && !r.cmsDoc) return false;
      if (f.status === 'custom' && r.kind !== 'custom') return false;
      if (f.status === 'pinned' && !r.pinned) return false;
      if (f.status === 'hidden' && !r.hidden) return false;
      if (f.status === 'draft' && r.published !== false) return false;
    }
    if (qLow) {
      const extra = r.scrapedItem ? `${r.scrapedItem.artist || ''} ${r.scrapedItem.city || ''} ${r.scrapedItem.venue || ''}` : '';
      const hay = `${r.title} ${r.summary} ${r.source} ${extra} ${(r.tags || []).join(' ')} ${r.sourceUrl}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    return true;
  });

  const visible = filtered.slice(0, f.limit);
  const rowIndexMap = new Map();
  visible.forEach((r) => rowIndexMap.set(r.rowKey, r));

  const deletedKeys = getDeletedKeySet();
  const activeCmsCount = state.cmsItems.filter((c) => !isCmsDocDeleted(c)).length;
  const deletedTotalCount = state.cmsItems.filter((c) => isCmsDocDeleted(c)).length;

  const channelTabs = [
    { key: 'news', label: `官方资讯 (${countActiveScraped('news', deletedKeys)})` },
    { key: 'flash', label: `实时X (${countActiveScraped('flash', deletedKeys)})` },
    { key: 'releases', label: `音乐分享 (${countActiveScraped('releases', deletedKeys)})` },
    { key: 'reviews', label: `乐评解析 (${countActiveScraped('reviews', deletedKeys)})` },
    { key: 'concerts', label: `演出信息 (${countActiveScraped('concerts', deletedKeys)})` },
    { key: 'cms_only', label: `仅看后台编辑 / 原创 (${activeCmsCount})` },
  ];

  root.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">内容与新闻管理</h1>
        <p class="view-subtitle">支持发布原创文章与补录亚洲/中国站演出，以及对抓取条目进行编辑、置顶、隐藏、删除或还原</p>
      </div>
      <div class="view-actions">
        <button type="button" id="contentNewPostBtn" class="admin-primary-btn">${f.channel === 'concerts' ? '＋ 补录 / 发布演出' : '＋ 发布原创内容'}</button>
      </div>
    </div>

    <div class="filter-panel">
      <div class="channel-tabs" role="tablist">
        ${channelTabs
          .map(
            (t) =>
              `<button type="button" class="channel-tab ${f.channel === t.key ? 'is-active' : ''}" data-cms-channel="${t.key}">${escapeHtml(t.label)}</button>`
          )
          .join('')}
      </div>
      <div class="filter-controls">
        <select id="cmsStatusFilter" class="filter-select" aria-label="状态筛选">
          <option value="all" ${f.status === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="edited" ${f.status === 'edited' ? 'selected' : ''}>已有后台记录</option>
          <option value="custom" ${f.status === 'custom' ? 'selected' : ''}>仅原创文章</option>
          <option value="pinned" ${f.status === 'pinned' ? 'selected' : ''}>已置顶</option>
          <option value="hidden" ${f.status === 'hidden' ? 'selected' : ''}>已隐藏</option>
          <option value="draft" ${f.status === 'draft' ? 'selected' : ''}>草稿箱</option>
          <option value="deleted" ${f.status === 'deleted' ? 'selected' : ''}>已删除（回收站${deletedTotalCount ? ` · ${deletedTotalCount}` : ''}）</option>
        </select>
        <input id="cmsSearchInput" type="search" class="filter-input" value="${escapeHtml(f.q)}" placeholder="搜索标题、来源、摘要或标签…" />
      </div>
    </div>

    <section class="admin-card">
      <div class="data-list">
        ${
          visible.length
            ? visible
                .map((r) => {
                  const thumb = r.image
                    ? `<div class="row-thumb"><img src="${escapeHtml(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.textContent='无图'" /></div>`
                    : `<div class="row-thumb">${escapeHtml(CHANNELS[r.channel]?.label?.slice(0, 2) || '内容')}</div>`;

                  const pills = [];
                  if (f.channel === 'cms_only') {
                    pills.push(`<span class="pill pill--neutral">${escapeHtml(CHANNELS[r.channel]?.label || r.channel)}</span>`);
                  }
                  if (r.deleted) {
                    pills.push(`<span class="pill pill--danger">已删除</span>`);
                  } else {
                    if (r.kind === 'custom') pills.push(`<span class="pill pill--accent">原创</span>`);
                    else if (r.kind === 'override') pills.push(`<span class="pill pill--info">已修订</span>`);
                    if (!r.published) pills.push(`<span class="pill pill--warn">草稿</span>`);
                    if (r.pinned) pills.push(`<span class="pill pill--accent">置顶</span>`);
                    if (r.hidden) pills.push(`<span class="pill pill--danger">已隐藏</span>`);
                  }

                  const actionsHtml = r.deleted
                    ? `
                        <button type="button" class="admin-btn admin-btn--sm admin-btn--accent" data-restore-row="${escapeHtml(r.rowKey)}">恢复</button>
                        <button type="button" class="admin-btn admin-btn--sm" data-edit-row="${escapeHtml(r.rowKey)}">编辑</button>
                      `
                    : `
                        <button type="button" class="admin-btn admin-btn--sm admin-btn--accent" data-edit-row="${escapeHtml(r.rowKey)}">编辑</button>
                        <button type="button" class="admin-btn admin-btn--sm" data-xhs-row="${escapeHtml(r.rowKey)}" title="一键生成小红书 3:4 封面与合规文案">小红书</button>
                        <button type="button" class="admin-btn admin-btn--sm" data-pin-row="${escapeHtml(r.rowKey)}">${r.pinned ? '取消置顶' : '置顶'}</button>
                        <button type="button" class="admin-btn admin-btn--sm" data-hide-row="${escapeHtml(r.rowKey)}">${r.hidden ? '恢复显示' : '隐藏'}</button>
                        ${
                          r.kind === 'override'
                            ? `<button type="button" class="admin-btn admin-btn--sm" data-revert-row="${escapeHtml(r.rowKey)}">还原原稿</button>`
                            : ''
                        }
                        <button type="button" class="admin-btn admin-btn--sm admin-btn--danger" data-delete-row="${escapeHtml(r.rowKey)}">删除</button>
                      `;

                  return `
                    <article class="data-row ${r.hidden || r.deleted ? 'data-row--hidden' : ''}">
                      <div class="row-main">
                        ${thumb}
                        <div class="row-body">
                          <div class="row-title-line">
                            ${pills.join('')}
                            <h3 class="row-title" data-edit-row="${escapeHtml(r.rowKey)}" style="cursor:pointer" title="点击编辑">${escapeHtml(r.title)}</h3>
                          </div>
                          ${r.summary ? `<p class="row-summary">${escapeHtml(r.summary)}</p>` : ''}
                          <div class="row-meta-line">
                            <span>${escapeHtml(r.source || '未知来源')}</span>
                            <span>·</span>
                            <span class="meta-mono">${escapeHtml(formatDateTime(r.publishedAt))}</span>
                            ${
                              r.tags.length
                                ? `<span>·</span><span>${r.tags
                                    .slice(0, 3)
                                    .map((t) => `#${escapeHtml(t)}`)
                                    .join(' ')}</span>`
                                : ''
                            }
                          </div>
                        </div>
                      </div>
                      <div class="row-actions">${actionsHtml}</div>
                    </article>
                  `;
                })
                .join('')
            : `<div class="empty-box">${f.status === 'deleted' ? '回收站暂无已删除条目。' : '当前筛选条件下暂无内容条目。'}</div>`
        }
      </div>
      <div class="list-footer">
        <span>显示 ${visible.length} / 共 ${filtered.length} 条</span>
        ${
          filtered.length > visible.length
            ? `<button type="button" id="cmsLoadMoreBtn" class="admin-btn admin-btn--sm">加载更多（剩余 ${filtered.length - visible.length} 条）</button>`
            : ''
        }
      </div>
    </section>
  `;

  root.querySelector('#contentNewPostBtn')?.addEventListener('click', () => {
    const defaultChannel = CHANNELS[f.channel] ? f.channel : 'news';
    openCmsEditorForCustom(defaultChannel);
  });

  root.querySelectorAll('[data-cms-channel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.contentFilter.channel = btn.dataset.cmsChannel;
      state.contentFilter.limit = 40;
      renderContentView(root);
    });
  });

  root.querySelector('#cmsStatusFilter')?.addEventListener('change', (e) => {
    state.contentFilter.status = e.target.value;
    state.contentFilter.limit = 40;
    renderContentView(root);
  });

  root.querySelector('#cmsSearchInput')?.addEventListener('input', (e) => {
    state.contentFilter.q = e.target.value;
    state.contentFilter.limit = 40;
    renderContentView(root);
    const inp = root.querySelector('#cmsSearchInput');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });

  root.querySelector('#cmsLoadMoreBtn')?.addEventListener('click', () => {
    state.contentFilter.limit += 40;
    renderContentView(root);
  });

  root.querySelectorAll('[data-edit-row]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = rowIndexMap.get(btn.dataset.editRow);
      if (!row) return;
      if (row.kind === 'custom') {
        openCmsEditorForExistingCustom(row.cmsDoc);
      } else {
        openCmsEditorForScraped(row.channel, row.scrapedItem, row.cmsDoc);
      }
    });
  });

  root.querySelectorAll('[data-xhs-row]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = rowIndexMap.get(btn.dataset.xhsRow);
      if (!row) return;
      openItemInXhsStudio(state.xhs, rowToXhsItem(row), row.channel);
      setActiveView('xhs');
    });
  });

  root.querySelectorAll('[data-pin-row]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = rowIndexMap.get(btn.dataset.pinRow);
      if (row) quickToggleRowFlag(row, 'pinned');
    });
  });

  root.querySelectorAll('[data-hide-row]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = rowIndexMap.get(btn.dataset.hideRow);
      if (row) quickToggleRowFlag(row, 'hidden');
    });
  });

  root.querySelectorAll('[data-revert-row]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = rowIndexMap.get(btn.dataset.revertRow);
      if (row && row.cmsDoc) deleteCmsDoc(row.cmsDoc.id, '确认还原为原始抓取内容？你的后台修订将被移除。');
    });
  });

  root.querySelectorAll('[data-delete-row]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = rowIndexMap.get(btn.dataset.deleteRow);
      if (row) deleteContentRow(row);
    });
  });

  root.querySelectorAll('[data-restore-row]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = rowIndexMap.get(btn.dataset.restoreRow);
      if (row) restoreDeletedRow(row);
    });
  });
}

async function quickToggleRowFlag(row, field) {
  if (!state.isAdmin || !db || !state.user) return;
  const nextVal = !row[field];
  try {
    if (row.cmsDoc) {
      await updateDoc(doc(db, 'cms_items', row.cmsDoc.id), {
        [field]: nextVal,
        updatedBy: state.user.uid,
        updatedAt: serverTimestamp(),
      });
      row.cmsDoc[field] = nextVal;
    } else if (row.scrapedItem) {
      const docId = makeOverrideDocId(row.channel, row.sourceUrl);
      const srcUrl = sanitizeSourceUrl(row.sourceUrl);
      if (!srcUrl || srcUrl.length < 8) {
        setBanner('该条目缺少有效原始链接，无法生成后台覆盖记录。', 'error');
        return;
      }
      const payload = {
        channel: storageChannelOf(row.channel),
        mode: 'override',
        sourceUrl: srcUrl,
        title: String(row.title || '无标题').trim().slice(0, 220) || '无标题',
        summary: String(row.summary || '').trim().slice(0, 600),
        source: String(row.source || '').trim().slice(0, 80),
        image: sanitizeHttpsUrl(row.image || ''),
        tags: buildFirestoreTags(row.channel, row.tags),
        bodyText: '',
        hidden: field === 'hidden' ? nextVal : false,
        pinned: field === 'pinned' ? nextVal : false,
        published: true,
        publishedAt: String(row.publishedAt || new Date().toISOString()).slice(0, 40),
        updatedBy: state.user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, 'cms_items', docId), payload);
      state.cmsItems.unshift({ id: docId, ...payload, createdAt: new Date(), updatedAt: new Date() });
    }
    const label =
      field === 'pinned'
        ? nextVal
          ? '已置顶至频道顶部'
          : '已取消置顶'
        : nextVal
        ? '已从前台隐藏该条目'
        : '已恢复前台显示';
    setBanner(label, 'ok');
    updateSidebarBadges();
    renderActiveView();
  } catch (err) {
    setBanner(formatUserFacingError(err, '更新条目状态失败'), 'error');
    handleFirestoreError(err, OperationType.WRITE, `cms_items/${row.rowKey}`);
  }
}

async function deleteCmsDoc(docId, confirmText, successText = '已删除后台记录并同步至前台') {
  if (!docId || !confirm(confirmText)) return;
  try {
    await deleteDoc(doc(db, 'cms_items', docId));
    state.cmsItems = state.cmsItems.filter((c) => c.id !== docId);
    closeCmsEditor();
    setBanner(successText, 'ok');
    updateSidebarBadges();
    renderActiveView();
  } catch (err) {
    setBanner(formatUserFacingError(err, '删除失败，请稍后重试'), 'error');
    handleFirestoreError(err, OperationType.DELETE, `cms_items/${docId}`);
  }
}

async function deleteContentRow(row) {
  if (!state.isAdmin || !db || !state.user || !row) return;
  if (row.kind === 'custom' && row.cmsDoc) {
    await deleteCmsDoc(row.cmsDoc.id, '确认永久删除这篇原创内容吗？删除后无法恢复。', '已永久删除原创内容并同步至前台');
    return;
  }

  if (!confirm('确认删除这条信息吗？删除后将从前台网站和管理列表中移除（可在“已删除”回收站中恢复）。')) {
    return;
  }

  try {
    const logicalCh = row.channel || logicalChannelOf(row.cmsDoc);
    if (row.cmsDoc) {
      const updates = {
        hidden: true,
        pinned: false,
        published: true,
        tags: buildFirestoreTags(logicalCh, [], { deleted: true }),
        updatedBy: state.user.uid,
        updatedAt: serverTimestamp(),
      };
      await updateDoc(doc(db, 'cms_items', row.cmsDoc.id), updates);
      Object.assign(row.cmsDoc, updates, { updatedAt: new Date() });
    } else {
      const srcUrl = sanitizeSourceUrl(row.sourceUrl || row.scrapedItem?.url || '');
      if (!srcUrl || srcUrl.length < 8) {
        setBanner('该条目缺少有效原始链接，无法执行删除。', 'error');
        return;
      }
      const docId = makeOverrideDocId(logicalCh, srcUrl);
      const payload = {
        channel: storageChannelOf(logicalCh),
        mode: 'override',
        sourceUrl: srcUrl,
        title: String(row.title || row.scrapedItem?.title || '无标题').trim().slice(0, 220) || '无标题',
        summary: String(row.summary || row.scrapedItem?.summary || '').trim().slice(0, 600),
        source: String(row.source || row.scrapedItem?.source || '').trim().slice(0, 80),
        image: sanitizeHttpsUrl(row.image || row.scrapedItem?.image || ''),
        tags: buildFirestoreTags(logicalCh, [], { deleted: true }),
        bodyText: '',
        hidden: true,
        pinned: false,
        published: true,
        publishedAt: String(row.publishedAt || row.scrapedItem?.published_at || new Date().toISOString()).slice(0, 40),
        updatedBy: state.user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, 'cms_items', docId), payload);
      state.cmsItems.unshift({ id: docId, ...payload, createdAt: new Date(), updatedAt: new Date() });
    }
    closeCmsEditor();
    setBanner('已删除该条目并实时同步至前台', 'ok');
    updateSidebarBadges();
    renderActiveView();
  } catch (err) {
    setBanner(formatUserFacingError(err, '删除条目失败，请稍后重试'), 'error');
    handleFirestoreError(err, OperationType.WRITE, `cms_items/${row.rowKey || 'delete'}`);
  }
}

async function restoreDeletedRow(row) {
  if (!state.isAdmin || !db || !state.user || !row?.cmsDoc) return;
  try {
    if (row.cmsDoc.mode === 'override' && !String(row.cmsDoc.bodyText || '').trim()) {
      await deleteDoc(doc(db, 'cms_items', row.cmsDoc.id));
      state.cmsItems = state.cmsItems.filter((c) => c.id !== row.cmsDoc.id);
    } else {
      const logicalCh = logicalChannelOf(row.cmsDoc);
      const cleanTags = buildFirestoreTags(logicalCh, visibleTagsOf(row.cmsDoc.tags), { deleted: false });
      await updateDoc(doc(db, 'cms_items', row.cmsDoc.id), {
        hidden: false,
        tags: cleanTags,
        updatedBy: state.user.uid,
        updatedAt: serverTimestamp(),
      });
      row.cmsDoc.hidden = false;
      row.cmsDoc.tags = cleanTags;
    }
    setBanner('已恢复该条目并重新显示', 'ok');
    updateSidebarBadges();
    renderActiveView();
  } catch (err) {
    setBanner(formatUserFacingError(err, '恢复条目失败，请稍后重试'), 'error');
    handleFirestoreError(err, OperationType.WRITE, `cms_items/${row.cmsDoc.id}`);
  }
}

/* ==========================================
   CMS EDITOR DRAWER
   ========================================== */
function setEditorAlert(msg = '') {
  const el = document.getElementById('cmsEditorAlert');
  if (!el) return;
  if (!msg) {
    el.classList.add('is-hidden');
    el.textContent = '';
  } else {
    el.textContent = msg;
    el.classList.remove('is-hidden');
  }
}

function updateImagePreview(urlStr) {
  const wrap = document.getElementById('cmsImagePreviewWrap');
  const img = document.getElementById('cmsImagePreview');
  const errEl = document.getElementById('cmsImagePreviewError');
  const clearBtn = document.getElementById('cmsClearCoverBtn');
  if (!wrap || !img) return;
  const raw = String(urlStr || '').trim();
  if (clearBtn) clearBtn.classList.toggle('is-hidden', !raw);
  const clean = sanitizeHttpsUrl(raw);
  if (clean) {
    if (errEl) errEl.classList.add('is-hidden');
    img.classList.remove('is-hidden');
    img.onerror = () => {
      img.classList.add('is-hidden');
      if (errEl) errEl.classList.remove('is-hidden');
    };
    img.onload = () => {
      img.classList.remove('is-hidden');
      if (errEl) errEl.classList.add('is-hidden');
    };
    img.src = clean;
    wrap.classList.remove('is-hidden');
  } else {
    img.onerror = null;
    img.onload = null;
    img.src = '';
    img.classList.remove('is-hidden');
    if (errEl) errEl.classList.add('is-hidden');
    wrap.classList.add('is-hidden');
  }
}

const VISUAL_BLOCK_TAGS = new Set(['P', 'DIV', 'H2', 'H3', 'H4', 'H5', 'BLOCKQUOTE']);

function getCurrentEditorStyle() {
  return sanitizeCmsStyle(state.editor?.docStyle);
}

function setEditorStyleControls(style) {
  const s = sanitizeCmsStyle(style);
  const famEl = document.getElementById('cmsFontFamily');
  const fsEl = document.getElementById('cmsFontSize');
  const lhEl = document.getElementById('cmsLineHeight');
  const alEl = document.getElementById('cmsTextAlign');
  if (famEl) famEl.value = s.fontFamily;
  if (fsEl) fsEl.value = s.fontSize > 0 ? String(s.fontSize) : 'default';
  if (lhEl) lhEl.value = s.lineHeight > 0 ? String(s.lineHeight) : 'default';
  if (alEl) alEl.value = s.textAlign;
}

function pruneEmptyInlineElements(root) {
  if (!root || !root.querySelectorAll) return;
  const els = root.querySelectorAll('span,strong,b,em,i,u,a');
  for (let i = els.length - 1; i >= 0; i -= 1) {
    const el = els[i];
    if (!el.textContent && !el.querySelector('br,img')) {
      el.remove();
    }
  }
}

function syncVisualEmptyState() {
  const editorEl = document.getElementById('cmsVisualEditor');
  if (!editorEl) return;
  const hasMedia = Boolean(editorEl.querySelector('figure,hr'));
  const txt = (editorEl.textContent || '').replace(/[\u200B\u00A0\s]/g, '');
  editorEl.classList.toggle('is-empty', !hasMedia && !txt);
}

function updateBodyCounter() {
  const bodyEl = document.getElementById('cmsBodyText');
  const counterEl = document.getElementById('cmsBodyCounter');
  if (!bodyEl || !counterEl) return;
  const serialized = composeCmsBodyText(getCurrentEditorStyle(), bodyEl.value);
  counterEl.textContent = `${serialized.length} / 30000`;
  counterEl.style.color = serialized.length > 30000 ? 'var(--danger)' : '';
}

function applyDocStyleToVisualCanvas() {
  const s = getCurrentEditorStyle();
  const editorEl = document.getElementById('cmsVisualEditor');
  const bodyEl = document.getElementById('cmsBodyText');

  if (editorEl) {
    const vars = [
      ['--cms-font-family', s.fontFamily !== 'default' ? CMS_FONT_MAP[s.fontFamily] : ''],
      ['--cms-font-size', s.fontSize > 0 ? `${s.fontSize}px` : ''],
      ['--cms-line-height', s.lineHeight > 0 ? String(s.lineHeight) : ''],
      ['--cms-text-align', s.textAlign !== 'left' ? s.textAlign : ''],
    ];
    let hasStyle = false;
    vars.forEach(([k, v]) => {
      if (v) {
        editorEl.style.setProperty(k, v);
        hasStyle = true;
      } else {
        editorEl.style.removeProperty(k);
      }
    });
    editorEl.classList.toggle('has-cms-style', hasStyle);
  }

  if (bodyEl) {
    bodyEl.style.fontFamily = s.fontFamily !== 'default' ? CMS_FONT_MAP[s.fontFamily] : '';
    bodyEl.style.fontSize = s.fontSize > 0 ? `${s.fontSize}px` : '';
    bodyEl.style.lineHeight = s.lineHeight > 0 ? String(s.lineHeight) : '';
    bodyEl.style.textAlign = s.textAlign !== 'left' ? s.textAlign : '';
  }
}

function serializeInlineNodes(node) {
  if (!node) return '';
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue || '').replace(/\u200B/g, '').replace(/\u00A0/g, ' ');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName;
  if (tag === 'BR') return '\n';
  if (tag === 'IMG' || tag === 'FIGURE' || tag === 'HR') return '';

  let inner = '';
  node.childNodes.forEach((child) => {
    inner += serializeInlineNodes(child);
  });

  if (tag === 'STRONG' || tag === 'B') {
    return inner.trim() ? `**${inner}**` : inner;
  }
  if (tag === 'U') {
    return inner.trim() ? `++${inner}++` : inner;
  }
  if (tag === 'EM' || tag === 'I') {
    return inner
      .split('\n')
      .map((part) => (part.trim() ? `*${part}*` : part))
      .join('\n');
  }
  if (tag === 'A') {
    const href = sanitizeSourceUrl(node.getAttribute('href') || '');
    return href && inner.trim() ? `[${inner}](${href})` : inner;
  }
  if (tag === 'SPAN') {
    let out = inner;
    const szAttr = Number(node.getAttribute('data-cms-size'));
    if (Number.isFinite(szAttr) && szAttr >= 12 && szAttr <= 28 && out.trim()) {
      out = `[size=${Math.round(szAttr)}]${out}[/size]`;
    }
    const famAttr = String(node.getAttribute('data-cms-font') || '').trim();
    if (famAttr && famAttr !== 'default' && Object.prototype.hasOwnProperty.call(CMS_FONT_MAP, famAttr) && out.trim()) {
      out = `[font=${famAttr}]${out}[/font]`;
    }
    return out;
  }
  if (VISUAL_BLOCK_TAGS.has(tag)) {
    return `\n${inner}`;
  }
  return inner;
}

function serializeVisualEditorToBodyText(editorEl) {
  if (!editorEl) return '';
  const blocks = [];
  let inlineBuf = '';

  const flushInline = () => {
    const cleaned = inlineBuf.replace(/^\n+|\n+$/g, '');
    if (cleaned.trim()) blocks.push(cleaned);
    inlineBuf = '';
  };

  const hasChildBlock = (el) => {
    for (let i = 0; i < el.childNodes.length; i += 1) {
      const ch = el.childNodes[i];
      if (ch.nodeType === Node.ELEMENT_NODE && (VISUAL_BLOCK_TAGS.has(ch.tagName) || ch.tagName === 'FIGURE' || ch.tagName === 'HR')) {
        return true;
      }
    }
    return false;
  };

  const walk = (parent) => {
    parent.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        inlineBuf += (node.nodeValue || '').replace(/\u200B/g, '').replace(/\u00A0/g, ' ');
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName;

      if (tag === 'HR') {
        flushInline();
        blocks.push('---');
        return;
      }
      if (tag === 'FIGURE') {
        flushInline();
        const rawUrl = node.getAttribute('data-img-url') || node.querySelector('img')?.getAttribute('src') || '';
        if (isSafeBodyImageUrl(rawUrl)) {
          const alt = node.getAttribute('data-img-alt') ?? node.querySelector('figcaption')?.textContent ?? '';
          const sz =
            node.getAttribute('data-img-size') ||
            (node.classList.contains('article-figure--medium')
              ? 'medium'
              : node.classList.contains('article-figure--small')
              ? 'small'
              : 'full');
          blocks.push(formatImageToken(rawUrl, alt, sz));
        }
        return;
      }
      if (tag === 'H4' || tag === 'H2') {
        flushInline();
        const t = serializeInlineNodes(node).replace(/\n+/g, ' ').trim();
        if (t) blocks.push(`## ${t}`);
        return;
      }
      if (tag === 'H5' || tag === 'H3') {
        flushInline();
        const t = serializeInlineNodes(node).replace(/\n+/g, ' ').trim();
        if (t) blocks.push(`### ${t}`);
        return;
      }
      if (tag === 'BLOCKQUOTE') {
        flushInline();
        const raw = serializeInlineNodes(node).replace(/^\n+|\n+$/g, '');
        if (raw.trim()) {
          blocks.push(
            raw
              .split('\n')
              .map((line) => `> ${line}`)
              .join('\n')
          );
        }
        return;
      }
      if (tag === 'P' || tag === 'DIV') {
        flushInline();
        if (hasChildBlock(node)) {
          walk(node);
          flushInline();
        } else {
          const raw = serializeInlineNodes(node).replace(/^\n+|\n+$/g, '');
          if (raw.trim()) blocks.push(raw);
        }
        return;
      }

      inlineBuf += serializeInlineNodes(node);
    });
  };

  walk(editorEl);
  flushInline();
  return blocks.join('\n\n');
}

function renderBlocksIntoVisualEditor(rawBodyWithoutHeader) {
  const editorEl = document.getElementById('cmsVisualEditor');
  if (!editorEl) return;
  const { blocks } = parseCmsBodyBlocks(rawBodyWithoutHeader);
  if (!blocks.length) {
    editorEl.innerHTML = '<p class="article-paragraph"><br></p>';
  } else {
    const html = blocks
      .map((b) => {
        if (b.type === 'divider') return '<hr class="article-divider" contenteditable="false" />';
        if (b.type === 'image') {
          const sizeCls =
            b.size === 'medium'
              ? ' article-figure--medium'
              : b.size === 'small'
              ? ' article-figure--small'
              : '';
          const cap = b.alt ? `<figcaption>${escapeHtml(b.alt)}</figcaption>` : '';
          return `<figure class="article-figure${sizeCls}" contenteditable="false" data-img-url="${escapeHtml(b.url)}" data-img-alt="${escapeHtml(b.alt || '')}" data-img-size="${escapeHtml(b.size || 'full')}"><img src="${escapeHtml(b.url)}" alt="${escapeHtml(b.alt || '')}" referrerpolicy="no-referrer" loading="lazy" />${cap}</figure>`;
        }
        if (b.type === 'subheading') {
          return `<h5 class="article-subheading">${renderCmsInlineRichText(b.content)}</h5>`;
        }
        if (b.type === 'heading') {
          return `<h4 class="article-heading">${renderCmsInlineRichText(b.content)}</h4>`;
        }
        if (b.type === 'quote') {
          return `<blockquote class="article-quote">${renderCmsInlineRichText(b.content)}</blockquote>`;
        }
        return `<p class="article-paragraph">${renderCmsInlineRichText(b.content)}</p>`;
      })
      .join('');
    const lastType = blocks[blocks.length - 1].type;
    const tail = lastType === 'image' || lastType === 'divider' ? '<p class="article-paragraph"><br></p>' : '';
    editorEl.innerHTML = `${html}${tail}`;
  }
  syncVisualEmptyState();
  applyDocStyleToVisualCanvas();
}

function syncVisualToTextarea() {
  if (!state.editor || state.editor.mode !== 'visual') return;
  const editorEl = document.getElementById('cmsVisualEditor');
  const bodyEl = document.getElementById('cmsBodyText');
  if (!editorEl || !bodyEl) return;
  bodyEl.value = serializeVisualEditorToBodyText(editorEl);
  syncVisualEmptyState();
  updateBodyCounter();
  renderBodyImagesManager();
}

function hasActiveVisualSelection() {
  const editorEl = document.getElementById('cmsVisualEditor');
  const r = state.editor?.savedVisualRange;
  if (!editorEl || !r || r.collapsed) return false;
  if (!r.startContainer?.isConnected || !r.endContainer?.isConnected) return false;
  return editorEl.contains(r.commonAncestorContainer);
}

function hasActiveSourceSelection() {
  const s = state.editor?.savedSourceSel;
  return Boolean(s && s.end > s.start);
}

function saveVisualSelection() {
  if (!state.editor || state.editor.mode !== 'visual') return;
  const editorEl = document.getElementById('cmsVisualEditor');
  if (!editorEl) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!editorEl.contains(range.commonAncestorContainer)) return;
  if (document.activeElement !== editorEl && range.collapsed) return;
  state.editor.savedVisualRange = range.cloneRange();
  updateToolbarScopeUI();
}

function saveSourceSelection() {
  if (!state.editor || state.editor.mode !== 'source') return;
  const ta = document.getElementById('cmsBodyText');
  if (!ta) return;
  const start = ta.selectionStart ?? 0;
  const end = ta.selectionEnd ?? 0;
  if (document.activeElement !== ta && start === end) return;
  state.editor.savedSourceSel = { start, end };
  updateToolbarScopeUI();
}

function getRangeFocusElement(range) {
  let node = range.startContainer;
  if (node.nodeType === Node.ELEMENT_NODE && node.childNodes[range.startOffset]) {
    node = node.childNodes[range.startOffset];
  }
  return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
}

function updateToolbarScopeUI() {
  const pill = document.getElementById('cmsToolbarScope');
  const famEl = document.getElementById('cmsFontFamily');
  const fsEl = document.getElementById('cmsFontSize');
  const lhEl = document.getElementById('cmsLineHeight');
  const alEl = document.getElementById('cmsTextAlign');

  const isVisual = (state.editor?.mode || 'visual') === 'visual';
  const hasSel = isVisual ? hasActiveVisualSelection() : hasActiveSourceSelection();
  const docStyle = getCurrentEditorStyle();

  if (pill) {
    pill.textContent = hasSel ? '作用范围：选中文字' : '作用范围：全文';
    pill.classList.toggle('is-selection', hasSel);
  }
  if (lhEl) lhEl.value = docStyle.lineHeight > 0 ? String(docStyle.lineHeight) : 'default';
  if (alEl) alEl.value = docStyle.textAlign;

  if (isVisual && hasSel && state.editor?.savedVisualRange) {
    const el = getRangeFocusElement(state.editor.savedVisualRange);
    const fontSpan = el?.closest?.('[data-cms-font]');
    const sizeSpan = el?.closest?.('[data-cms-size]');
    if (famEl) {
      const fVal = fontSpan?.getAttribute('data-cms-font') || docStyle.fontFamily;
      famEl.value = Object.prototype.hasOwnProperty.call(CMS_FONT_MAP, fVal) ? fVal : 'default';
    }
    if (fsEl) {
      const sVal = sizeSpan?.getAttribute('data-cms-size') || (docStyle.fontSize > 0 ? String(docStyle.fontSize) : 'default');
      const hasOption = Array.from(fsEl.options).some((opt) => opt.value === String(sVal));
      fsEl.value = hasOption ? String(sVal) : 'default';
    }
  } else {
    if (famEl) famEl.value = docStyle.fontFamily;
    if (fsEl) fsEl.value = docStyle.fontSize > 0 ? String(docStyle.fontSize) : 'default';
  }
}

function collectSplitTextNodesInRange(editorEl, rawRange) {
  let startNode = rawRange.startContainer;
  let startOff = rawRange.startOffset;
  let endNode = rawRange.endContainer;
  let endOff = rawRange.endOffset;

  if (endNode.nodeType === Node.TEXT_NODE && endOff > 0 && endOff < endNode.nodeValue.length) {
    endNode.splitText(endOff);
  }
  if (startNode.nodeType === Node.TEXT_NODE && startOff > 0 && startOff < startNode.nodeValue.length) {
    const after = startNode.splitText(startOff);
    if (endNode === startNode) {
      endNode = after;
      endOff -= startOff;
    }
    startNode = after;
    startOff = 0;
  }

  const normRange = document.createRange();
  normRange.setStart(startNode, startOff);
  normRange.setEnd(endNode, endOff);

  const walker = document.createTreeWalker(editorEl, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let current = walker.nextNode();
  while (current) {
    const len = current.nodeValue ? current.nodeValue.length : 0;
    if (
      len > 0 &&
      !current.parentElement?.closest('[contenteditable="false"]') &&
      normRange.comparePoint(current, 0) === 0 &&
      normRange.comparePoint(current, len) === 0
    ) {
      textNodes.push(current);
    }
    current = walker.nextNode();
  }
  return textNodes;
}

function splitAncestorAroundMarkers(editorEl, matchFn) {
  const findTargetForMark = () => {
    const marks = editorEl.querySelectorAll('[data-cms-sel="1"]');
    for (let i = 0; i < marks.length; i += 1) {
      const mark = marks[i];
      let cur = mark.parentNode;
      while (cur && cur !== editorEl) {
        if (cur.nodeType === Node.ELEMENT_NODE && VISUAL_BLOCK_TAGS.has(cur.tagName)) break;
        if (cur.nodeType === Node.ELEMENT_NODE && matchFn(cur)) {
          return { mark, target: cur };
        }
        cur = cur.parentNode;
      }
    }
    return null;
  };

  let guard = 0;
  while (guard < 240) {
    guard += 1;
    const hit = findTargetForMark();
    if (!hit) break;
    const { mark, target } = hit;
    const parentOfTarget = target.parentNode;
    if (!parentOfTarget) break;

    const chain = [];
    let walk = mark;
    while (walk && walk !== target) {
      chain.push(walk);
      walk = walk.parentNode;
    }

    const rBefore = document.createRange();
    rBefore.setStartBefore(target);
    rBefore.setEndBefore(mark);
    const beforeFrag = rBefore.cloneContents();
    pruneEmptyInlineElements(beforeFrag);

    const rAfter = document.createRange();
    rAfter.setStartAfter(mark);
    rAfter.setEndAfter(target);
    const afterFrag = rAfter.cloneContents();
    pruneEmptyInlineElements(afterFrag);

    let middleNode = mark;
    for (let i = 1; i < chain.length; i += 1) {
      const wrapperClone = chain[i].cloneNode(false);
      wrapperClone.appendChild(middleNode);
      middleNode = wrapperClone;
    }

    if (beforeFrag.textContent.length > 0 || beforeFrag.querySelector?.('br,img')) {
      parentOfTarget.insertBefore(beforeFrag, target);
    }
    parentOfTarget.insertBefore(middleNode, target);
    if (afterFrag.textContent.length > 0 || afterFrag.querySelector?.('br,img')) {
      parentOfTarget.insertBefore(afterFrag, target);
    }
    parentOfTarget.removeChild(target);
  }
}

function selectReplacedNodes(editorEl, replacedNodes) {
  if (!replacedNodes.length) return;
  const first = replacedNodes[0];
  const last = replacedNodes[replacedNodes.length - 1];
  const r = document.createRange();
  r.setStartBefore(first);
  r.setEndAfter(last);
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(r);
  }
  if (state.editor) state.editor.savedVisualRange = r.cloneRange();
  editorEl.focus();
}

function applyInlineSpanToRange(rawRange, { attr, val, cssProp, cssVal }) {
  const editorEl = document.getElementById('cmsVisualEditor');
  if (!editorEl || !rawRange || rawRange.collapsed) return;
  const textNodes = collectSplitTextNodesInRange(editorEl, rawRange);
  if (!textNodes.length) return;

  textNodes.forEach((tn) => {
    const mark = document.createElement('span');
    mark.setAttribute('data-cms-sel', '1');
    tn.parentNode.insertBefore(mark, tn);
    mark.appendChild(tn);
  });

  splitAncestorAroundMarkers(editorEl, (el) => el.tagName === 'SPAN' && el.hasAttribute(attr));

  const marks = Array.from(editorEl.querySelectorAll('[data-cms-sel="1"]'));
  const replaced = [];
  marks.forEach((mark) => {
    if (val) {
      const span = document.createElement('span');
      span.setAttribute(attr, val);
      span.style[cssProp] = cssVal;
      while (mark.firstChild) span.appendChild(mark.firstChild);
      mark.parentNode.replaceChild(span, mark);
      replaced.push(span);
    } else {
      const txt = document.createTextNode(mark.textContent || '');
      mark.parentNode.replaceChild(txt, mark);
      replaced.push(txt);
    }
  });

  selectReplacedNodes(editorEl, replaced);
}

function applyInlineTagToRange(rawRange, kind) {
  const editorEl = document.getElementById('cmsVisualEditor');
  if (!editorEl || !rawRange || rawRange.collapsed) return;
  const tagMap = {
    bold: { tag: 'strong', match: (el) => el.tagName === 'STRONG' || el.tagName === 'B' },
    italic: { tag: 'em', match: (el) => el.tagName === 'EM' || el.tagName === 'I' },
    underline: { tag: 'u', match: (el) => el.tagName === 'U' },
  };
  const cfg = tagMap[kind];
  if (!cfg) return;

  const textNodes = collectSplitTextNodesInRange(editorEl, rawRange);
  if (!textNodes.length) return;

  const allWrapped = textNodes.every((tn) => {
    let cur = tn.parentNode;
    while (cur && cur !== editorEl) {
      if (cur.nodeType === Node.ELEMENT_NODE && VISUAL_BLOCK_TAGS.has(cur.tagName)) break;
      if (cur.nodeType === Node.ELEMENT_NODE && cfg.match(cur)) return true;
      cur = cur.parentNode;
    }
    return false;
  });

  textNodes.forEach((tn) => {
    const mark = document.createElement('span');
    mark.setAttribute('data-cms-sel', '1');
    tn.parentNode.insertBefore(mark, tn);
    mark.appendChild(tn);
  });

  splitAncestorAroundMarkers(editorEl, cfg.match);

  const marks = Array.from(editorEl.querySelectorAll('[data-cms-sel="1"]'));
  const replaced = [];
  marks.forEach((mark) => {
    if (!allWrapped) {
      const wrap = document.createElement(cfg.tag);
      while (mark.firstChild) wrap.appendChild(mark.firstChild);
      mark.parentNode.replaceChild(wrap, mark);
      replaced.push(wrap);
    } else {
      const txt = document.createTextNode(mark.textContent || '');
      mark.parentNode.replaceChild(txt, mark);
      replaced.push(txt);
    }
  });

  selectReplacedNodes(editorEl, replaced);
}

function clearSelectionFormatting() {
  if (!state.editor) return;
  if (state.editor.mode !== 'visual') {
    const ta = document.getElementById('cmsBodyText');
    if (!ta) return;
    const start = state.editor.savedSourceSel?.start ?? ta.selectionStart ?? 0;
    const end = state.editor.savedSourceSel?.end ?? ta.selectionEnd ?? 0;
    if (end <= start) return;
    const cleaned = ta.value
      .slice(start, end)
      .replace(/\[font=(?:serif|sans|song|kai|mono)\]/g, '')
      .replace(/\[\/font\]/g, '')
      .replace(/\[size=\d{2}\]/g, '')
      .replace(/\[\/size\]/g, '')
      .replace(/\*\*/g, '')
      .replace(/\+\+/g, '')
      .replace(/\*/g, '');
    replaceTextareaSelection(ta, cleaned, 0, cleaned.length);
    return;
  }

  const editorEl = document.getElementById('cmsVisualEditor');
  if (!editorEl || !hasActiveVisualSelection()) return;
  const textNodes = collectSplitTextNodesInRange(editorEl, state.editor.savedVisualRange);
  if (!textNodes.length) return;

  textNodes.forEach((tn) => {
    const mark = document.createElement('span');
    mark.setAttribute('data-cms-sel', '1');
    tn.parentNode.insertBefore(mark, tn);
    mark.appendChild(tn);
  });

  const isFormatNode = (el) =>
    (el.tagName === 'SPAN' && (el.hasAttribute('data-cms-font') || el.hasAttribute('data-cms-size'))) ||
    el.tagName === 'STRONG' ||
    el.tagName === 'B' ||
    el.tagName === 'EM' ||
    el.tagName === 'I' ||
    el.tagName === 'U';

  splitAncestorAroundMarkers(editorEl, isFormatNode);

  const marks = Array.from(editorEl.querySelectorAll('[data-cms-sel="1"]'));
  const replaced = [];
  marks.forEach((mark) => {
    const txt = document.createTextNode(mark.textContent || '');
    mark.parentNode.replaceChild(txt, mark);
    replaced.push(txt);
  });

  selectReplacedNodes(editorEl, replaced);
  syncVisualToTextarea();
  updateToolbarScopeUI();
}

function getTopLevelBlockOfNode(editorEl, node) {
  let cur = node;
  while (cur && cur.parentNode !== editorEl) {
    cur = cur.parentNode;
  }
  return cur && cur.parentNode === editorEl ? cur : null;
}

function insertNodeInVisualSelection(node, selectAfterNode = null) {
  const editorEl = document.getElementById('cmsVisualEditor');
  if (!editorEl) return;
  const range =
    state.editor?.savedVisualRange && editorEl.contains(state.editor.savedVisualRange.commonAncestorContainer)
      ? state.editor.savedVisualRange.cloneRange()
      : null;

  if (range) {
    range.deleteContents();
    range.insertNode(node);
    const nextRange = document.createRange();
    if (selectAfterNode) {
      nextRange.selectNodeContents(selectAfterNode);
    } else {
      nextRange.setStartAfter(node);
      nextRange.collapse(true);
    }
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    if (state.editor) state.editor.savedVisualRange = nextRange.cloneRange();
  } else {
    let lastP = editorEl.lastElementChild;
    if (!lastP || lastP.tagName !== 'P') {
      lastP = document.createElement('p');
      lastP.className = 'article-paragraph';
      editorEl.appendChild(lastP);
    }
    lastP.appendChild(node);
  }
  editorEl.focus();
}

function applyVisualFormat(kind) {
  if (!state.editor || state.editor.mode !== 'visual') {
    applyTextareaFormat(kind);
    return;
  }
  const editorEl = document.getElementById('cmsVisualEditor');
  if (!editorEl) return;

  if (kind === 'clear') {
    clearSelectionFormatting();
    return;
  }

  if (kind === 'bold' || kind === 'italic' || kind === 'underline') {
    if (hasActiveVisualSelection()) {
      applyInlineTagToRange(state.editor.savedVisualRange, kind);
    } else {
      const labelMap = { bold: '加粗文字', italic: '斜体文字', underline: '下划线文字' };
      const tagMap = { bold: 'strong', italic: 'em', underline: 'u' };
      const el = document.createElement(tagMap[kind]);
      el.textContent = labelMap[kind];
      insertNodeInVisualSelection(el, el);
    }
    syncVisualToTextarea();
    updateToolbarScopeUI();
    return;
  }

  if (kind === 'link') {
    const rawUrl = window.prompt('请输入跳转链接（仅支持 http:// 或 https://）：', 'https://');
    if (!rawUrl) return;
    const cleanUrl = sanitizeSourceUrl(rawUrl.trim());
    if (!cleanUrl) {
      setEditorAlert('请输入合法的 http:// 或 https:// 链接地址。');
      return;
    }
    const a = document.createElement('a');
    a.href = cleanUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.className = 'article-inline-link';
    if (hasActiveVisualSelection()) {
      const txt = state.editor.savedVisualRange.toString() || '链接文字';
      a.textContent = txt;
      insertNodeInVisualSelection(a, a);
    } else {
      a.textContent = '链接文字';
      insertNodeInVisualSelection(a, a);
    }
    syncVisualToTextarea();
    updateToolbarScopeUI();
    return;
  }

  const r =
    state.editor.savedVisualRange && editorEl.contains(state.editor.savedVisualRange.commonAncestorContainer)
      ? state.editor.savedVisualRange
      : null;

  if (kind === 'divider') {
    const hr = document.createElement('hr');
    hr.className = 'article-divider';
    hr.setAttribute('contenteditable', 'false');
    const anchorBlock = r ? getTopLevelBlockOfNode(editorEl, r.endContainer) : editorEl.lastElementChild;
    if (anchorBlock && anchorBlock.parentNode === editorEl) {
      anchorBlock.after(hr);
    } else {
      editorEl.appendChild(hr);
    }
    let nextP = hr.nextElementSibling;
    if (!nextP || nextP.tagName !== 'P') {
      nextP = document.createElement('p');
      nextP.className = 'article-paragraph';
      nextP.innerHTML = '<br>';
      hr.after(nextP);
    }
    const caret = document.createRange();
    caret.setStart(nextP, 0);
    caret.collapse(true);
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(caret);
    }
    state.editor.savedVisualRange = caret.cloneRange();
    editorEl.focus();
    syncVisualToTextarea();
    updateToolbarScopeUI();
    return;
  }

  if (kind === 'p' || kind === 'h2' || kind === 'h3' || kind === 'quote') {
    const blockCfg = {
      p: { tag: 'p', cls: 'article-paragraph' },
      h2: { tag: 'h4', cls: 'article-heading' },
      h3: { tag: 'h5', cls: 'article-subheading' },
      quote: { tag: 'blockquote', cls: 'article-quote' },
    }[kind];

    const targets = [];
    if (r) {
      Array.from(editorEl.children).forEach((child) => {
        if (child.tagName === 'HR' || child.tagName === 'FIGURE') return;
        if (r.intersectsNode(child)) targets.push(child);
      });
      if (!targets.length) {
        const blk = getTopLevelBlockOfNode(editorEl, r.startContainer);
        if (blk && blk.tagName !== 'HR' && blk.tagName !== 'FIGURE') targets.push(blk);
      }
    }
    if (!targets.length && editorEl.lastElementChild && editorEl.lastElementChild.tagName !== 'HR' && editorEl.lastElementChild.tagName !== 'FIGURE') {
      targets.push(editorEl.lastElementChild);
    }
    if (!targets.length) {
      const p = document.createElement(blockCfg.tag);
      p.className = blockCfg.cls;
      p.innerHTML = '<br>';
      editorEl.appendChild(p);
      targets.push(p);
    }

    const created = targets.map((oldEl) => {
      const nextEl = document.createElement(blockCfg.tag);
      nextEl.className = blockCfg.cls;
      nextEl.innerHTML = oldEl.innerHTML || '<br>';
      oldEl.replaceWith(nextEl);
      return nextEl;
    });

    const nextRange = document.createRange();
    nextRange.selectNodeContents(created[0]);
    if (created.length > 1) {
      nextRange.setEndAfter(created[created.length - 1]);
    } else if (!created[0].textContent.trim()) {
      nextRange.collapse(true);
    }
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    state.editor.savedVisualRange = nextRange.cloneRange();
    editorEl.focus();
    syncVisualToTextarea();
    updateToolbarScopeUI();
  }
}

function setEditorMode(mode) {
  const nextMode = mode === 'source' ? 'source' : 'visual';
  const prevMode = state.editor?.mode || 'visual';
  const visualBtn = document.getElementById('cmsModeVisualBtn');
  const sourceBtn = document.getElementById('cmsModeSourceBtn');
  const editorEl = document.getElementById('cmsVisualEditor');
  const bodyEl = document.getElementById('cmsBodyText');

  if (prevMode === 'visual' && nextMode === 'source') {
    syncVisualToTextarea();
  } else if (prevMode === 'source' && nextMode === 'visual' && bodyEl) {
    renderBlocksIntoVisualEditor(bodyEl.value);
  }

  if (state.editor) {
    state.editor.mode = nextMode;
    state.editor.savedVisualRange = null;
    state.editor.savedSourceSel = null;
  }

  const isVisual = nextMode === 'visual';
  if (visualBtn) {
    visualBtn.classList.toggle('is-active', isVisual);
    visualBtn.setAttribute('aria-selected', isVisual ? 'true' : 'false');
  }
  if (sourceBtn) {
    sourceBtn.classList.toggle('is-active', !isVisual);
    sourceBtn.setAttribute('aria-selected', !isVisual ? 'true' : 'false');
  }
  if (editorEl) editorEl.classList.toggle('is-hidden', !isVisual);
  if (bodyEl) bodyEl.classList.toggle('is-hidden', isVisual);

  applyDocStyleToVisualCanvas();
  updateBodyCounter();
  renderBodyImagesManager();
  updateToolbarScopeUI();
}

function setImgInsertPanelOpen(open) {
  const panel = document.getElementById('cmsImgInsertPanel');
  const btn = document.getElementById('cmsToggleImgPanelBtn');
  if (panel) panel.classList.toggle('is-hidden', !open);
  if (btn) {
    btn.classList.toggle('is-active', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
}

function setImgInsertHint(msg, isError = false) {
  const hint = document.getElementById('cmsImgInsertHint');
  if (!hint) return;
  hint.textContent = msg;
  hint.style.color = isError ? 'var(--danger)' : '';
}

function handleFontFamilyChange(val) {
  if (!state.editor) return;
  const fam = Object.prototype.hasOwnProperty.call(CMS_FONT_MAP, val) ? val : 'default';
  if (state.editor.mode === 'visual' && hasActiveVisualSelection()) {
    applyInlineSpanToRange(state.editor.savedVisualRange, {
      attr: 'data-cms-font',
      val: fam === 'default' ? '' : fam,
      cssProp: 'fontFamily',
      cssVal: fam === 'default' ? '' : CMS_FONT_MAP[fam],
    });
    syncVisualToTextarea();
    updateToolbarScopeUI();
    return;
  }
  if (state.editor.mode === 'source' && hasActiveSourceSelection()) {
    const ta = document.getElementById('cmsBodyText');
    if (ta) {
      const { start, end } = state.editor.savedSourceSel;
      const inner = ta.value.slice(start, end);
      const stripped = inner.replace(/\[font=(?:serif|sans|song|kai|mono)\]/g, '').replace(/\[\/font\]/g, '');
      const rep = fam === 'default' ? stripped : `[font=${fam}]${stripped}[/font]`;
      replaceTextareaSelection(ta, rep, 0, rep.length);
      state.editor.savedSourceSel = { start, end: start + rep.length };
      updateToolbarScopeUI();
    }
    return;
  }
  state.editor.docStyle = sanitizeCmsStyle({ ...getCurrentEditorStyle(), fontFamily: fam });
  applyDocStyleToVisualCanvas();
  updateBodyCounter();
  updateToolbarScopeUI();
}

function handleFontSizeChange(val) {
  if (!state.editor) return;
  const isDef = val === 'default';
  const num = Number(val);
  if (state.editor.mode === 'visual' && hasActiveVisualSelection()) {
    const px = !isDef && Number.isFinite(num) ? Math.max(12, Math.min(28, Math.round(num))) : 0;
    applyInlineSpanToRange(state.editor.savedVisualRange, {
      attr: 'data-cms-size',
      val: px > 0 ? String(px) : '',
      cssProp: 'fontSize',
      cssVal: px > 0 ? `${px}px` : '',
    });
    syncVisualToTextarea();
    updateToolbarScopeUI();
    return;
  }
  if (state.editor.mode === 'source' && hasActiveSourceSelection()) {
    const ta = document.getElementById('cmsBodyText');
    if (ta) {
      const { start, end } = state.editor.savedSourceSel;
      const inner = ta.value.slice(start, end);
      const stripped = inner.replace(/\[size=\d{2}\]/g, '').replace(/\[\/size\]/g, '');
      const px = !isDef && Number.isFinite(num) ? Math.max(12, Math.min(28, Math.round(num))) : 0;
      const rep = px > 0 ? `[size=${px}]${stripped}[/size]` : stripped;
      replaceTextareaSelection(ta, rep, 0, rep.length);
      state.editor.savedSourceSel = { start, end: start + rep.length };
      updateToolbarScopeUI();
    }
    return;
  }
  state.editor.docStyle = sanitizeCmsStyle({
    ...getCurrentEditorStyle(),
    fontSize: isDef ? 0 : num,
  });
  applyDocStyleToVisualCanvas();
  updateBodyCounter();
  updateToolbarScopeUI();
}

function replaceTextareaSelection(textarea, replacement, selectStartOffset = 0, selectEndOffset = 0) {
  const start = state.editor?.savedSourceSel?.start ?? textarea.selectionStart ?? textarea.value.length;
  const end = state.editor?.savedSourceSel?.end ?? textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  textarea.value = `${before}${replacement}${after}`;
  textarea.focus();
  const nextStart = start + selectStartOffset;
  const nextEnd = selectEndOffset ? start + selectEndOffset : start + replacement.length;
  try {
    textarea.setSelectionRange(nextStart, nextEnd);
  } catch {
    // ignore selection errors
  }
  if (state.editor) state.editor.savedSourceSel = { start: nextStart, end: nextEnd };
  updateBodyCounter();
  renderBodyImagesManager();
}

function applyTextareaFormat(kind) {
  const ta = document.getElementById('cmsBodyText');
  if (!ta) return;
  const start = state.editor?.savedSourceSel?.start ?? ta.selectionStart ?? ta.value.length;
  const end = state.editor?.savedSourceSel?.end ?? ta.selectionEnd ?? ta.value.length;
  const sel = ta.value.slice(start, end);
  const beforeChar = start > 0 ? ta.value[start - 1] : '\n';
  const leadBreak = start === 0 ? '' : beforeChar === '\n' ? '\n' : '\n\n';
  const afterChar = end < ta.value.length ? ta.value[end] : '\n';
  const trailBreak = end === ta.value.length ? '' : afterChar === '\n' ? '\n' : '\n\n';

  if (kind === 'clear') {
    clearSelectionFormatting();
  } else if (kind === 'p') {
    const cleaned = (sel || '')
      .split('\n')
      .map((l) => l.replace(/^(#{2,3}|>)\s?/, ''))
      .join('\n');
    if (cleaned) replaceTextareaSelection(ta, cleaned, 0, cleaned.length);
  } else if (kind === 'bold') {
    const inner = sel || '加粗文字';
    replaceTextareaSelection(ta, `**${inner}**`, 2, 2 + inner.length);
  } else if (kind === 'italic') {
    const inner = sel || '斜体文字';
    replaceTextareaSelection(ta, `*${inner}*`, 1, 1 + inner.length);
  } else if (kind === 'underline') {
    const inner = sel || '下划线文字';
    replaceTextareaSelection(ta, `++${inner}++`, 2, 2 + inner.length);
  } else if (kind === 'h2') {
    const inner = sel || '小标题';
    const rep = `${leadBreak}## ${inner}${trailBreak}`;
    replaceTextareaSelection(ta, rep, leadBreak.length + 3, leadBreak.length + 3 + inner.length);
  } else if (kind === 'h3') {
    const inner = sel || '三级标题';
    const rep = `${leadBreak}### ${inner}${trailBreak}`;
    replaceTextareaSelection(ta, rep, leadBreak.length + 4, leadBreak.length + 4 + inner.length);
  } else if (kind === 'quote') {
    const raw = sel || '引用文字';
    const quoted = raw
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n');
    const rep = `${leadBreak}${quoted}${trailBreak}`;
    replaceTextareaSelection(ta, rep, leadBreak.length + 2, leadBreak.length + quoted.length);
  } else if (kind === 'divider') {
    const rep = `${leadBreak}---${trailBreak || '\n\n'}`;
    replaceTextareaSelection(ta, rep, rep.length, rep.length);
  } else if (kind === 'link') {
    const rawUrl = window.prompt('请输入跳转链接（仅支持 http:// 或 https://）：', 'https://');
    if (!rawUrl) return;
    const cleanUrl = sanitizeSourceUrl(rawUrl.trim());
    if (!cleanUrl) {
      setEditorAlert('请输入合法的 http:// 或 https:// 链接地址。');
      return;
    }
    const label = sel || '链接文字';
    const rep = `[${label}](${cleanUrl})`;
    replaceTextareaSelection(ta, rep, 1, 1 + label.length);
  }
}

function insertBodyImage(url, alt, size = 'full') {
  const ta = document.getElementById('cmsBodyText');
  const editorEl = document.getElementById('cmsVisualEditor');
  if (!ta) return false;
  const cleanUrl = String(url || '').trim();
  if (!isSafeBodyImageUrl(cleanUrl)) {
    setImgInsertHint('请输入合法的 https:// 图片链接（或点击本地选图压缩插入）', true);
    return false;
  }
  if (state.editor?.mode === 'visual') syncVisualToTextarea();

  const token = formatImageToken(cleanUrl, alt, size);
  const projected = composeCmsBodyText(getCurrentEditorStyle(), `${ta.value}\n\n${token}`);
  if (projected.length > 30000) {
    setImgInsertHint(`超出 30000 字符上限（当前预计 ${projected.length} 字符），请改用 https:// 外链图片。`, true);
    return false;
  }

  if (state.editor?.mode === 'visual' && editorEl) {
    const cleanAlt = String(alt || '').replace(/[\[\]|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    const cleanSize = size === 'medium' || size === 'small' ? size : 'full';
    const fig = document.createElement('figure');
    fig.className = `article-figure${cleanSize === 'medium' ? ' article-figure--medium' : cleanSize === 'small' ? ' article-figure--small' : ''}`;
    fig.setAttribute('contenteditable', 'false');
    fig.setAttribute('data-img-url', cleanUrl);
    fig.setAttribute('data-img-alt', cleanAlt);
    fig.setAttribute('data-img-size', cleanSize);
    const img = document.createElement('img');
    img.src = cleanUrl;
    img.alt = cleanAlt;
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.setAttribute('loading', 'lazy');
    fig.appendChild(img);
    if (cleanAlt) {
      const cap = document.createElement('figcaption');
      cap.textContent = cleanAlt;
      fig.appendChild(cap);
    }

    const r =
      state.editor?.savedVisualRange && editorEl.contains(state.editor.savedVisualRange.commonAncestorContainer)
        ? state.editor.savedVisualRange
        : null;
    const anchorBlock = r ? getTopLevelBlockOfNode(editorEl, r.endContainer) : editorEl.lastElementChild;
    if (anchorBlock && anchorBlock.parentNode === editorEl) {
      anchorBlock.after(fig);
    } else {
      editorEl.appendChild(fig);
    }

    let nextP = fig.nextElementSibling;
    if (!nextP || nextP.tagName !== 'P') {
      nextP = document.createElement('p');
      nextP.className = 'article-paragraph';
      nextP.innerHTML = '<br>';
      fig.after(nextP);
    }
    const caret = document.createRange();
    caret.setStart(nextP, 0);
    caret.collapse(true);
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(caret);
    }
    state.editor.savedVisualRange = caret.cloneRange();
    editorEl.focus();
    syncVisualToTextarea();
  } else {
    const start = state.editor?.savedSourceSel?.start ?? ta.selectionStart ?? ta.value.length;
    const end = state.editor?.savedSourceSel?.end ?? ta.selectionEnd ?? ta.value.length;
    const beforeChar = start > 0 ? ta.value[start - 1] : '\n';
    const leadBreak = start === 0 ? '' : beforeChar === '\n' ? '\n' : '\n\n';
    const afterChar = end < ta.value.length ? ta.value[end] : '\n';
    const trailBreak = end === ta.value.length ? '\n\n' : afterChar === '\n' ? '\n' : '\n\n';
    const rep = `${leadBreak}${token}${trailBreak}`;
    replaceTextareaSelection(ta, rep, rep.length, rep.length);
  }

  const urlInput = document.getElementById('cmsInlineImgUrl');
  const altInput = document.getElementById('cmsInlineImgAlt');
  if (urlInput) urlInput.value = '';
  if (altInput) altInput.value = '';
  setImgInsertHint('支持 https:// 外链或本地图片自动压缩（WebP）嵌入', false);
  setImgInsertPanelOpen(false);
  return true;
}

function loadImageElementFromFile(file) {
  return new Promise((resolve, reject) => {
    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      reject(new Error('无法读取该图片文件'));
    };
    img.src = objUrl;
  });
}

async function compressLocalImageToDataUrl(file, maxChars) {
  const img = await loadImageElementFromFile(file);
  const natW = img.naturalWidth || img.width || 640;
  const natH = img.naturalHeight || img.height || 480;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持图片压缩');

  const widths = [640, 480, 360];
  const qualities = [0.74, 0.58, 0.45];
  const formats = ['image/webp', 'image/jpeg'];

  for (const maxW of widths) {
    const scale = Math.min(1, maxW / natW);
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));
    canvas.width = w;
    canvas.height = h;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    for (const mime of formats) {
      for (const q of qualities) {
        const dataUrl = canvas.toDataURL(mime, q);
        if (dataUrl.startsWith('data:image/') && dataUrl.length <= maxChars) {
          return dataUrl;
        }
      }
    }
  }
  return null;
}

function findBodyImageTokens(text) {
  const re = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
  const found = [];
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const rawUrl = m[2].trim();
    if (!isSafeBodyImageUrl(rawUrl)) continue;
    const meta = parseImageMeta(m[1]);
    found.push({
      start: m.index,
      end: m.index + m[0].length,
      rawToken: m[0],
      url: rawUrl,
      alt: meta.alt,
      size: meta.size,
      isData: DATA_IMAGE_RE.test(rawUrl),
    });
  }
  return found;
}

function renderBodyImagesManager() {
  const wrap = document.getElementById('cmsBodyImagesWrap');
  const ta = document.getElementById('cmsBodyText');
  if (!wrap || !ta) return;

  const found = findBodyImageTokens(ta.value || '');
  if (!found.length) {
    wrap.dataset.imgSig = '';
    wrap.classList.add('is-hidden');
    wrap.innerHTML = '';
    return;
  }

  const sig = found.map((img) => `${img.url}|${img.alt}|${img.size}`).join('\n');
  if (wrap.dataset.imgSig === sig) {
    wrap.classList.remove('is-hidden');
    return;
  }
  wrap.dataset.imgSig = sig;

  wrap.classList.remove('is-hidden');
  wrap.innerHTML = `
    <div class="body-images-head">正文已包含图片（${found.length} 张）</div>
    ${found
      .map(
        (img, i) => `
      <div class="body-img-chip" data-img-idx="${i}">
        <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.alt || '')}" class="body-img-thumb" referrerpolicy="no-referrer" />
        <div class="body-img-meta">
          <span class="body-img-caption">${escapeHtml(img.alt || '未填写图注')}</span>
          <span class="body-img-src">${img.isData ? `本地压缩图 · 约 ${Math.round(img.url.length / 1024)} KB` : escapeHtml(img.url)}</span>
        </div>
        <div class="body-img-actions">
          <select class="toolbar-select" data-body-img-size="${i}" aria-label="图片宽度">
            <option value="full" ${img.size === 'full' ? 'selected' : ''}>通栏 100%</option>
            <option value="medium" ${img.size === 'medium' ? 'selected' : ''}>居中 75%</option>
            <option value="small" ${img.size === 'small' ? 'selected' : ''}>小图 50%</option>
          </select>
          ${
            !img.isData
              ? `<button type="button" class="admin-btn admin-btn--sm" data-body-img-cover="${i}">设为封面</button>`
              : ''
          }
          <button type="button" class="admin-btn admin-btn--sm admin-btn--danger" data-body-img-del="${i}">删除</button>
        </div>
      </div>`
      )
      .join('')}
  `;

  wrap.querySelectorAll('[data-body-img-size]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const idx = Number(sel.dataset.bodyImgSize);
      const current = findBodyImageTokens(ta.value || '')[idx];
      if (!current) return;
      const nextToken = formatImageToken(current.url, current.alt, sel.value);
      ta.value = `${ta.value.slice(0, current.start)}${nextToken}${ta.value.slice(current.end)}`;
      if (state.editor?.mode === 'visual') renderBlocksIntoVisualEditor(ta.value);
      updateBodyCounter();
      renderBodyImagesManager();
    });
  });

  wrap.querySelectorAll('[data-body-img-cover]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.bodyImgCover);
      const current = findBodyImageTokens(ta.value || '')[idx];
      if (!current || current.isData) return;
      const coverEl = document.getElementById('cmsImage');
      if (coverEl) {
        coverEl.value = current.url;
        updateImagePreview(current.url);
      }
      setBanner('已设为封面图，保存后同步前台', 'ok');
    });
  });

  wrap.querySelectorAll('[data-body-img-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.bodyImgDel);
      const current = findBodyImageTokens(ta.value || '')[idx];
      if (!current) return;
      const before = ta.value.slice(0, current.start).replace(/\n{2,}$/, '\n\n');
      const after = ta.value.slice(current.end).replace(/^\n{2,}/, '');
      ta.value = `${before}${after}`.replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');
      if (state.editor?.mode === 'visual') renderBlocksIntoVisualEditor(ta.value);
      updateBodyCounter();
      renderBodyImagesManager();
    });
  });
}

function openCmsEditorDrawer({
  kind,
  docId,
  existingDoc,
  scrapedItem,
  modeTag,
  heading,
  values,
  channelLocked,
  sourceUrlLocked,
  revertBtnLabel,
  canDelete,
}) {
  const concertParsed = splitConcertMetaHeader(values.bodyText || '');
  const parsedBody = splitCmsStyleHeader(concertParsed.rest);
  const logicalChannel = values.channel || 'news';
  state.editor = {
    kind,
    docId,
    existingDoc,
    scrapedItem,
    channel: logicalChannel,
    docStyle: parsedBody.style,
    mode: 'visual',
    savedVisualRange: null,
    savedSourceSel: null,
  };
  setEditorAlert('');

  document.getElementById('cmsEditorModeTag').textContent = modeTag;
  document.getElementById('cmsEditorTitle').textContent = heading;

  const chEl = document.getElementById('cmsChannel');
  const srcEl = document.getElementById('cmsSource');
  const titleEl = document.getElementById('cmsTitle');
  const sumEl = document.getElementById('cmsSummary');
  const imgEl = document.getElementById('cmsImage');
  const tagsEl = document.getElementById('cmsTags');
  const pubAtEl = document.getElementById('cmsPublishedAt');
  const srcUrlEl = document.getElementById('cmsSourceUrl');
  const bodyEl = document.getElementById('cmsBodyText');
  const pubChk = document.getElementById('cmsPublished');
  const pinChk = document.getElementById('cmsPinned');
  const hidChk = document.getElementById('cmsHidden');
  const delBtn = document.getElementById('cmsDeleteBtn');
  const revertBtn = document.getElementById('cmsDeleteOrRevertBtn');

  chEl.value = logicalChannel;
  chEl.disabled = Boolean(channelLocked);
  srcEl.value = values.source || '';
  titleEl.value = values.title || '';
  sumEl.value = values.summary || '';
  imgEl.value = values.image || '';
  tagsEl.value = visibleTagsOf(values.tags).join(', ');
  pubAtEl.value = toDatetimeLocalValue(values.publishedAt || Date.now());
  srcUrlEl.value = values.sourceUrl || '';
  srcUrlEl.readOnly = Boolean(sourceUrlLocked);

  const isConcert = logicalChannel === 'concerts';
  setConcertFieldsVisible(isConcert);
  populateConcertFields(values.concertMeta || concertParsed.meta || {});

  setEditorStyleControls(parsedBody.style);
  bodyEl.value = parsedBody.body;
  renderBlocksIntoVisualEditor(parsedBody.body);
  const visualEl = document.getElementById('cmsVisualEditor');
  if (visualEl) visualEl.scrollTop = 0;
  setEditorMode('visual');
  setImgInsertPanelOpen(false);
  setImgInsertHint('支持 https:// 外链或本地图片自动压缩（WebP）嵌入', false);
  const imgWrap = document.getElementById('cmsBodyImagesWrap');
  if (imgWrap) delete imgWrap.dataset.imgSig;
  renderBodyImagesManager();

  pubChk.checked = values.published !== false;
  pinChk.checked = Boolean(values.pinned);
  hidChk.checked = Boolean(values.hidden);

  updateImagePreview(imgEl.value);

  if (delBtn) {
    if (canDelete) {
      delBtn.textContent = kind === 'custom' ? '永久删除' : '删除条目';
      delBtn.classList.remove('is-hidden');
    } else {
      delBtn.classList.add('is-hidden');
    }
  }

  if (revertBtn) {
    if (revertBtnLabel && existingDoc) {
      revertBtn.textContent = revertBtnLabel;
      revertBtn.classList.remove('is-hidden');
    } else {
      revertBtn.classList.add('is-hidden');
    }
  }

  const overlay = document.getElementById('cmsEditorOverlay');
  const drawer = document.getElementById('cmsEditorDrawer');
  overlay.classList.add('is-open');
  overlay.setAttribute('aria-hidden', 'false');
  drawer.classList.add('is-open');
  drawer.setAttribute('aria-hidden', 'false');
  drawer.removeAttribute('inert');
  document.body.style.overflow = 'hidden';
}

function openCmsEditorForCustom(defaultChannel = 'news') {
  const isConcert = defaultChannel === 'concerts';
  openCmsEditorDrawer({
    kind: 'custom',
    docId: null,
    existingDoc: null,
    scrapedItem: null,
    modeTag: isConcert ? '演出补录' : '原创发布',
    heading: isConcert ? '补录 / 发布演出信息' : '发布原创内容',
    channelLocked: false,
    sourceUrlLocked: false,
    revertBtnLabel: '',
    canDelete: false,
    values: {
      channel: defaultChannel,
      source: 'DopeMusicCN 编辑部',
      title: '',
      summary: '',
      image: '',
      tags: [],
      publishedAt: new Date().toISOString(),
      sourceUrl: '',
      bodyText: '',
      concertMeta: isConcert ? { region: 'CN', type: 'tour', status: 'onsale', time: '19:30' } : {},
      published: true,
      pinned: false,
      hidden: false,
    },
  });
}

function openCmsEditorForExistingCustom(cmsDoc) {
  const logicalCh = logicalChannelOf(cmsDoc);
  const isConcert = logicalCh === 'concerts';
  openCmsEditorDrawer({
    kind: 'custom',
    docId: cmsDoc.id,
    existingDoc: cmsDoc,
    scrapedItem: null,
    modeTag: isConcert ? '演出编辑' : '原创编辑',
    heading: isConcert ? '编辑补录演出信息' : '编辑原创内容',
    channelLocked: true,
    sourceUrlLocked: true,
    revertBtnLabel: '',
    canDelete: true,
    values: {
      channel: logicalCh,
      source: cmsDoc.source || '',
      title: cmsDoc.title || '',
      summary: cmsDoc.summary || '',
      image: cmsDoc.image || '',
      tags: visibleTagsOf(cmsDoc.tags),
      publishedAt: cmsDoc.publishedAt || Date.now(),
      sourceUrl: cmsDoc.sourceUrl || '',
      bodyText: cmsDoc.bodyText || '',
      published: cmsDoc.published !== false,
      pinned: Boolean(cmsDoc.pinned),
      hidden: Boolean(cmsDoc.hidden),
    },
  });
}

function openCmsEditorForScraped(channel, scrapedItem, existingOverride) {
  const isConcert = channel === 'concerts';
  const sourceUrl = existingOverride?.sourceUrl || scrapedItem?.url || '';
  let scrapedConcertBody = '';
  if (isConcert) {
    if (String(scrapedItem?.notes || '').trim()) {
      scrapedConcertBody = String(scrapedItem.notes).trim();
    } else if (Array.isArray(scrapedItem?.detail_blocks) && scrapedItem.detail_blocks.length) {
      scrapedConcertBody = scrapedItem.detail_blocks
        .map((b) => {
          if (b?.type === 'text' && b.content) return String(b.content).trim();
          if (b?.type === 'image' && b.url) {
            const u = sanitizeHttpsUrl(String(b.url).trim());
            if (!u) return '';
            const cap = String(b.caption || '').replace(/[\[\]|]/g, ' ').trim().slice(0, 80);
            return `![${cap}](${u})`;
          }
          return '';
        })
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 30000);
    }
  }
  const initialBody =
    existingOverride && existingOverride.bodyText
      ? existingOverride.bodyText
      : isConcert
      ? scrapedConcertBody
      : extractBodyTextFromScraped(scrapedItem);
  const wasDeleted = isCmsDocDeleted(existingOverride);
  const ovConcertMeta = existingOverride ? splitConcertMetaHeader(existingOverride.bodyText || '').meta : {};
  const concertMeta = isConcert
    ? {
        artist: ovConcertMeta.artist || scrapedItem?.artist || '',
        region: ovConcertMeta.region || scrapedItem?.region || 'CN',
        city: ovConcertMeta.city || scrapedItem?.city || '',
        date: ovConcertMeta.date || scrapedItem?.date || '',
        end_date: ovConcertMeta.end_date || scrapedItem?.end_date || '',
        time: ovConcertMeta.time || scrapedItem?.time || '19:30',
        venue: ovConcertMeta.venue || scrapedItem?.venue || '',
        type: ovConcertMeta.type || scrapedItem?.type || 'tour',
        status: ovConcertMeta.status || scrapedItem?.status || 'onsale',
        price_range: ovConcertMeta.price_range || scrapedItem?.price_range || '',
        support: ovConcertMeta.support || scrapedItem?.support || '',
        tour_poster: ovConcertMeta.tour_poster || scrapedItem?.tour_poster || '',
      }
    : null;

  openCmsEditorDrawer({
    kind: 'override',
    docId: existingOverride ? existingOverride.id : makeOverrideDocId(channel, sourceUrl),
    existingDoc: existingOverride || null,
    scrapedItem,
    modeTag: wasDeleted ? '已删除条目（保存即可恢复）' : existingOverride ? '修订抓取内容（已有覆盖）' : '修订抓取内容',
    heading: isConcert ? '编辑演出信息' : '编辑新闻 / 资讯条目',
    channelLocked: true,
    sourceUrlLocked: true,
    revertBtnLabel: existingOverride ? '还原为原始抓取内容' : '',
    canDelete: !wasDeleted,
    values: {
      channel,
      source: String(existingOverride?.source || scrapedItem?.source || '').slice(0, 80),
      title: String(existingOverride?.title || scrapedItem?.title || '').slice(0, 220),
      summary: String(existingOverride?.summary || scrapedItem?.summary || '').slice(0, 600),
      image: existingOverride?.image || sanitizeHttpsUrl(scrapedItem?.image || ''),
      tags:
        existingOverride && visibleTagsOf(existingOverride.tags).length
          ? visibleTagsOf(existingOverride.tags)
          : visibleTagsOf(scrapedItem?.tags),
      publishedAt: existingOverride?.publishedAt || scrapedItem?.published_at || new Date().toISOString(),
      sourceUrl,
      bodyText: initialBody,
      concertMeta,
      published: existingOverride ? existingOverride.published !== false : true,
      pinned: Boolean(existingOverride?.pinned),
      hidden: wasDeleted ? false : Boolean(existingOverride?.hidden),
    },
  });
}

function closeCmsEditor() {
  state.editor = null;
  const overlay = document.getElementById('cmsEditorOverlay');
  const drawer = document.getElementById('cmsEditorDrawer');
  overlay?.classList.remove('is-open');
  overlay?.setAttribute('aria-hidden', 'true');
  drawer?.classList.remove('is-open');
  drawer?.setAttribute('aria-hidden', 'true');
  drawer?.setAttribute('inert', '');
  document.body.style.overflow = '';
}

async function handleCmsEditorSubmit(e) {
  e.preventDefault();
  if (!state.editor || !state.isAdmin || !db || !state.user) return;
  setEditorAlert('');

  const { kind, existingDoc } = state.editor;
  const channel = document.getElementById('cmsChannel').value;
  const isConcert = channel === 'concerts';
  const source = document.getElementById('cmsSource').value.trim();
  const title = document.getElementById('cmsTitle').value.trim();
  const summary = document.getElementById('cmsSummary').value.trim();
  const rawImage = document.getElementById('cmsImage').value.trim();
  const userTags = parseTagsInput(document.getElementById('cmsTags').value);
  const tags = buildFirestoreTags(channel, userTags, { deleted: false });
  const publishedAt = fromDatetimeLocalValue(document.getElementById('cmsPublishedAt').value);
  const rawSourceUrl = document.getElementById('cmsSourceUrl').value.trim();
  if (state.editor.mode === 'visual') {
    syncVisualToTextarea();
  }
  const styledBody = composeCmsBodyText(getCurrentEditorStyle(), document.getElementById('cmsBodyText').value);
  let bodyText = styledBody;
  let concertMeta = null;
  if (isConcert) {
    concertMeta = readConcertFieldsFromForm();
    const header = composeConcertMetaHeader(concertMeta);
    bodyText = header ? (styledBody ? `${header}\n\n${styledBody}` : header) : styledBody;
  }
  const published = document.getElementById('cmsPublished').checked;
  const pinned = document.getElementById('cmsPinned').checked;
  const hidden = document.getElementById('cmsHidden').checked;

  if (!hidden && (!title || title.length > 220)) {
    setEditorAlert(isConcert ? '请输入 1–220 字的有效演出标题。' : '请输入 1–220 字的有效文章标题。');
    return;
  }
  if (isConcert && kind === 'custom' && !hidden) {
    if (!concertMeta?.artist) {
      setEditorAlert('补录演出信息时请填写领衔艺人或组合名称。');
      return;
    }
    if (!concertMeta?.date) {
      setEditorAlert('补录演出信息时请选择演出日期。');
      return;
    }
  }
  if (summary.length > 600) {
    setEditorAlert('列表摘要最多 600 字。');
    return;
  }
  if (source.length > 80) {
    setEditorAlert('来源标注最多 80 字。');
    return;
  }
  if (rawImage && !sanitizeHttpsUrl(rawImage)) {
    setEditorAlert('封面图片地址必须是合法的 https:// 链接（或留空）。');
    return;
  }
  if (rawSourceUrl && !sanitizeSourceUrl(rawSourceUrl)) {
    setEditorAlert('原文参考 / 购票链接必须是合法的 http:// 或 https:// 地址（或留空）。');
    return;
  }
  if (kind === 'override' && rawSourceUrl.length < 8) {
    setEditorAlert('修订抓取内容需要保留有效的原始链接。');
    return;
  }
  if (bodyText.length > 30000) {
    setEditorAlert(`正文与排版数据共 ${bodyText.length} 字符，超过 30000 上限；请精简文字或改用 https:// 外链图片。`);
    return;
  }

  const saveBtn = document.getElementById('cmsSaveBtn');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
  }

  const docId = state.editor.docId || makeCustomDocId();
  try {
    if (existingDoc) {
      const updates = {
        title,
        summary,
        source,
        image: rawImage ? sanitizeHttpsUrl(rawImage) : '',
        tags,
        bodyText,
        hidden,
        pinned,
        published,
        publishedAt: publishedAt.slice(0, 40),
        updatedBy: state.user.uid,
        updatedAt: serverTimestamp(),
      };
      await updateDoc(doc(db, 'cms_items', docId), updates);
      const idx = state.cmsItems.findIndex((c) => c.id === docId);
      if (idx >= 0) {
        state.cmsItems[idx] = { ...state.cmsItems[idx], ...updates, updatedAt: new Date() };
      }
      setBanner(published ? '已保存修改并实时同步至前台' : '已保存为后台草稿', 'ok');
    } else {
      const payload = {
        channel: storageChannelOf(channel),
        mode: kind,
        sourceUrl: rawSourceUrl ? sanitizeSourceUrl(rawSourceUrl) : '',
        title,
        summary,
        source: source || (kind === 'custom' ? 'DopeMusicCN 编辑部' : ''),
        image: rawImage ? sanitizeHttpsUrl(rawImage) : '',
        tags,
        bodyText,
        hidden,
        pinned,
        published,
        publishedAt: publishedAt.slice(0, 40),
        updatedBy: state.user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, 'cms_items', docId), payload);
      state.cmsItems.unshift({ id: docId, ...payload, createdAt: new Date(), updatedAt: new Date() });
      setBanner(
        kind === 'custom'
          ? published
            ? isConcert
              ? '演出信息已发布至前台「演出信息」页'
              : '原创内容已发布至前台站点'
            : '内容已存入草稿箱'
          : isConcert
          ? '演出修订已保存并实时同步至前台'
          : '文章修订已保存并实时同步至前台',
        'ok'
      );
    }
    closeCmsEditor();
    updateSidebarBadges();
    renderActiveView();
  } catch (err) {
    setEditorAlert(formatUserFacingError(err, '保存失败，请核对字段格式后重试。'));
    handleFirestoreError(err, existingDoc ? OperationType.UPDATE : OperationType.CREATE, `cms_items/${docId}`);
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存并同步';
    }
  }
}

/* ==========================================
   VIEW 3: USER MANAGEMENT
   ========================================== */
function renderUsersView(root) {
  const f = state.userFilter;
  const qLow = f.q.trim().toLowerCase();

  const commentCounts = new Map();
  for (const c of state.comments) {
    if (c.authorId) commentCounts.set(c.authorId, (commentCounts.get(c.authorId) || 0) + 1);
  }

  const filtered = state.users.filter((u) => {
    if (f.status !== 'all' && u.status !== f.status) return false;
    if (qLow) {
      const hay = `${u.displayName || ''} ${u.email || ''} ${u.bio || ''} ${u.id || ''}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    return true;
  });

  root.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">用户信息管理</h1>
        <p class="view-subtitle">查看全站注册用户、编辑社区昵称与简介、禁言/解禁或清理违规用户档案</p>
      </div>
    </div>

    <div class="filter-panel">
      <div class="filter-controls">
        <select id="userStatusFilter" class="filter-select" aria-label="用户状态筛选">
          <option value="all" ${f.status === 'all' ? 'selected' : ''}>全部状态 (${state.users.length})</option>
          <option value="active" ${f.status === 'active' ? 'selected' : ''}>正常用户</option>
          <option value="muted" ${f.status === 'muted' ? 'selected' : ''}>已禁言用户</option>
        </select>
        <input id="userSearchInput" type="search" class="filter-input" value="${escapeHtml(f.q)}" placeholder="搜索昵称、邮箱、个人简介或 UID…" />
      </div>
    </div>

    <section class="admin-card">
      <div class="data-list">
        ${
          filtered.length
            ? filtered
                .map((u) => {
                  const isSelf = state.user && u.id === state.user.uid;
                  const cCount = commentCounts.get(u.id) || 0;
                  const photo = sanitizeHttpsUrl(u.photoURL || '');
                  const avatar = photo
                    ? `<div class="row-avatar"><img src="${escapeHtml(photo)}" alt="" referrerpolicy="no-referrer" /></div>`
                    : `<div class="row-avatar">${escapeHtml(getInitial(u.displayName || u.email))}</div>`;

                  return `
                    <article class="data-row">
                      <div class="row-main">
                        ${avatar}
                        <div class="row-body">
                          <div class="row-title-line">
                            <h3 class="row-title">${escapeHtml(u.displayName || '未命名')}</h3>
                            ${
                              u.status === 'muted'
                                ? `<span class="pill pill--danger">已禁言</span>`
                                : `<span class="pill pill--ok">正常</span>`
                            }
                            ${u.email === ADMIN_EMAIL ? `<span class="pill pill--accent">管理员</span>` : ''}
                          </div>
                          ${u.bio ? `<p class="row-summary">${escapeHtml(u.bio)}</p>` : ''}
                          <div class="row-meta-line">
                            <span class="meta-mono">${escapeHtml(u.email || '未关联邮箱')}</span>
                            <span>·</span>
                            <span>注册于 ${escapeHtml(formatDateTime(u.createdAt))}</span>
                            <span>·</span>
                            <span>评论 ${cCount} 条</span>
                          </div>
                        </div>
                      </div>
                      <div class="row-actions">
                        <button type="button" class="admin-btn admin-btn--sm admin-btn--accent" data-edit-user="${escapeHtml(u.id)}">编辑资料</button>
                        <button type="button" class="admin-btn admin-btn--sm" data-view-user-comments="${escapeHtml(u.id)}" data-user-label="${escapeHtml(u.displayName || u.email || u.id)}">查看评论 (${cCount})</button>
                        ${
                          isSelf
                            ? ''
                            : `<button type="button" class="admin-btn admin-btn--sm ${u.status === 'muted' ? '' : 'admin-btn--danger'}" data-toggle-user-mute="${escapeHtml(u.id)}" data-next-status="${u.status === 'muted' ? 'active' : 'muted'}">
                                ${u.status === 'muted' ? '解除禁言' : '禁言'}
                              </button>
                              <button type="button" class="admin-btn admin-btn--sm admin-btn--danger" data-delete-user="${escapeHtml(u.id)}">删除档案</button>`
                        }
                      </div>
                    </article>
                  `;
                })
                .join('')
            : `<div class="empty-box">暂无符合条件的注册用户。</div>`
        }
      </div>
      <div class="list-footer">
        <span>共 ${filtered.length} 位用户 · 提示：「禁言」可立即禁止该账号评论与改资料；「删除档案」会移除社区资料记录</span>
      </div>
    </section>
  `;

  root.querySelector('#userStatusFilter')?.addEventListener('change', (e) => {
    state.userFilter.status = e.target.value;
    renderUsersView(root);
  });

  root.querySelector('#userSearchInput')?.addEventListener('input', (e) => {
    state.userFilter.q = e.target.value;
    renderUsersView(root);
    const inp = root.querySelector('#userSearchInput');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });

  root.querySelectorAll('[data-edit-user]').forEach((btn) => {
    btn.addEventListener('click', () => openUserEditModal(btn.dataset.editUser));
  });

  root.querySelectorAll('[data-view-user-comments]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.commentFilter.authorId = btn.dataset.viewUserComments;
      state.commentFilter.authorLabel = btn.dataset.userLabel || '';
      setActiveView('comments');
    });
  });

  root.querySelectorAll('[data-toggle-user-mute]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.toggleUserMute;
      const nextStatus = btn.dataset.nextStatus;
      if (!uid || !nextStatus || uid === state.user?.uid) return;
      try {
        await updateDoc(doc(db, 'users', uid), {
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });
        const target = state.users.find((u) => u.id === uid);
        if (target) target.status = nextStatus;
        setBanner(nextStatus === 'muted' ? '已将该用户禁言' : '已解除该用户禁言', 'ok');
        renderActiveView();
      } catch (err) {
        setBanner(formatUserFacingError(err, '更新用户状态失败'), 'error');
        handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
      }
    });
  });

  root.querySelectorAll('[data-delete-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.deleteUser;
      if (!uid || uid === state.user?.uid) return;
      const target = state.users.find((u) => u.id === uid);
      const label = target?.displayName || target?.email || uid;
      if (
        !confirm(
          `确认删除用户「${label}」的社区档案？\n\n注意：这会移除其在云端数据库中的资料与关联邮箱记录（若只需永久禁止其发言，建议使用「禁言」）。`
        )
      ) {
        return;
      }
      try {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'users', uid));
        batch.delete(doc(db, 'users_private', uid));
        await batch.commit();
        state.users = state.users.filter((u) => u.id !== uid);
        setBanner(`已删除用户「${label}」的社区档案`, 'ok');
        updateSidebarBadges();
        renderActiveView();
      } catch (err) {
        setBanner(formatUserFacingError(err, '删除用户档案失败'), 'error');
        handleFirestoreError(err, OperationType.DELETE, `users/${uid},users_private/${uid}`);
      }
    });
  });
}

function openUserEditModal(uid) {
  const target = state.users.find((u) => u.id === uid);
  if (!target) return;
  state.editingUser = target;
  const isSelf = state.user && target.id === state.user.uid;

  const alertEl = document.getElementById('userEditAlert');
  alertEl.classList.add('is-hidden');
  alertEl.textContent = '';

  document.getElementById('userEditEmail').textContent = target.email || '未关联邮箱';
  document.getElementById('userEditUid').textContent = target.id;
  document.getElementById('userEditName').value = target.displayName || '';
  document.getElementById('userEditBio').value = target.bio || '';

  const statusSel = document.getElementById('userEditStatus');
  statusSel.value = target.status === 'muted' ? 'muted' : 'active';
  statusSel.disabled = Boolean(isSelf);
  document.getElementById('userEditSelfHint').classList.toggle('is-hidden', !isSelf);

  const overlay = document.getElementById('userEditOverlay');
  const modal = document.getElementById('userEditModal');
  overlay.classList.add('is-open');
  overlay.setAttribute('aria-hidden', 'false');
  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
  modal.removeAttribute('inert');
}

function closeUserEditModal() {
  state.editingUser = null;
  const overlay = document.getElementById('userEditOverlay');
  const modal = document.getElementById('userEditModal');
  overlay?.classList.remove('is-open');
  overlay?.setAttribute('aria-hidden', 'true');
  modal?.classList.remove('is-open');
  modal?.setAttribute('aria-hidden', 'true');
  modal?.setAttribute('inert', '');
}

async function handleUserEditSubmit(e) {
  e.preventDefault();
  if (!state.editingUser || !db || !state.user) return;
  const alertEl = document.getElementById('userEditAlert');
  const displayName = document.getElementById('userEditName').value.trim();
  const bio = document.getElementById('userEditBio').value.trim();
  const status = document.getElementById('userEditStatus').value;
  const isSelf = state.editingUser.id === state.user.uid;

  if (!displayName || displayName.length > 50) {
    alertEl.textContent = '昵称长度需在 1 到 50 个字符之间。';
    alertEl.classList.remove('is-hidden');
    return;
  }
  if (bio.length > 160) {
    alertEl.textContent = '个人简介最多 160 个字符。';
    alertEl.classList.remove('is-hidden');
    return;
  }

  const saveBtn = document.getElementById('userEditSaveBtn');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
  }

  try {
    const payload = isSelf
      ? { displayName, bio, updatedAt: serverTimestamp() }
      : { displayName, bio, status, updatedAt: serverTimestamp() };
    await updateDoc(doc(db, 'users', state.editingUser.id), payload);
    state.editingUser.displayName = displayName;
    state.editingUser.bio = bio;
    if (!isSelf) state.editingUser.status = status;
    closeUserEditModal();
    setBanner('用户信息已更新', 'ok');
    renderActiveView();
  } catch (err) {
    alertEl.textContent = formatUserFacingError(err, '保存用户信息失败');
    alertEl.classList.remove('is-hidden');
    handleFirestoreError(err, OperationType.UPDATE, `users/${state.editingUser.id}`);
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存修改';
    }
  }
}

/* ==========================================
   VIEW 4: COMMENT MODERATION
   ========================================== */
function renderCommentsView(root) {
  const f = state.commentFilter;
  const qLow = f.q.trim().toLowerCase();

  const filtered = state.comments.filter((c) => {
    if (f.channel !== 'all' && c.itemType !== f.channel) return false;
    if (f.status !== 'all' && c.status !== f.status) return false;
    if (f.authorId && c.authorId !== f.authorId) return false;
    if (qLow) {
      const hay = `${c.authorName || ''} ${c.itemTitle || ''} ${c.content || ''}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    return true;
  });

  root.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">评论审核管理</h1>
        <p class="view-subtitle">审核新闻、实时X、音乐分享与乐评解析下的全部用户留言，支持隐藏恢复与永久删除</p>
      </div>
    </div>

    <div class="filter-panel">
      <div class="filter-controls">
        <select id="commentChannelFilter" class="filter-select" aria-label="频道筛选">
          <option value="all" ${f.channel === 'all' ? 'selected' : ''}>全部频道</option>
          <option value="news" ${f.channel === 'news' ? 'selected' : ''}>官方资讯</option>
          <option value="flash" ${f.channel === 'flash' ? 'selected' : ''}>实时X</option>
          <option value="release" ${f.channel === 'release' ? 'selected' : ''}>音乐分享</option>
          <option value="review" ${f.channel === 'review' ? 'selected' : ''}>乐评解析</option>
        </select>
        <select id="commentStatusFilter" class="filter-select" aria-label="状态筛选">
          <option value="all" ${f.status === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="visible" ${f.status === 'visible' ? 'selected' : ''}>显示中</option>
          <option value="hidden" ${f.status === 'hidden' ? 'selected' : ''}>已隐藏</option>
        </select>
        <input id="commentSearchInput" type="search" class="filter-input" value="${escapeHtml(f.q)}" placeholder="搜索评论内容、作者昵称或文章标题…" />
        ${
          f.authorId
            ? `<span class="active-filter-chip">
                 <span>筛选用户：${escapeHtml(f.authorLabel || f.authorId)}</span>
                 <button type="button" id="clearAuthorFilterBtn" aria-label="清除用户筛选">×</button>
               </span>`
            : ''
        }
      </div>
    </div>

    <section class="admin-card">
      <div class="data-list">
        ${
          filtered.length
            ? filtered
                .map(
                  (c) => `
                <article class="data-row ${c.status === 'hidden' ? 'data-row--hidden' : ''}">
                  <div class="row-main">
                    <div class="row-body">
                      <div class="row-title-line">
                        <span class="pill pill--neutral">${escapeHtml(COMMENT_CHANNEL_LABELS[c.itemType] || '内容')}</span>
                        <span class="row-title">${escapeHtml(c.authorName || '乐迷')}</span>
                        ${
                          c.status === 'hidden'
                            ? `<span class="pill pill--danger">已隐藏</span>`
                            : `<span class="pill pill--ok">显示中</span>`
                        }
                        <span class="meta-mono">${escapeHtml(formatDateTime(c.createdAt))}</span>
                      </div>
                      <p class="row-summary" style="-webkit-line-clamp:unset">${escapeHtml(c.content || '')}</p>
                      <div class="row-meta-line">
                        <span>所属内容：${escapeHtml(c.itemTitle || '—')}</span>
                      </div>
                    </div>
                  </div>
                  <div class="row-actions">
                    <button type="button" class="admin-btn admin-btn--sm" data-toggle-comment="${escapeHtml(c.id)}" data-next-status="${c.status === 'hidden' ? 'visible' : 'hidden'}">
                      ${c.status === 'hidden' ? '恢复显示' : '隐藏'}
                    </button>
                    <button type="button" class="admin-btn admin-btn--sm admin-btn--danger" data-del-comment="${escapeHtml(c.id)}">删除</button>
                  </div>
                </article>
              `
                )
                .join('')
            : `<div class="empty-box">暂无符合条件的评论。</div>`
        }
      </div>
      <div class="list-footer">
        <span>共 ${filtered.length} 条评论</span>
      </div>
    </section>
  `;

  root.querySelector('#commentChannelFilter')?.addEventListener('change', (e) => {
    state.commentFilter.channel = e.target.value;
    renderCommentsView(root);
  });
  root.querySelector('#commentStatusFilter')?.addEventListener('change', (e) => {
    state.commentFilter.status = e.target.value;
    renderCommentsView(root);
  });
  root.querySelector('#commentSearchInput')?.addEventListener('input', (e) => {
    state.commentFilter.q = e.target.value;
    renderCommentsView(root);
    const inp = root.querySelector('#commentSearchInput');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });
  root.querySelector('#clearAuthorFilterBtn')?.addEventListener('click', () => {
    state.commentFilter.authorId = '';
    state.commentFilter.authorLabel = '';
    renderCommentsView(root);
  });
  root.querySelectorAll('[data-toggle-comment]').forEach((btn) => {
    btn.addEventListener('click', () => toggleCommentStatus(btn.dataset.toggleComment, btn.dataset.nextStatus));
  });
  root.querySelectorAll('[data-del-comment]').forEach((btn) => {
    btn.addEventListener('click', () => deleteComment(btn.dataset.delComment));
  });
}

async function toggleCommentStatus(id, nextStatus) {
  if (!id || !nextStatus || !db) return;
  try {
    await updateDoc(doc(db, 'comments', id), {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
    const row = state.comments.find((c) => c.id === id);
    if (row) row.status = nextStatus;
    setBanner(nextStatus === 'hidden' ? '评论已隐藏' : '评论已恢复显示', 'ok');
    renderActiveView();
  } catch (err) {
    setBanner(formatUserFacingError(err, '更新评论状态失败'), 'error');
    handleFirestoreError(err, OperationType.UPDATE, `comments/${id}`);
  }
}

async function deleteComment(id) {
  if (!id || !db || !confirm('确认永久删除该条评论？')) return;
  try {
    await deleteDoc(doc(db, 'comments', id));
    state.comments = state.comments.filter((c) => c.id !== id);
    setBanner('评论已永久删除', 'ok');
    updateSidebarBadges();
    renderActiveView();
  } catch (err) {
    setBanner(formatUserFacingError(err, '删除评论失败'), 'error');
    handleFirestoreError(err, OperationType.DELETE, `comments/${id}`);
  }
}

/* ==========================================
   MOBILE SIDEBAR & GLOBAL EVENTS
   ========================================== */
function openMobileSidebar() {
  document.getElementById('adminSidebar')?.classList.add('is-open');
  document.getElementById('sidebarOverlay')?.classList.add('is-open');
  document.getElementById('sidebarToggleBtn')?.setAttribute('aria-expanded', 'true');
}

function closeMobileSidebar() {
  document.getElementById('adminSidebar')?.classList.remove('is-open');
  document.getElementById('sidebarOverlay')?.classList.remove('is-open');
  document.getElementById('sidebarToggleBtn')?.setAttribute('aria-expanded', 'false');
}

function bindStaticEvents() {
  document.getElementById('adminThemeToggle')?.addEventListener('click', toggleTheme);
  document.getElementById('adminSyncBtn')?.addEventListener('click', () => loadAllAdminData({ silent: false }));
  document.getElementById('sidebarToggleBtn')?.addEventListener('click', () => {
    const isOpen = document.getElementById('adminSidebar')?.classList.contains('is-open');
    if (isOpen) closeMobileSidebar();
    else openMobileSidebar();
  });
  document.getElementById('sidebarOverlay')?.addEventListener('click', closeMobileSidebar);

  document.querySelectorAll('.sidebar-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => setActiveView(btn.dataset.nav));
  });
  document.getElementById('sidebarNewPostBtn')?.addEventListener('click', () => {
    closeMobileSidebar();
    openCmsEditorForCustom('news');
  });

  document.getElementById('topbarSignOutBtn')?.addEventListener('click', async () => {
    if (!auth) return;
    await signOut(auth);
  });

  document.getElementById('closeCmsEditorBtn')?.addEventListener('click', closeCmsEditor);
  document.getElementById('cmsCancelBtn')?.addEventListener('click', closeCmsEditor);
  document.getElementById('cmsEditorOverlay')?.addEventListener('click', closeCmsEditor);
  document.getElementById('cmsEditorForm')?.addEventListener('submit', handleCmsEditorSubmit);
  document.getElementById('cmsChannel')?.addEventListener('change', (e) => {
    const ch = e.target.value;
    if (state.editor) state.editor.channel = ch;
    const isConcert = ch === 'concerts';
    setConcertFieldsVisible(isConcert);
    if (state.editor?.kind === 'custom' && !state.editor.existingDoc) {
      const tagEl = document.getElementById('cmsEditorModeTag');
      const titleEl = document.getElementById('cmsEditorTitle');
      if (tagEl) tagEl.textContent = isConcert ? '演出补录' : '原创发布';
      if (titleEl) titleEl.textContent = isConcert ? '补录 / 发布演出信息' : '发布原创内容';
    }
  });
  document.getElementById('cmsImage')?.addEventListener('input', (e) => updateImagePreview(e.target.value));
  document.getElementById('cmsClearCoverBtn')?.addEventListener('click', () => {
    const imgEl = document.getElementById('cmsImage');
    if (imgEl) {
      imgEl.value = '';
      updateImagePreview('');
    }
  });
  const visualEl = document.getElementById('cmsVisualEditor');
  visualEl?.addEventListener('input', () => {
    syncVisualToTextarea();
  });
  visualEl?.addEventListener('paste', (e) => {
    e.preventDefault();
    const plain = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    if (!plain) return;
    const inserted = document.execCommand && document.execCommand('insertText', false, plain);
    if (!inserted) {
      const txtNode = document.createTextNode(plain);
      insertNodeInVisualSelection(txtNode);
    }
    syncVisualToTextarea();
  });
  ['mouseup', 'keyup', 'focus'].forEach((evtName) => {
    visualEl?.addEventListener(evtName, saveVisualSelection);
  });
  document.addEventListener('selectionchange', () => {
    if (!state.editor || state.editor.mode !== 'visual') return;
    saveVisualSelection();
  });

  const bodyTa = document.getElementById('cmsBodyText');
  bodyTa?.addEventListener('input', () => {
    saveSourceSelection();
    updateBodyCounter();
    renderBodyImagesManager();
  });
  ['select', 'mouseup', 'keyup'].forEach((evtName) => {
    bodyTa?.addEventListener(evtName, saveSourceSelection);
  });

  document.getElementById('cmsFontFamily')?.addEventListener('change', (e) => {
    handleFontFamilyChange(e.target.value);
  });
  document.getElementById('cmsFontSize')?.addEventListener('change', (e) => {
    handleFontSizeChange(e.target.value);
  });
  ['cmsLineHeight', 'cmsTextAlign'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => {
      if (!state.editor) return;
      state.editor.docStyle = sanitizeCmsStyle({
        ...getCurrentEditorStyle(),
        lineHeight: document.getElementById('cmsLineHeight')?.value || 0,
        textAlign: document.getElementById('cmsTextAlign')?.value || 'left',
      });
      applyDocStyleToVisualCanvas();
      updateBodyCounter();
      updateToolbarScopeUI();
    });
  });
  document.getElementById('cmsStyleResetBtn')?.addEventListener('click', () => {
    if (!state.editor) return;
    state.editor.docStyle = sanitizeCmsStyle(null);
    setEditorStyleControls(null);
    applyDocStyleToVisualCanvas();
    updateBodyCounter();
    updateToolbarScopeUI();
  });
  document.getElementById('cmsModeVisualBtn')?.addEventListener('click', () => setEditorMode('visual'));
  document.getElementById('cmsModeSourceBtn')?.addEventListener('click', () => setEditorMode('source'));
  document.querySelectorAll('[data-fmt]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => {
      if (state.editor?.mode === 'visual') e.preventDefault();
    });
    btn.addEventListener('click', () => applyVisualFormat(btn.dataset.fmt));
  });
  document.getElementById('cmsToggleImgPanelBtn')?.addEventListener('mousedown', (e) => {
    if (state.editor?.mode === 'visual') e.preventDefault();
  });
  document.getElementById('cmsToggleImgPanelBtn')?.addEventListener('click', () => {
    const panel = document.getElementById('cmsImgInsertPanel');
    const isHidden = panel ? panel.classList.contains('is-hidden') : true;
    setImgInsertPanelOpen(isHidden);
    if (isHidden) {
      setImgInsertHint('支持 https:// 外链或本地图片自动压缩（WebP）嵌入', false);
      document.getElementById('cmsInlineImgUrl')?.focus();
    }
  });
  document.getElementById('cmsInsertImgConfirmBtn')?.addEventListener('click', () => {
    const url = document.getElementById('cmsInlineImgUrl')?.value || '';
    const alt = document.getElementById('cmsInlineImgAlt')?.value || '';
    const size = document.getElementById('cmsInlineImgSize')?.value || 'full';
    insertBodyImage(url, alt, size);
  });
  document.getElementById('cmsLocalImgBtn')?.addEventListener('click', () => {
    document.getElementById('cmsLocalImgInput')?.click();
  });
  document.getElementById('cmsLocalImgInput')?.addEventListener('change', async (e) => {
    const input = e.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!String(file.type || '').startsWith('image/')) {
      setImgInsertHint('请选择有效的图片文件（JPG / PNG / WebP / GIF）。', true);
      return;
    }
    if (state.editor?.mode === 'visual') syncVisualToTextarea();
    const ta = document.getElementById('cmsBodyText');
    const currentLen = composeCmsBodyText(getCurrentEditorStyle(), ta?.value || '').length;
    const remaining = 30000 - currentLen - 200;
    const maxChars = Math.min(14000, remaining);
    if (maxChars < 1200) {
      setImgInsertHint('正文剩余字符空间不足（上限 30000），请改用 https:// 外链图片。', true);
      return;
    }
    const localBtn = document.getElementById('cmsLocalImgBtn');
    if (localBtn) localBtn.disabled = true;
    setImgInsertHint('正在压缩图片…', false);
    try {
      const dataUrl = await compressLocalImageToDataUrl(file, maxChars);
      if (!dataUrl) {
        setImgInsertHint('图片压缩后仍超出剩余字符上限，请裁剪或改用 https:// 外链图片。', true);
        return;
      }
      const alt = document.getElementById('cmsInlineImgAlt')?.value || file.name.replace(/\.[^.]+$/, '');
      const size = document.getElementById('cmsInlineImgSize')?.value || 'full';
      insertBodyImage(dataUrl, alt, size);
      setBanner(`已压缩并插入本地图片（约 ${Math.round(dataUrl.length / 1024)} KB）`, 'ok');
    } catch (err) {
      setImgInsertHint(err instanceof Error ? err.message : '图片压缩失败，请改用 https:// 外链图片。', true);
    } finally {
      if (localBtn) localBtn.disabled = false;
    }
  });
  document.getElementById('cmsDeleteBtn')?.addEventListener('click', () => {
    if (!state.editor) return;
    const { kind, existingDoc, scrapedItem, channel, docId } = state.editor;
    deleteContentRow({
      rowKey: docId,
      kind,
      channel: channel || (existingDoc ? logicalChannelOf(existingDoc) : '') || document.getElementById('cmsChannel')?.value || 'news',
      cmsDoc: existingDoc || null,
      scrapedItem: scrapedItem || null,
      sourceUrl: existingDoc?.sourceUrl || scrapedItem?.url || document.getElementById('cmsSourceUrl')?.value || '',
      title: document.getElementById('cmsTitle')?.value || existingDoc?.title || scrapedItem?.title || '',
      summary: document.getElementById('cmsSummary')?.value || existingDoc?.summary || scrapedItem?.summary || '',
      source: document.getElementById('cmsSource')?.value || existingDoc?.source || scrapedItem?.source || '',
      image: document.getElementById('cmsImage')?.value || existingDoc?.image || scrapedItem?.image || '',
      publishedAt: existingDoc?.publishedAt || scrapedItem?.published_at || new Date().toISOString(),
    });
  });
  document.getElementById('cmsDeleteOrRevertBtn')?.addEventListener('click', () => {
    if (!state.editor?.existingDoc) return;
    deleteCmsDoc(
      state.editor.existingDoc.id,
      '确认还原为原始抓取内容？你的后台修订将被移除。',
      '已还原为原始抓取内容并同步至前台'
    );
  });

  document.getElementById('closeUserEditBtn')?.addEventListener('click', closeUserEditModal);
  document.getElementById('userEditCancelBtn')?.addEventListener('click', closeUserEditModal);
  document.getElementById('userEditOverlay')?.addEventListener('click', closeUserEditModal);
  document.getElementById('userEditForm')?.addEventListener('submit', handleUserEditSubmit);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.getElementById('userEditModal')?.classList.contains('is-open')) {
        closeUserEditModal();
      } else if (document.getElementById('cmsEditorDrawer')?.classList.contains('is-open')) {
        closeCmsEditor();
      }
    }
  });
}

/* ==========================================
   BOOT
   ========================================== */
async function boot() {
  initTheme();
  bindStaticEvents();
  if (!normalizeLocalhost()) return;

  try {
    const resp = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} loading firebase-applet-config.json`);
    const firebaseConfig = await resp.json();
    const app = initializeApp(firebaseConfig);
    db = firebaseConfig.firestoreDatabaseId
      ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
      : getFirestore(app);
    auth = getAuth(app);

    onAuthStateChanged(auth, async (user) => {
      state.user = user || null;
      state.isAdmin = isAdminUser(user);

      if (!user) {
        document.getElementById('topbarAdminUser')?.classList.add('is-hidden');
        renderGate({
          title: '管理员身份验证',
          desc: 'DopeMusicCN 管理后台仅向授权管理员开放。请使用管理员账号登录后继续操作。',
          actionsHtml: `
            <a href="./auth.html?next=./admin.html" class="admin-primary-btn">前往管理员登录</a>
            <a href="./index.html" class="admin-btn">返回网站首页</a>
          `,
        });
        return;
      }

      if (!state.isAdmin) {
        document.getElementById('topbarAdminUser')?.classList.remove('is-hidden');
        const emailEl = document.getElementById('topbarAdminEmail');
        if (emailEl) emailEl.textContent = user.email || '';
        renderGate({
          title: '无权访问管理后台',
          desc: `当前登录账号（${user.email || '未知账号'}）没有管理员权限，或邮箱尚未完成验证。`,
          actionsHtml: `
            <button type="button" id="gateSwitchAccountBtn" class="admin-primary-btn">切换管理员账号</button>
            <a href="./index.html" class="admin-btn">返回网站首页</a>
          `,
        });
        document.getElementById('gateSwitchAccountBtn')?.addEventListener('click', async () => {
          await signOut(auth);
          window.location.href = './auth.html?next=./admin.html';
        });
        return;
      }

      showWorkspace();
      state.loading = true;
      renderActiveView();
      await loadAllAdminData({ silent: true });
    });
  } catch (err) {
    console.error('Admin init failed:', err);
    renderGate({
      title: '初始化失败',
      desc: '无法加载云端认证配置，请刷新页面重试。',
      actionsHtml: `<button type="button" class="admin-primary-btn" onclick="window.location.reload()">刷新重试</button>`,
    });
  }
}

boot();

const PAGE_SIZE = 20;
const PAGE_MODE = document.body.dataset.page || 'home'; // 'home' | 'flash'

const TAB_META = {
  home: { title: '媒体资讯', sub: '' },
  'releases-new': { title: '新发行音乐', sub: '' },
  'releases-classic': { title: '经典回顾', sub: '' },
  releases: { title: '新发行音乐', sub: '' },
  reviews: { title: '乐评解析', sub: '' },
};

const state = {
  tab: 'home', // 'home' | 'releases-new' | 'releases-classic' | 'reviews' (only used on index.html)
  source: '全部',
  tag: '全部',
  releaseGroup: 'all', // 'all' | 'new' | 'classic'
  sort: 'latest',
  search: '',
  onlyBookmarked: false,
  onlyWithMedia: false,
  visibleCount: PAGE_SIZE,
  rawData: { news: [], flash: [], releases: [], reviews: [] },
  cmsItems: [],
  data: { news: [], flash: [], releases: [], reviews: [] },
  xConfig: null,
  bookmarks: JSON.parse(localStorage.getItem('raphunt_bookmarks') || '[]'),
  langMode: localStorage.getItem('raphunt_lang') || 'zh', // 'zh' | 'bi' | 'en'
  largeFont: localStorage.getItem('raphunt_font_lg') === '1',
  drawerList: [],
  drawerIndex: -1,
  releasesPage: 1,
  releasesHasMore: false,
  releasesTotal: 0,
  releasesNewTotal: 0,
  releasesClassicTotal: 0,
  releasesLoadingMore: false,
  releasesQuery: '',
  releasesLoadedGroup: 'all',
  releasesVisiblePages: 1,
};

const fullReleaseCache = new Map();
const RELEASES_PAGE_SIZE = 24;

function isReleasesTab(tab = state.tab) {
  return tab === 'releases-new' || tab === 'releases-classic' || tab === 'releases';
}

function getReleasesGroupForTab(tab = state.tab) {
  if (tab === 'releases-classic') return 'classic';
  if (tab === 'releases-new' || tab === 'releases') return 'new';
  return 'all';
}

function getHiddenReleasesCount() {
  if (!Array.isArray(state.cmsItems) || !state.cmsItems.length) return 0;
  let count = 0;
  for (const docItem of state.cmsItems) {
    if (docItem && docItem.channel === 'releases' && docItem.hidden === true) {
      count += 1;
    }
  }
  return count;
}

let releasesTopUpInFlight = false;
async function ensureReleasesPageFilled() {
  if (
    releasesTopUpInFlight ||
    !USE_SAME_ORIGIN_IMG_PROXY ||
    PAGE_MODE !== 'home' ||
    !isReleasesTab() ||
    !state.releasesHasMore ||
    state.onlyBookmarked ||
    state.releasesLoadingMore
  ) {
    return;
  }
  const targetCount = Math.max(1, state.releasesVisiblePages) * RELEASES_PAGE_SIZE;
  const currentVisible = filterList(state.data.releases || []).length;
  if (currentVisible >= targetCount) return;

  releasesTopUpInFlight = true;
  try {
    await loadReleasesPage({
      page: state.releasesPage + 1,
      size: RELEASES_PAGE_SIZE,
      group: getReleasesGroupForTab(),
      q: state.releasesQuery || state.search,
      append: true,
    });
    applyCmsOverlay();
    render();
  } finally {
    releasesTopUpInFlight = false;
  }
}

const escapeHtml = (s = '') =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function isXItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.source_type === 'x' || item.category === 'flash') return true;
  const src = String(item.source || '').trim();
  const url = String(item.url || '').trim();
  const tags = Array.isArray(item.tags) ? item.tags : [];
  return (
    src.startsWith('@') ||
    /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(url) ||
    tags.includes('X快讯') || tags.includes('实时X推')
  );
}

function isReleaseItem(item) {
  return Boolean(item && typeof item === 'object' && item.category === 'releases');
}

function formatReleaseDisplayTitle(item) {
  const raw = String(item?.title || '').trim();
  const artistField = String(item?.artist || '').trim();
  if (!raw) return '';
  if (raw.includes('《') && raw.includes('》')) return raw;

  for (const sep of [' - ', ' – ', ' — ']) {
    const idx = raw.indexOf(sep);
    if (idx > 0) {
      const left = raw.slice(0, idx).trim();
      const right = raw.slice(idx + sep.length).trim();
      if (left && right) {
        return `${left} -《${right}》`;
      }
    }
  }
  if (artistField && raw.toLowerCase() !== artistField.toLowerCase()) {
    return `${artistField} -《${raw}》`;
  }
  return `《${raw}》`;
}

function isExcludedRelease(item) {
  if (!item || typeof item !== 'object') return true;
  const blob = `${item.title || ''} ${item.artist || ''} ${item.url || ''}`;
  return /hiphopa\s*net\s*presents/i.test(blob);
}

function cleanTrackTitle(text) {
  return String(text || '')
    .replace(/\.(?:mp3|flac|m4a|wav|aac|ogg)\b/gi, '')
    .replace(/\s*[\[\(]\s*(?:explicit|clean|dirty|explicit\s+version|clean\s+version|mp3|flac|m4a|wav|320\s*kbps|hq)\s*[\]\)]/gi, '')
    .replace(/\s*(?:[-–—|/]\s*)?\b(?:explicit|mp3|flac)\b\s*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getReleaseYearInfo(item) {
  const currentYear = new Date().getFullYear();
  const rawYear = String(item?.release_details?.year || '').trim();
  const matches = rawYear.match(/\b(?:19|20)\d{2}\b/g) || [];
  let years = matches.map((y) => Number(y)).filter((y) => Number.isFinite(y));

  if (!years.length && item?.published_at) {
    const d = new Date(item.published_at);
    if (!Number.isNaN(d.getTime())) {
      years = [d.getFullYear()];
    }
  }
  if (!years.length) {
    years = [currentYear];
  }

  const origYear = Math.min(...years);
  const distinct = [];
  for (const y of years) {
    if (!distinct.includes(y)) distinct.push(y);
  }
  const yearText = distinct.length >= 2 ? `${distinct[0]} / ${distinct[1]}` : `${distinct[0]}年`;

  return {
    origYear,
    isClassic: origYear < currentYear - 1,
    yearText,
  };
}

function formatReleaseSubline(item) {
  const info = getReleaseYearInfo(item);
  let label = '经典回顾';
  if (!info.isClassic) {
    const rtype = String(item?.release_type || 'Album').trim().toLowerCase();
    const typeMap = {
      album: '新发行专辑',
      deluxe: '新发行专辑',
      ep: '新发行 EP',
      mixtape: '新发行 Mixtape',
      single: '新发行单曲',
      compilation: '新发行合辑',
    };
    label = typeMap[rtype] || '新发行专辑';
  }
  return info.yearText ? `${label} · ${info.yearText}` : label;
}

function normalizeReleaseArtist(artist) {
  return String(artist || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:feat\.?|ft\.?|featuring|with|and|presents)\b/g, ' ')
    .replace(/\s+x\s+/g, ' ')
    .replace(/[&,/+]/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff\s]+/g, '')
    .split(/\s+/)
    .filter((t) => t && t !== 'the')
    .join('');
}

function normalizeReleaseAlbum(album) {
  return String(album || '')
    .toLowerCase()
    .replace(/[\(\[]\s*[^)\]]*?(?:deluxe|expanded|anniversary|remaster(?:ed)?|edition|version|bonus|ep|lp|mixtape|single|album|320\s*kbps|itunes|flac|(?:19|20)\d{2})[^)\]]*[\)\]]/gi, ' ')
    .replace(/\b(?:deluxe|expanded|anniversary|remastered|edition|album|mixtape|ep|single)\b/gi, ' ')
    .replace(/\bvol\.?\s*/gi, 'vol')
    .replace(/\b(?:pt\.?|part)\s*/gi, 'part')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

function splitReleaseTitleParts(item) {
  const title = String(item?.title || '').trim();
  const artist = String(item?.artist || '').trim();
  for (const sep of [' - ', ' – ', ' — ']) {
    const idx = title.indexOf(sep);
    if (idx > 0) {
      return [title.slice(0, idx).trim() || artist, title.slice(idx + sep.length).trim()];
    }
  }
  return [artist, title];
}

function isDuplicateRelease(a, b) {
  const normFull = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
  const fa = normFull(a.title);
  const fb = normFull(b.title);
  if (fa && fa === fb) return true;

  const [artA, albA] = splitReleaseTitleParts(a);
  const [artB, albB] = splitReleaseTitleParts(b);
  const na = normalizeReleaseArtist(artA);
  const nb = normalizeReleaseArtist(artB);
  const ba = normalizeReleaseAlbum(albA);
  const bb = normalizeReleaseAlbum(albB);
  if (!na || !nb || !ba || !bb || Math.min(ba.length, bb.length) < 3) return false;

  const artistMatch = na === nb || na.includes(nb) || nb.includes(na);
  if (!artistMatch) return false;
  return ba === bb || (Math.min(ba.length, bb.length) >= 6 && (ba.includes(bb) || bb.includes(ba)));
}

function dedupeReleasesClient(list) {
  const score = (it) => (it.image && it.image_type === 'cover' ? 3 : it.image ? 1 : 0);
  const kept = [];
  const seenUrls = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || !item.url || seenUrls.has(item.url) || isExcludedRelease(item)) continue;
    seenUrls.add(item.url);
    const dupIdx = kept.findIndex((existing) => isDuplicateRelease(existing, item));
    if (dupIdx === -1) {
      kept.push(item);
    } else if (score(item) > score(kept[dupIdx])) {
      kept[dupIdx] = item;
    }
  }
  return kept.sort((a, b) => toTimestamp(b.published_at) - toTimestamp(a.published_at));
}

function formatRelative(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffM = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffM >= 0 && diffM < 1) return '刚刚';
  if (diffM >= 1 && diffM < 60) return `${diffM}分钟前`;
  const diffH = Math.floor(diffM / 60);
  if (diffH >= 1 && diffH < 24) return `${diffH}小时前`;
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatClockTime(iso) {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatShortTimestamp(iso) {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  const todayKey = getDayKey(new Date().toISOString());
  const itemKey = getDayKey(iso);
  const hm = formatClockTime(iso);
  if (itemKey === todayKey) return hm;
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
}

function getDayKey(iso) {
  if (!iso) return '未知日期';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未知日期';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDayLabel(dayKey) {
  if (dayKey === '未知日期') return dayKey;
  const now = new Date();
  const todayKey = getDayKey(now.toISOString());
  const yestKey = getDayKey(new Date(now.getTime() - 86400000).toISOString());
  if (dayKey === todayKey) return `${dayKey} · 今天`;
  if (dayKey === yestKey) return `${dayKey} · 昨天`;
  return dayKey;
}

function estimateReadMinutes(item) {
  const blocks = Array.isArray(item.content_blocks) ? item.content_blocks : [];
  const textBlocks = blocks.filter((b) => b.type === 'text' || b.type === 'heading');
  if (!textBlocks.length) return 0;
  const joined = textBlocks.map((b) => b.content || '').join(' ');
  const cjkChars = (joined.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinWords = (joined.replace(/[\u4e00-\u9fff]/g, ' ').match(/\S+/g) || []).length;
  const mins = Math.ceil(cjkChars / 380 + latinWords / 210);
  return Math.max(1, mins);
}

function isDistilledNews(item) {
  return Boolean(item && item.editorial_mode === 'distilled_v1');
}

function hasTranslation(item) {
  if (!item) return false;
  if (isDistilledNews(item)) return true;
  if (item.title_en || item.summary_en) return true;
  if (Array.isArray(item.raw_en_blocks) && item.raw_en_blocks.length > 0) return true;
  return (item.content_blocks || []).some((b) => b && b.content_en);
}

function resolveCommentItemType(item) {
  if (!item) return 'news';
  if (isXItem(item)) return 'flash';
  if (isReleaseItem(item)) return 'release';
  if (item.category === 'review' || item.category === 'reviews') return 'review';
  return 'news';
}

function computeCommentItemId(item) {
  const itemType = resolveCommentItemType(item);
  const rawKey = String(item?.url || item?.id || item?.title || '').trim().toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < rawKey.length; i++) {
    const ch = rawKey.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex = `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
  return `${itemType}_${hex}`;
}

function mountCurrentDrawerComments(item, displayTitle) {
  const mountEl = document.getElementById('drawerCommentsMount');
  if (!mountEl || !item) return;
  const payload = {
    container: mountEl,
    itemId: computeCommentItemId(item),
    itemType: resolveCommentItemType(item),
    itemTitle: String(displayTitle || item.title || 'DopeMusicCN').slice(0, 220),
  };
  if (window.DopeAuth && typeof window.DopeAuth.mountDrawerComments === 'function') {
    window.DopeAuth.mountDrawerComments(payload);
  } else {
    mountEl.innerHTML = `<div class="drawer-comments-head"><h3 class="drawer-comments-title">乐迷评论</h3></div><p class="comment-status-note">正在连接评论区…</p>`;
  }
}

function getInitials(title = '') {
  const cleaned = title.replace(/[^A-Za-z0-9\u4e00-\u9fff\s]/g, '').trim();
  if (!cleaned) return 'DM';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

function isReliableHeroImage(url = '') {
  if (!url) return false;
  // AllHipHop 等站点常带 Cross-Origin-Resource-Policy: same-origin 限制，头版大图优先选稳定可加载的媒体配图
  return !/allhiphop\.com/i.test(url);
}

const JUNK_ARTICLE_IMAGE_URL_RE = /(?:townsquare\.media\/wp-content\/uploads\/|(?:www\.)?xxlmag\.png|\/xxl(?:-trimmed-spacing|bgmobile\d*|-fb-image\d*)?\.(?:png|jpe?g|webp))/i;
const JUNK_ARTICLE_IMAGE_ALT_RE = /\b(?:xxl\s*logo|site\s*logo|brand\s*logo|magazine\s*logo)\b|^\s*logo\s*$/i;

function isJunkArticleImage(url = '', alt = '') {
  return JUNK_ARTICLE_IMAGE_URL_RE.test(String(url || '')) || JUNK_ARTICLE_IMAGE_ALT_RE.test(String(alt || ''));
}

const USE_SAME_ORIGIN_IMG_PROXY =
  typeof window !== 'undefined' &&
  /^https?:$/i.test(window.location.protocol) &&
  !window.location.hostname.endsWith('github.io');

const PROXY_IMG_DOMAINS = [
  'twimg.com', 'dzcdn.net', 'mzstatic.com', 'scdn.co', 'discogs.com', 'archive.org',
  'hiphopa.net', 'respecta.is', 'fastly.net', 'wikimedia.org', 'wikipedia.org',
  'ytimg.com', 'ggpht.com', 'googleusercontent.com', 'allhiphop.com', 'hiphopmagz.com',
  'townsquare.media', 'pitchfork.com', 'rollingstone.com', 'blackamericaweb.com',
  'hiphopdx.com', 'hotnewhiphop.com', 'xxlmag.com', 'complex.com', 'thefader.com',
  'stereogum.com', 'consequence.net', 'billboard.com', 'rapradar.com', 'uproxx.com',
  'vibe.com', 'thesource.com', 's3.amazonaws.com', 'cloudfront.net', 'wp.com',
  'gravatar.com', 'substackcdn.com', 'imgur.com', 'revolt.tv', 'aem.live', 'hnhh.co',
  'rapreviews.com', 'undergroundhiphopblog.com', 'assetcdn.net',
];

// 代理失败（上游屏蔽服务器 IP 等）时，先回退到原图直连，再交给各自的 onerror 占位逻辑
window.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || img.dataset.proxyRetried) return;
  const m = (img.getAttribute('src') || '').match(/^\/api\/img\?url=([^&]+)/);
  if (!m) return;
  img.dataset.proxyRetried = '1';
  e.stopImmediatePropagation();
  try { img.src = decodeURIComponent(m[1]); } catch { /* ignore */ }
}, true);

function proxifyImageUrl(rawUrl, width = 0) {
  const u = String(rawUrl || '').trim();
  if (!u || !USE_SAME_ORIGIN_IMG_PROXY || !/^https?:\/\//i.test(u)) return u;
  try {
    const parsed = new URL(u);
    if (parsed.origin === window.location.origin) return u;
    const h = parsed.hostname.toLowerCase();
    if (PROXY_IMG_DOMAINS.some((dom) => h === dom || h.endsWith(`.${dom}`))) {
      const wParam = width > 0 ? `&w=${Math.round(width)}` : '';
      return `/api/img?url=${encodeURIComponent(u)}${wParam}`;
    }
  } catch {
    return u;
  }
  return u;
}

function collectItemImages(item) {
  const imgs = [];
  const seen = new Set();
  const add = (u) => {
    if (u && typeof u === 'string' && !seen.has(u) && !isJunkArticleImage(u)) {
      seen.add(u);
      imgs.push(u);
    }
  };
  if (item.image) add(item.image);
  for (const b of item.content_blocks || []) {
    if (b && b.type === 'image' && b.url && !isJunkArticleImage(b.url, b.alt)) add(b.url);
  }
  return imgs;
}

async function loadJsonSafe(path, fallback = [], { force = false } = {}) {
  try {
    const url = force ? `${path}?t=${Date.now()}` : path;
    const opts = { cache: force ? 'no-store' : 'no-cache' };
    const res = await fetch(url, opts);
    if (!res.ok) return fallback;
    return await res.json();
  } catch {
    return fallback;
  }
}

async function loadReleasesPage({ page = 1, size = RELEASES_PAGE_SIZE, group = 'all', q = '', append = false, force = false } = {}) {
  const normalizedGroup = group === 'new' || group === 'classic' ? group : 'all';
  if (!USE_SAME_ORIGIN_IMG_PROXY) {
    const all = await loadJsonSafe('./data/releases.json', [], { force });
    const list = dedupeReleasesClient(Array.isArray(all) ? all : []);
    state.rawData.releases = list;
    state.releasesPage = 1;
    state.releasesHasMore = false;
    state.releasesTotal = list.length;
    state.releasesQuery = '';
    state.releasesLoadedGroup = 'all';
    return list;
  }

  const params = new URLSearchParams({
    page: String(Math.max(1, page)),
    size: String(size),
    group: normalizedGroup,
  });
  const trimmedQ = String(q || '').trim();
  if (trimmedQ) params.set('q', trimmedQ);
  if (force) params.set('t', String(Date.now()));

  const data = await loadJsonSafe(`/api/releases?${params.toString()}`, null, { force });
  if (!data || !Array.isArray(data.items)) {
    // Fallback to static JSON if server API unavailable
    const all = await loadJsonSafe('./data/releases.json', [], { force });
    const list = dedupeReleasesClient(Array.isArray(all) ? all : []);
    state.rawData.releases = list;
    state.releasesPage = 1;
    state.releasesHasMore = false;
    state.releasesTotal = list.length;
    state.releasesLoadedGroup = 'all';
    return list;
  }

  const merged = append ? [...(state.rawData.releases || []), ...data.items] : data.items;
  state.rawData.releases = dedupeReleasesClient(merged);
  state.releasesPage = Number(data.page || page);
  state.releasesHasMore = Boolean(data.hasMore);
  state.releasesTotal = Number(data.total ?? state.rawData.releases.length);
  state.releasesNewTotal = Number(data.newTotal ?? 0);
  state.releasesClassicTotal = Number(data.classicTotal ?? 0);
  state.releasesQuery = trimmedQ;
  state.releasesLoadedGroup = normalizedGroup;
  return state.rawData.releases;
}

async function hydrateReleaseDetailIfNeeded(item) {
  if (!item || !item._lite || !USE_SAME_ORIGIN_IMG_PROXY) return;
  const key = String(item.url || item.id || '').trim();
  if (!key) return;

  let full = fullReleaseCache.get(key);
  if (!full) {
    full = await loadJsonSafe(`/api/release?id=${encodeURIComponent(key)}`, null);
    if (full && typeof full === 'object' && !full.error) {
      fullReleaseCache.set(key, full);
    } else {
      return;
    }
  }

  // Merge full fields (tracklist, release_details, embeds, fan_reviews) while keeping any CMS overrides
  const preserved = {
    title: item._cmsEdited ? item.title : full.title,
    summary: item._cmsEdited ? item.summary : full.summary,
    image: item._cmsEdited ? item.image : full.image,
    source: item._cmsEdited && item.source ? item.source : full.source,
    tags: item._cmsEdited && Array.isArray(item.tags) && item.tags.length ? item.tags : full.tags,
    published_at: item._cmsEdited && item.published_at ? item.published_at : full.published_at,
    content_blocks: item._cmsEdited && item.editorial_mode === 'cms_v1' ? item.content_blocks : full.content_blocks,
    editorial_mode: item._cmsEdited && item.editorial_mode === 'cms_v1' ? item.editorial_mode : full.editorial_mode,
    _cmsStyle: item._cmsEdited && item._cmsStyle ? item._cmsStyle : undefined,
    _pinned: item._pinned,
    _cmsEdited: item._cmsEdited,
    _cmsCustom: item._cmsCustom,
  };
  Object.assign(item, full, preserved, { _lite: false });

  // Also update matching item in state.rawData.releases & state.data.releases
  for (const list of [state.rawData.releases, state.data.releases]) {
    if (!Array.isArray(list)) continue;
    const hit = list.find((x) => x && (x.url === key || x.id === key));
    if (hit && hit !== item) {
      Object.assign(hit, full, preserved, { _lite: false });
    }
  }

  // Re-render drawer if this item is still the active open item
  const current = state.drawerList[state.drawerIndex];
  if (current && (current.url === key || current.id === key)) {
    renderDrawerContent();
  }
}

function toTimestamp(iso) {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

function dedupeByUrl(items) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    if (!it || !it.url || seen.has(it.url)) continue;
    seen.add(it.url);
    out.push(it);
  }
  out.sort((a, b) => toTimestamp(b.published_at) - toTimestamp(a.published_at));
  return out;
}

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
const CMS_HTTPS_URL_RE = /^https:\/\/[A-Za-z0-9_-]+([.][A-Za-z0-9_-]+)*(:[0-9]{1,5})?([/?#][^\s"'<>]*)?$/;
const CMS_DATA_IMAGE_RE = /^data:image\/(?:webp|jpeg|png|gif);base64,[A-Za-z0-9+/=]+$/i;
const CMS_BODY_IMG_TOKEN_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;

function isSafeCmsImageUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  return CMS_DATA_IMAGE_RE.test(s) || CMS_HTTPS_URL_RE.test(s);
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

function buildCmsStyleMeta(cmsStyle) {
  const s = sanitizeCmsStyle(cmsStyle);
  const vars = [];
  if (s.fontFamily !== 'default' && CMS_FONT_MAP[s.fontFamily]) {
    vars.push(`--cms-font-family:${CMS_FONT_MAP[s.fontFamily]}`);
  }
  if (s.fontSize > 0) vars.push(`--cms-font-size:${s.fontSize}px`);
  if (s.lineHeight > 0) vars.push(`--cms-line-height:${s.lineHeight}`);
  if (s.textAlign !== 'left') vars.push(`--cms-text-align:${s.textAlign}`);
  return {
    hasStyle: vars.length > 0,
    attr: vars.length > 0 ? ` style="${escapeHtml(vars.join(';'))}"` : '',
  };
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

function renderCmsInlineText(text) {
  const links = [];
  let s = escapeHtml(text || '');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (match, label, url) => {
    const idx = links.push(`<a href="${url}" target="_blank" rel="noopener noreferrer" class="article-inline-link">${renderCmsInlineCore(label)}</a>`) - 1;
    return `\u0000CMSLINK${idx}\u0000`;
  });
  s = renderCmsInlineCore(s);
  s = s.replace(/\u0000CMSLINK(\d+)\u0000/g, (m, i) => links[Number(i)] || '');
  s = s.replace(/\n/g, '<br/>');
  return s;
}

function parseCmsBody(bodyText) {
  const s = String(bodyText || '');
  let style = sanitizeCmsStyle(null);
  let body = s;
  const m = s.match(CMS_STYLE_RE);
  if (m) {
    try {
      style = sanitizeCmsStyle(JSON.parse(m[1]));
    } catch {
      style = sanitizeCmsStyle(null);
    }
    body = s.slice(m[0].length);
  }
  const raw = body.trim();
  if (!raw) return { style, blocks: [] };
  const blocks = raw
    .split(/\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      if (chunk === '---' || chunk === '***') {
        return { type: 'divider' };
      }
      const imgMatch = chunk.match(CMS_BODY_IMG_TOKEN_RE);
      if (imgMatch && isSafeCmsImageUrl(imgMatch[2])) {
        const metaTxt = String(imgMatch[1] || '').trim();
        const szMatch = metaTxt.match(/^(.*?)\|(full|medium|small)$/i);
        return {
          type: 'image',
          url: imgMatch[2].trim(),
          alt: szMatch ? szMatch[1].trim() : metaTxt,
          size: szMatch ? szMatch[2].toLowerCase() : 'full',
        };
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

function parseCmsBodyToBlocks(bodyText) {
  return parseCmsBody(bodyText).blocks;
}

function cmsTimestampToIso(val, fallback = '') {
  if (!val) return fallback || new Date().toISOString();
  if (typeof val.toDate === 'function') return val.toDate().toISOString();
  if (typeof val.seconds === 'number') return new Date(val.seconds * 1000).toISOString();
  const s = String(val).trim();
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  return fallback || new Date().toISOString();
}

function sortWithPinned(items) {
  return [...items].sort((a, b) => {
    const pa = a && a._pinned ? 1 : 0;
    const pb = b && b._pinned ? 1 : 0;
    if (pb !== pa) return pb - pa;
    return toTimestamp(b?.published_at) - toTimestamp(a?.published_at);
  });
}

function applyCmsOverlay() {
  const cmsList = Array.isArray(state.cmsItems) ? state.cmsItems : [];
  const overrideMap = new Map();
  const customByChannel = { news: [], flash: [], releases: [], reviews: [] };

  for (const docItem of cmsList) {
    if (!docItem || docItem.published !== true) continue;
    if (Array.isArray(docItem.tags) && (docItem.tags.includes('__concert__') || docItem.tags.includes('__mv__'))) continue;
    const ch = docItem.channel;
    if (!customByChannel[ch]) continue;
    if (docItem.mode === 'override' && docItem.sourceUrl) {
      overrideMap.set(`${ch}::${docItem.sourceUrl}`, docItem);
    } else if (
      docItem.mode === 'custom' &&
      !docItem.hidden &&
      !(Array.isArray(docItem.tags) && docItem.tags.includes('__deleted__'))
    ) {
      const parsedBody = parseCmsBody(docItem.bodyText);
      const itemObj = {
        id: docItem.id,
        url: docItem.sourceUrl || `#cms-${docItem.id}`,
        title: docItem.title || '无标题',
        summary: docItem.summary || '',
        source: docItem.source || 'DopeMusicCN 编辑部',
        source_type: ch === 'flash' ? 'x' : 'editorial',
        category: ch === 'reviews' ? 'reviews' : ch,
        image: docItem.image || '',
        tags: Array.isArray(docItem.tags) ? docItem.tags.filter((t) => t && t !== '__deleted__') : [],
        content_blocks: parsedBody.blocks,
        _cmsStyle: parsedBody.style,
        editorial_mode: 'cms_v1',
        published_at: cmsTimestampToIso(docItem.publishedAt || docItem.createdAt),
        _pinned: Boolean(docItem.pinned),
        _cmsCustom: true,
      };
      customByChannel[ch].push(itemObj);
    }
  }

  const mergeChannel = (ch, rawList) => {
    const out = [];
    for (const orig of Array.isArray(rawList) ? rawList : []) {
      const ov = orig?.url ? overrideMap.get(`${ch}::${orig.url}`) : null;
      if (!ov) {
        out.push(orig);
        continue;
      }
      if (ov.hidden === true || (Array.isArray(ov.tags) && ov.tags.includes('__deleted__'))) continue;
      const merged = { ...orig, _pinned: Boolean(ov.pinned), _cmsEdited: true };
      if (ov.title && String(ov.title).trim()) merged.title = String(ov.title).trim();
      if (ov.summary && String(ov.summary).trim()) merged.summary = String(ov.summary).trim();
      if (ov.source && String(ov.source).trim()) merged.source = String(ov.source).trim();
      if (ov.image && String(ov.image).trim()) merged.image = String(ov.image).trim();
      if (Array.isArray(ov.tags)) {
        const cleanTags = ov.tags.filter((t) => t && t !== '__deleted__');
        if (cleanTags.length) merged.tags = cleanTags;
      }
      if (ov.publishedAt && String(ov.publishedAt).trim()) {
        merged.published_at = cmsTimestampToIso(ov.publishedAt, orig.published_at);
      }
      if (ov.bodyText && String(ov.bodyText).trim()) {
        const parsedBody = parseCmsBody(ov.bodyText);
        merged.content_blocks = parsedBody.blocks;
        merged._cmsStyle = parsedBody.style;
        merged.editorial_mode = 'cms_v1';
      }
      out.push(merged);
    }
    return sortWithPinned([...customByChannel[ch], ...out]);
  };

  state.data = {
    news: mergeChannel('news', state.rawData.news),
    flash: mergeChannel('flash', state.rawData.flash),
    releases: mergeChannel('releases', state.rawData.releases),
    reviews: mergeChannel('reviews', state.rawData.reviews),
  };
}

const FEED_CACHE_KEY = 'raphunt_feed_cache_v1';
const FEED_CACHE_MAX_AGE_MS = 30 * 60 * 1000;

function readFeedSessionCache() {
  try {
    const raw = sessionStorage.getItem(FEED_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (Date.now() - Number(parsed.savedAt || 0) > FEED_CACHE_MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeFeedSessionCache() {
  try {
    sessionStorage.setItem(
      FEED_CACHE_KEY,
      JSON.stringify({
        savedAt: Date.now(),
        news: state.rawData.news,
        flash: state.rawData.flash,
        releases: state.rawData.releases,
        reviews: state.rawData.reviews,
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function applyNewsAndFlashPair(rawNews, rawFlash) {
  const newsArr = Array.isArray(rawNews) ? rawNews : null;
  const flashArr = Array.isArray(rawFlash) ? rawFlash : null;
  const legacyXFromNews = newsArr ? newsArr.filter(isXItem) : [];
  if (newsArr) {
    state.rawData.news = dedupeByUrl(newsArr.filter((it) => !isXItem(it)));
  }
  if (flashArr) {
    state.rawData.flash = dedupeByUrl([...flashArr, ...legacyXFromNews]);
  } else if (legacyXFromNews.length) {
    state.rawData.flash = dedupeByUrl([...state.rawData.flash, ...legacyXFromNews]);
  }
}

async function loadAllData({ force = false } = {}) {
  const statusEl = document.getElementById('statusText');
  if (statusEl) statusEl.textContent = '正在同步最新说唱数据…';

  // Sync any already-loaded CMS items immediately; never block first paint on Firestore
  if (window.DopeAuth && typeof window.DopeAuth.getCachedCmsItems === 'function') {
    const cachedCms = window.DopeAuth.getCachedCmsItems();
    if (Array.isArray(cachedCms) && cachedCms.length) {
      state.cmsItems = cachedCms;
    }
  }
  if (force && window.DopeAuth && typeof window.DopeAuth.loadPublishedCmsItems === 'function') {
    window.DopeAuth.loadPublishedCmsItems({ force: true }).catch(() => {});
  }

  // 1) Instant 0ms paint from sessionStorage cache on regular refresh
  if (!force) {
    const cached = readFeedSessionCache();
    if (cached && (cached.news?.length || cached.flash?.length || cached.releases?.length || cached.reviews?.length)) {
      state.rawData = {
        news: Array.isArray(cached.news) ? cached.news : [],
        flash: Array.isArray(cached.flash) ? cached.flash : [],
        releases: Array.isArray(cached.releases) ? cached.releases : [],
        reviews: Array.isArray(cached.reviews) ? cached.reviews : [],
      };
      applyCmsOverlay();
      render();
    }
  }

  const fetchOpts = { force };

  // 2) Priority-tiered parallel fetching so above-the-fold content renders immediately
  if (PAGE_MODE === 'flash') {
    const flashP = loadJsonSafe('./data/flash.json', [], fetchOpts);
    const newsP = loadJsonSafe('./data/news.json', [], fetchOpts);

    const rawFlash = await flashP;
    applyNewsAndFlashPair(null, rawFlash);
    applyCmsOverlay();
    render();

    const rawNews = await newsP;
    applyNewsAndFlashPair(rawNews, rawFlash);
    applyCmsOverlay();
    render();
    writeFeedSessionCache();
    return;
  }

  if (isReleasesTab()) {
    const releasesP = loadReleasesPage({
      page: 1,
      size: RELEASES_PAGE_SIZE,
      group: getReleasesGroupForTab(),
      q: state.search,
      force,
    });
    const bgP = Promise.all([
      loadJsonSafe('./data/news.json', [], fetchOpts),
      loadJsonSafe('./data/flash.json', [], fetchOpts),
      loadJsonSafe('./data/reviews.json', [], fetchOpts),
      loadJsonSafe('./data/mvs.json', [], fetchOpts),
    ]);

    await releasesP;
    applyCmsOverlay();
    render();

    const [rawNews, rawFlash, reviews, mvs] = await bgP;
    applyNewsAndFlashPair(rawNews, rawFlash);
    state.rawData.reviews = dedupeByUrl(Array.isArray(reviews) ? reviews : []);
    state.rawMvs = Array.isArray(mvs) ? mvs : [];
    applyCmsOverlay();
    render();
    writeFeedSessionCache();
    return;
  }

  if (state.tab === 'reviews') {
    const reviewsP = loadJsonSafe('./data/reviews.json', [], fetchOpts);
    const bgP = Promise.all([
      loadJsonSafe('./data/news.json', [], fetchOpts),
      loadJsonSafe('./data/flash.json', [], fetchOpts),
      loadReleasesPage({ page: 1, size: RELEASES_PAGE_SIZE, group: 'all', force }),
      loadJsonSafe('./data/mvs.json', [], fetchOpts),
    ]);

    const reviews = await reviewsP;
    state.rawData.reviews = dedupeByUrl(Array.isArray(reviews) ? reviews : []);
    applyCmsOverlay();
    render();

    const [rawNews, rawFlash, , mvs] = await bgP;
    applyNewsAndFlashPair(rawNews, rawFlash);
    state.rawMvs = Array.isArray(mvs) ? mvs : [];
    applyCmsOverlay();
    render();
    writeFeedSessionCache();
    return;
  }

  // Default home tab: prioritize news + flash first, then load 1 page of releases + reviews + mvs in parallel
  const primaryP = Promise.all([
    loadJsonSafe('./data/news.json', [], fetchOpts),
    loadJsonSafe('./data/flash.json', [], fetchOpts),
    loadJsonSafe('./data/mvs.json', [], fetchOpts),
  ]);
  const secondaryP = Promise.all([
    loadReleasesPage({ page: 1, size: RELEASES_PAGE_SIZE, group: 'all', force }),
    loadJsonSafe('./data/reviews.json', [], fetchOpts),
  ]);

  const [rawNews, rawFlash, mvs] = await primaryP;
  applyNewsAndFlashPair(rawNews, rawFlash);
  state.rawMvs = Array.isArray(mvs) ? mvs : [];
  applyCmsOverlay();
  render();

  const [, reviews] = await secondaryP;
  state.rawData.reviews = dedupeByUrl(Array.isArray(reviews) ? reviews : []);
  applyCmsOverlay();
  render();
  writeFeedSessionCache();
}

function updateNavCounts() {
  const bmCountEl = document.getElementById('bookmarkCount');
  if (bmCountEl) bmCountEl.textContent = state.bookmarks.length;

  const bmBtn = document.getElementById('bookmarkFilterBtn');
  if (bmBtn) {
    bmBtn.classList.toggle('is-active', state.onlyBookmarked);
    bmBtn.setAttribute('aria-pressed', state.onlyBookmarked ? 'true' : 'false');
  }
}

/* ==================================================
   HOME PAGE (index.html) RENDERING
   ================================================== */
function getActiveDatasetKey() {
  if (PAGE_MODE === 'flash') return 'flash';
  if (isReleasesTab()) return 'releases';
  return state.tab === 'home' ? 'news' : state.tab;
}

function isFilterActive() {
  return (
    state.source !== '全部' ||
    state.tag !== '全部' ||
    state.onlyBookmarked ||
    state.onlyWithMedia ||
    state.search.trim() !== ''
  );
}

function filterList(baseList) {
  let list = [...baseList];
  if (state.onlyBookmarked) {
    list = list.filter((i) => state.bookmarks.includes(i.url));
  }
  if (state.onlyWithMedia) {
    list = list.filter((i) => collectItemImages(i).length > 0);
  }
  if (PAGE_MODE === 'home' && isReleasesTab()) {
    const targetGroup = getReleasesGroupForTab();
    if (targetGroup !== 'all') {
      list = list.filter((i) => {
        const { isClassic } = getReleaseYearInfo(i);
        return targetGroup === 'classic' ? isClassic : !isClassic;
      });
    }
  }
  if (state.source !== '全部') {
    list = list.filter((i) => i.source === state.source);
  }
  if (state.tag !== '全部') {
    list = list.filter((i) => Array.isArray(i.tags) && i.tags.includes(state.tag));
  }
  if (state.search.trim()) {
    const q = state.search.trim().toLowerCase();
    list = list.filter(
      (i) =>
        (i.title || '').toLowerCase().includes(q) ||
        (i.title_en || '').toLowerCase().includes(q) ||
        (i.summary || '').toLowerCase().includes(q) ||
        (i.artist || '').toLowerCase().includes(q) ||
        (i.source || '').toLowerCase().includes(q) ||
        (Array.isArray(i.tags) && i.tags.some((t) => String(t).toLowerCase().includes(q)))
    );
  }

  if (state.sort === 'rating') {
    list.sort((a, b) => {
      const pa = a && a._pinned ? 1 : 0;
      const pb = b && b._pinned ? 1 : 0;
      if (pb !== pa) return pb - pa;
      const ra = a.rating != null && Number(a.rating) > 0 ? Number(a.rating) : -1;
      const rb = b.rating != null && Number(b.rating) > 0 ? Number(b.rating) : -1;
      if (rb !== ra) return rb - ra;
      return toTimestamp(b.published_at) - toTimestamp(a.published_at);
    });
  } else {
    list.sort((a, b) => {
      const pa = a && a._pinned ? 1 : 0;
      const pb = b && b._pinned ? 1 : 0;
      if (pb !== pa) return pb - pa;
      return toTimestamp(b.published_at) - toTimestamp(a.published_at);
    });
  }
  return list;
}

function renderTickerStrip() {
  const wrap = document.getElementById('tickerStripWrap');
  const strip = document.getElementById('tickerStrip');
  if (!wrap || !strip) return;

  const drops = state.data.releases.slice(0, 5);
  if (!drops.length || isReleasesTab()) {
    wrap.classList.add('is-hidden');
    return;
  }
  wrap.classList.remove('is-hidden');

  const cardsHtml = drops
    .map((item, idx) => {
      const displayTitle = formatReleaseDisplayTitle(item);
      const [splitArtist, splitAlbum] = splitReleaseTitleParts(item);
      const artistLabel = String(item?.release_details?.artist || item?.artist || splitArtist || '').trim();
      let albumTitle = String(item?.album || item?.release_details?.name || splitAlbum || '').trim();
      if (!albumTitle) {
        const m = displayTitle.match(/《([^》]+)》/);
        albumTitle = m ? m[1].trim() : displayTitle;
      } else {
        albumTitle = albumTitle.replace(/^《|》$/g, '').trim();
        if (artistLabel) {
          const escA = artistLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const stripped = albumTitle.replace(new RegExp(`^${escA}\\s*[-–—:]\\s*`, 'i'), '').replace(/^《|》$/g, '').trim();
          if (stripped) albumTitle = stripped;
        }
      }
      const cleanAlbum = albumTitle || displayTitle;
      const mono = `<div class="vinyl-monogram"><span class="vinyl-initials">${escapeHtml(
        getInitials(artistLabel || cleanAlbum)
      )}</span></div>`;
      const cover = item.image
        ? `<img src="${escapeHtml(proxifyImageUrl(item.image, 120))}" alt="${escapeHtml(displayTitle)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.parentElement.innerHTML='${mono.replace(/"/g, '&quot;')}'" />`
        : mono;
      const yearInfo = getReleaseYearInfo(item);
      return `
        <article class="ticker-card" data-ticker-idx="${idx}" title="${escapeHtml(displayTitle)}">
          <div class="ticker-cover">${cover}</div>
          <div class="ticker-info">
            <div class="ticker-top">
              <span class="ticker-type">${yearInfo.isClassic ? '经典' : '新发行'}</span>
              <span class="ticker-artist">${escapeHtml(artistLabel || yearInfo.yearText)}</span>
            </div>
            <div class="ticker-title">${escapeHtml(cleanAlbum)}</div>
          </div>
        </article>
      `;
    })
    .join('');

  strip.innerHTML =
    cardsHtml +
    `<button type="button" id="tickerMoreBtn" class="ticker-more-btn"><span>音乐分享</span><span>全部</span></button>`;

  strip.querySelectorAll('.ticker-card').forEach((el) => {
    el.addEventListener('click', () => {
      openDrawerWithList(state.data.releases, Number(el.dataset.tickerIdx));
    });
  });

  const moreBtn = document.getElementById('tickerMoreBtn');
  if (moreBtn) {
    moreBtn.addEventListener('click', () => switchTab('releases-new'));
  }
}

function selectHeroItems(officialNews) {
  if (officialNews.length < 3) return [];
  // 严格按照发布时间从最新到最旧排列，不按图片域名打乱顺序
  return officialNews.slice(0, 5);
}

function renderHeroMosaic(officialNews) {
  const heroEl = document.getElementById('heroMosaic');
  if (!heroEl) return new Set();

  if (state.tab !== 'home' || isFilterActive()) {
    heroEl.classList.add('is-hidden');
    heroEl.innerHTML = '';
    return new Set();
  }

  const picks = selectHeroItems(officialNews);
  if (picks.length < 3) {
    heroEl.classList.add('is-hidden');
    return new Set();
  }

  heroEl.classList.remove('is-hidden');
  const [lead, ...rest] = picks;

  const renderCard = (item, idx, isLead) => {
    const hasImg = Boolean(item.image);
    return `
      <article class="hero-card ${isLead ? 'hero-card--lead' : ''} ${hasImg ? '' : 'is-text-only'}" data-hero-idx="${idx}">
        ${
          hasImg
            ? `<img src="${escapeHtml(proxifyImageUrl(item.image, 720))}" alt="${escapeHtml(item.title)}" referrerpolicy="no-referrer" loading="${
                isLead ? 'eager' : 'lazy'
              }" onerror="this.closest('.hero-card').classList.add('is-text-only'); this.remove();" />`
            : ''
        }
        <div class="hero-scrim">
          <div class="hero-kicker">
            ${item._pinned ? '<span class="pin-badge">置顶</span>' : ''}
            <span>${formatRelative(item.published_at)}</span>
          </div>
          <h2 class="hero-title">${escapeHtml(item.title)}</h2>
          ${isLead && item.summary ? `<p class="hero-summary">${escapeHtml(item.summary)}</p>` : ''}
        </div>
      </article>
    `;
  };

  heroEl.innerHTML = `
    ${renderCard(lead, 0, true)}
    <div class="hero-subgrid">
      ${rest.map((item, i) => renderCard(item, i + 1, false)).join('')}
    </div>
  `;

  heroEl.querySelectorAll('.hero-card').forEach((el) => {
    el.addEventListener('click', () => {
      const target = picks[Number(el.dataset.heroIdx)];
      const globalIdx = officialNews.findIndex((x) => x.url === target.url);
      openDrawerWithList(officialNews, globalIdx >= 0 ? globalIdx : 0);
    });
  });

  return new Set(picks.map((p) => p.url));
}

function renderHomeSidebar() {
  // 1) 右侧 7x24 X 实时快讯时间轴
  const flashEl = document.getElementById('sidebarFlashList');
  if (flashEl) {
    const flashes = state.data.flash.slice(0, 8);
    if (!flashes.length) {
      flashEl.innerHTML = `<div class="empty-state" style="padding:28px 14px">暂无实时X，待定时任务同步。</div>`;
    } else {
      flashEl.innerHTML = flashes
        .map((item, idx) => {
          const handle = item.source || '@X';
          const thumb = item.image
            ? `<div class="flash-rail-thumb">
                 <img src="${escapeHtml(proxifyImageUrl(item.image, 480))}" alt="${escapeHtml(item.title)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.parentElement.classList.add('is-img-failed'); this.remove();" />
                 <span class="x-handle-badge-overlay">${escapeHtml(handle)}</span>
               </div>`
            : `<div class="flash-rail-foot">
                 <span class="x-handle-pill x-handle-pill--subtle">${escapeHtml(handle)}</span>
               </div>`;
          const showSummary = item.summary && item.summary !== item.title;
          return `
            <article class="flash-rail-item" data-side-flash="${idx}">
              <div class="flash-rail-head">
                <span class="time-pill">${formatShortTimestamp(item.published_at)}</span>
                ${item._pinned ? '<span class="pin-badge">置顶</span>' : ''}
              </div>
              <h3 class="flash-rail-title">${escapeHtml(item.title)}</h3>
              ${showSummary ? `<p class="flash-rail-summary">${escapeHtml(item.summary)}</p>` : ''}
              ${thumb}
            </article>
          `;
        })
        .join('');

      flashEl.querySelectorAll('.flash-rail-item').forEach((el) => {
        el.addEventListener('click', () => {
          openDrawerWithList(state.data.flash, Number(el.dataset.sideFlash));
        });
      });
    }
  }

  // 2) 精选乐评侧边栏（在乐评频道时隐藏避免重复）
  const revCard = document.getElementById('sidebarReviewsCard');
  const revEl = document.getElementById('sidebarReviewsList');
  if (revCard && revEl) {
    if (state.tab === 'reviews') {
      revCard.classList.add('is-hidden');
    } else {
      revCard.classList.remove('is-hidden');
      const sortedReviews = [...state.data.reviews].sort((a, b) =>
        String(b.published_at || '').localeCompare(String(a.published_at || ''))
      );
      const topReviews = sortedReviews.slice(0, 5);
      revEl.innerHTML = topReviews.length
        ? topReviews
            .map((item, idx) => {
              const mono = `<div class="vinyl-monogram"><span class="vinyl-initials" style="font-size:12px">${escapeHtml(
                getInitials(item.artist || item.title)
              )}</span></div>`;
              const cover = item.image
                ? `<img src="${escapeHtml(proxifyImageUrl(item.image, 120))}" alt="${escapeHtml(item.title)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.parentElement.innerHTML='${mono.replace(/"/g, '&quot;')}'" />`
                : mono;
              return `
                <article class="side-review-item" data-side-review="${idx}">
                  <div class="ticker-cover">${cover}</div>
                  <div class="side-item-body">
                    <div class="side-item-title">${escapeHtml(item.title)}</div>
                    <div class="side-item-meta">${escapeHtml(item.source || '')} · ${formatRelative(item.published_at)}</div>
                  </div>
                </article>
              `;
            })
            .join('')
        : `<div class="empty-state" style="padding:24px 14px">暂无乐评解析</div>`;

      revEl.querySelectorAll('.side-review-item').forEach((el) => {
        el.addEventListener('click', () => {
          openDrawerWithList(sortedReviews, Number(el.dataset.sideReview));
        });
      });
    }
  }

  // 3) 新音乐速递侧边栏
  const relCard = document.getElementById('sidebarReleasesCard');
  const relEl = document.getElementById('sidebarReleasesList');
  if (relCard && relEl) {
    if (isReleasesTab()) {
      relCard.classList.add('is-hidden');
    } else {
      relCard.classList.remove('is-hidden');
      const topDrops = state.data.releases.slice(0, 6);
      relEl.innerHTML = topDrops.length
        ? topDrops
            .map((item, idx) => {
              const mono = `<div class="vinyl-monogram"><span class="vinyl-initials" style="font-size:12px">${escapeHtml(
                getInitials(item.artist || item.title)
              )}</span></div>`;
              const cover = item.image
                ? `<img src="${escapeHtml(proxifyImageUrl(item.image, 120))}" alt="${escapeHtml(item.title)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.parentElement.innerHTML='${mono.replace(/"/g, '&quot;')}'" />`
                : mono;
              return `
                <article class="side-review-item" data-side-release="${idx}">
                  <div class="ticker-cover">${cover}</div>
                  <div class="side-item-body">
                    <div class="side-item-title">${escapeHtml(formatReleaseDisplayTitle(item))}</div>
                    <div class="side-item-meta">${escapeHtml(formatReleaseSubline(item))}</div>
                  </div>
                </article>
              `;
            })
            .join('')
        : `<div class="empty-state" style="padding:24px 14px">暂无音乐分享</div>`;

      relEl.querySelectorAll('.side-review-item').forEach((el) => {
        el.addEventListener('click', () => {
          openDrawerWithList(state.data.releases, Number(el.dataset.sideRelease));
        });
      });
    }
  }
}

function closeSourceDropdown() {
  const dd = document.getElementById('sourceFilterDropdown');
  if (!dd) return;
  dd.classList.remove('is-open');
  const trigger = document.getElementById('sourceFilterTrigger');
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
}

function renderSourceAndTags(baseList) {
  const onReleasesTab = PAGE_MODE === 'home' && isReleasesTab();
  const dd = document.getElementById('sourceFilterDropdown');
  const labelEl = document.getElementById('sourceFilterLabel');
  const sf = document.getElementById('sourceFilters');
  if (sf) {
    if (onReleasesTab) {
      state.source = '全部';
      sf.innerHTML = '';
      if (dd) {
        dd.classList.add('is-hidden');
        dd.classList.remove('is-open', 'has-selection');
      } else {
        sf.classList.add('is-hidden');
      }
    } else if (dd) {
      dd.classList.remove('is-hidden');
      const countMap = new Map();
      for (const it of baseList) {
        if (it.source) countMap.set(it.source, (countMap.get(it.source) || 0) + 1);
      }
      const sources = ['全部', ...countMap.keys()];
      if (!sources.includes(state.source)) state.source = '全部';

      dd.classList.toggle('has-selection', state.source !== '全部');
      if (labelEl) {
        labelEl.textContent = state.source === '全部' ? '媒体分类' : `媒体分类 · ${state.source}`;
      }

      sf.innerHTML = sources
        .map((s) => {
          const cnt = s === '全部' ? baseList.length : countMap.get(s) || 0;
          const label = s === '全部' ? '全部媒体' : s;
          return `
            <button type="button" data-source="${escapeHtml(s)}" role="option" aria-selected="${
              s === state.source ? 'true' : 'false'
            }" class="source-dropdown-item ${s === state.source ? 'is-active' : ''}">
              <span>${escapeHtml(label)}</span>
              <span class="source-dropdown-count">${cnt}</span>
            </button>`;
        })
        .join('');

      sf.querySelectorAll('.source-dropdown-item').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.source = btn.dataset.source;
          state.visibleCount = PAGE_SIZE;
          closeSourceDropdown();
          render();
        });
      });
    } else {
      sf.classList.remove('is-hidden');
      const sources = ['全部', ...new Set(baseList.map((i) => i.source).filter(Boolean))];
      if (!sources.includes(state.source)) state.source = '全部';
      const allLabel = PAGE_MODE === 'flash' ? '全部 X 博主' : '全部媒体';
      sf.innerHTML = sources
        .map(
          (s) => `
          <button type="button" data-source="${escapeHtml(s)}" class="pill-btn ${
            s === state.source ? 'is-active' : ''
          }">${s === '全部' ? allLabel : escapeHtml(s)}</button>`
        )
        .join('');

      sf.querySelectorAll('.pill-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.source = btn.dataset.source;
          state.visibleCount = PAGE_SIZE;
          render();
        });
      });
    }
  }

  const tf = document.getElementById('tagFilters');
  if (tf) {
    const allTags = [
      ...new Set(baseList.flatMap((i) => (Array.isArray(i.tags) ? i.tags : [])).filter((t) => t && t !== 'X快讯' && t !== '实时X推')),
    ];
    if (!allTags.length) {
      tf.classList.add('is-hidden');
      state.tag = '全部';
    } else {
      tf.classList.remove('is-hidden');
      const tags = ['全部', ...allTags.slice(0, 12)];
      if (!tags.includes(state.tag)) state.tag = '全部';
      tf.innerHTML = tags
        .map(
          (t) => `
          <button type="button" data-tag="${escapeHtml(t)}" class="tag-btn ${
            t === state.tag ? 'is-active' : ''
          }">${t === '全部' ? '#全部标签' : '#' + escapeHtml(t)}</button>`
        )
        .join('');

      tf.querySelectorAll('.tag-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.tag = btn.dataset.tag;
          state.visibleCount = PAGE_SIZE;
          render();
        });
      });
    }
  }
}

function renderFeedRow(item, idx, activeKey) {
  const saved = state.bookmarks.includes(item.url);
  const readMins = estimateReadMinutes(item);
  const tagsHtml = (Array.isArray(item.tags) ? item.tags.slice(0, 2) : [])
    .map((t) => `<span class="row-tag">#${escapeHtml(t)}</span>`)
    .join('');

  const metaLine = `
    <div class="row-meta">
      <span class="row-source">${escapeHtml(item.source || '')}</span>
      <span>·</span>
      <span>${formatRelative(item.published_at)}</span>
      ${item.release_type ? `<span>·</span><span>${escapeHtml(item.release_type)}</span>` : ''}
      ${readMins ? `<span>·</span><span>约 ${readMins} 分钟阅读</span>` : ''}
      ${saved ? '<span class="row-bookmark-star" title="已收藏">★</span>' : ''}
      ${tagsHtml}
    </div>
  `;

  const pinBadge = item._pinned ? '<span class="pin-badge">置顶</span>' : '';

  if (activeKey === 'releases') {
    const displayTitle = formatReleaseDisplayTitle(item);
    const [splitArtist, splitAlbum] = splitReleaseTitleParts(item);
    const artistLabel = String(item?.release_details?.artist || item?.artist || splitArtist || '').trim();
    let albumTitle = String(item?.album || item?.release_details?.name || splitAlbum || '').trim();
    if (!albumTitle) {
      const m = displayTitle.match(/《([^》]+)》/);
      albumTitle = m ? m[1].trim() : displayTitle;
    } else {
      albumTitle = albumTitle.replace(/^《|》$/g, '').trim();
      if (artistLabel) {
        const escA = artistLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const stripped = albumTitle.replace(new RegExp(`^${escA}\\s*[-–—:]\\s*`, 'i'), '').replace(/^《|》$/g, '').trim();
        if (stripped) albumTitle = stripped;
      }
    }
    const cardTitle = albumTitle || displayTitle;
    const yearInfo = getReleaseYearInfo(item);
    const yearLabel = yearInfo.yearText.replace(/年$/, '');
    const rawGenre = String(item?.release_details?.genre || '').trim();
    let genreLabel = 'HIP-HOP';
    if (rawGenre) {
      const parts = rawGenre.split(/[|/,]/).map((s) => s.trim()).filter(Boolean);
      const preferred = parts.find((p) => /hip-?hop|r&b|trap|drill|soul|boom/i.test(p)) || parts[0];
      if (preferred) genreLabel = preferred.toUpperCase();
    }
    const fallbackHtml = `<div class="vinyl-monogram"><span class="vinyl-initials">${escapeHtml(
      getInitials(artistLabel || cardTitle)
    )}</span><span class="vinyl-type">${escapeHtml((item.release_type || 'ALBUM').slice(0, 8))}</span></div>`;
    const cover = item.image
      ? `<img src="${escapeHtml(proxifyImageUrl(item.image, 480))}" loading="lazy" referrerpolicy="no-referrer" alt="${escapeHtml(displayTitle)}" onerror="this.parentElement.innerHTML='${fallbackHtml.replace(/"/g, '&quot;')}'" />`
      : fallbackHtml;

    return `
      <article data-idx="${idx}" class="release-card feed-row-trigger">
        <div class="release-card-cover">
          ${cover}
          ${item._pinned ? '<span class="pin-badge release-card-pin">置顶</span>' : ''}
          ${saved ? '<span class="release-card-star" title="已收藏">★</span>' : ''}
        </div>
        <div class="release-card-meta">
          <span class="release-card-year">${escapeHtml(yearLabel)}</span>
          <span class="release-card-genre">${escapeHtml(genreLabel)}</span>
        </div>
        <h3 class="release-card-title" title="${escapeHtml(cardTitle)}">${escapeHtml(cardTitle)}</h3>
        <p class="release-card-artist" title="${escapeHtml(artistLabel || 'Various Artists')}">${escapeHtml(artistLabel || 'Various Artists')}</p>
      </article>
    `;
  }

  if (activeKey === 'reviews') {
    const fallbackHtml = `<div class="vinyl-monogram"><span class="vinyl-initials">${escapeHtml(
      getInitials(item.artist || item.title)
    )}</span><span class="vinyl-type">REVIEW</span></div>`;
    const coverImg = item.image
      ? `<img src="${escapeHtml(proxifyImageUrl(item.image, 480))}" loading="lazy" referrerpolicy="no-referrer" alt="${escapeHtml(item.title)}" onerror="this.parentElement.innerHTML='${fallbackHtml.replace(/"/g, '&quot;')}'" />`
      : fallbackHtml;

    return `
      <article data-idx="${idx}" class="review-card feed-row-trigger">
        <div class="review-card-top">
          <span class="review-kicker-badge">${pinBadge ? '置顶乐评' : '深度乐评'}</span>
          <span class="review-card-source">${escapeHtml(item.source || '编辑部')}</span>
          <span class="review-card-dot">·</span>
          <span class="review-card-time">${formatRelative(item.published_at)}</span>
          ${saved ? '<span class="row-bookmark-star" title="已收藏">★</span>' : ''}
        </div>
        <div class="review-card-body">
          <div class="review-card-cover">
            ${coverImg}
          </div>
          <div class="review-card-copy">
            <h3 class="review-card-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</h3>
            ${item.summary ? `<p class="review-card-summary">${escapeHtml(item.summary)}</p>` : ''}
          </div>
        </div>
        <div class="review-card-foot">
          <span class="review-card-read">${readMins ? `约 ${readMins} 分钟阅读` : '深度解析'}</span>
          <span class="review-card-cta">阅读全文 →</span>
        </div>
      </article>
    `;
  }

  // 官方媒体新闻：华尔街见闻经典左图右文卡片（不展示标签和大约阅读时间）
  const thumb = item.image
    ? `<div class="news-thumb">
         <img src="${escapeHtml(proxifyImageUrl(item.image, 480))}" loading="lazy" referrerpolicy="no-referrer" alt="${escapeHtml(item.title)}" onerror="this.parentElement.remove()" />
       </div>`
    : '';
  const newsMetaLine = `
    <div class="row-meta">
      <span class="row-source">${escapeHtml(item.source || '')}</span>
      <span>·</span>
      <span>${formatRelative(item.published_at)}</span>
      ${saved ? '<span class="row-bookmark-star" title="已收藏">★</span>' : ''}
    </div>
  `;

  return `
    <article data-idx="${idx}" class="feed-row feed-row-trigger">
      ${thumb}
      <div class="row-body">
        <h3 class="row-title">${pinBadge}${escapeHtml(item.title)}</h3>
        ${item.summary ? `<p class="row-summary">${escapeHtml(item.summary)}</p>` : ''}
        ${newsMetaLine}
      </div>
    </article>
  `;
}

function getMergedHomeMvs() {
  const cmsList = Array.isArray(state.cmsItems) ? state.cmsItems : [];
  const rawList = Array.isArray(state.rawMvs) ? state.rawMvs : [];
  const deletedBvids = new Set();
  const overrideByBvid = new Map();
  const customMvs = [];
  const metaRe = /^<!--cms-mv:(\{[^\n]+\})-->\s*/;
  const lyricsRe = /\s*<!--cms-mv-lyrics:(\[[\s\S]*?\])-->\s*$/;

  for (const docItem of cmsList) {
    if (!docItem || docItem.published !== true) continue;
    const tags = Array.isArray(docItem.tags) ? docItem.tags : [];
    if (!tags.includes('__mv__')) continue;
    let body = String(docItem.bodyText || '');
    let meta = {};
    let lyrics = [];
    const mm = body.match(metaRe);
    if (mm) {
      try { meta = JSON.parse(mm[1]) || {}; } catch { meta = {}; }
      body = body.slice(mm[0].length);
    }
    const lm = body.match(lyricsRe);
    if (lm) {
      try {
        const arr = JSON.parse(lm[1]);
        if (Array.isArray(arr)) lyrics = arr;
      } catch { lyrics = []; }
      body = body.slice(0, body.length - lm[0].length);
    }
    const bvidMatch = String(meta.bvid || docItem.sourceUrl || '').match(/BV[0-9A-Za-z]{10}/);
    const bvid = bvidMatch ? bvidMatch[0] : '';
    if (docItem.hidden || tags.includes('__deleted__')) {
      if (bvid) deletedBvids.add(bvid);
      continue;
    }
    if (!bvid) continue;
    const item = {
      id: docItem.id || `cms-mv-${bvid}`,
      bvid,
      artist: String(meta.artist || docItem.source || 'Hip-Hop Artist'),
      song: String(meta.song || ''),
      title: String(docItem.title || ''),
      mode: meta.mode === 'subbed' ? 'subbed' : 'bilingual',
      era: meta.era === 'classic' ? 'classic' : 'new',
      year: String(meta.year || ''),
      duration_label: String(meta.duration_label || ''),
      director: String(meta.director || ''),
      image: String(docItem.image || meta.image || '').replace(/^http:\/\//i, 'https://'),
      editorial: String(body.trim() || docItem.summary || ''),
      lyrics,
      published_at: cmsTimestampToIso(docItem.publishedAt || docItem.updatedAt),
      _pinned: Boolean(docItem.pinned),
    };
    if (docItem.mode === 'override') overrideByBvid.set(bvid, item);
    else customMvs.push(item);
  }

  const out = [];
  const seen = new Set();
  for (const cm of customMvs) {
    if (!seen.has(cm.bvid)) {
      seen.add(cm.bvid);
      out.push(cm);
    }
  }
  for (const raw of rawList) {
    const bvid = String(raw?.bvid || '');
    if (!bvid || deletedBvids.has(bvid) || seen.has(bvid)) continue;
    seen.add(bvid);
    const ov = overrideByBvid.get(bvid);
    out.push(ov ? { ...raw, ...ov, image: ov.image || raw.image, editorial: ov.editorial || raw.editorial } : raw);
  }
  out.sort((a, b) => {
    if (Boolean(a._pinned) !== Boolean(b._pinned)) return a._pinned ? -1 : 1;
    return String(b.published_at || '').localeCompare(String(a.published_at || ''));
  });
  return out;
}

function renderHomeMvSection() {
  const sec = document.getElementById('homeMvSection');
  const grid = document.getElementById('homeMvGrid');
  if (!sec || !grid) return;
  const shouldShow = state.tab === 'home' && !isFilterActive();
  const mvs = shouldShow ? getMergedHomeMvs() : [];
  if (!shouldShow || !mvs.length) {
    sec.classList.add('is-hidden');
    return;
  }
  sec.classList.remove('is-hidden');

  const lead = mvs[0];
  const sides = mvs.slice(1, 4);
  const leadHref = `./mv.html?id=${encodeURIComponent(lead.id || lead.bvid)}`;
  const leadCover = lead.image ? proxifyImageUrl(lead.image, 720) : '';
  const leadMode = lead.mode === 'subbed' ? '中字版' : '双语同步';

  const leadHtml = `
    <a href="${escapeHtml(leadHref)}" class="home-mv-lead">
      <div class="home-mv-lead-media">
        ${leadCover ? `<img src="${escapeHtml(leadCover)}" alt="${escapeHtml(lead.title)}" loading="lazy" referrerpolicy="no-referrer" />` : ''}
        <div class="home-mv-media-scrim"></div>
        <div class="home-mv-media-badges">
          <span class="home-mv-badge home-mv-badge--accent">编辑推荐</span>
          <span class="home-mv-badge">${escapeHtml(leadMode)}</span>
        </div>
        ${lead.duration_label ? `<span class="home-mv-dur">${escapeHtml(lead.duration_label)}</span>` : ''}
        <span class="home-mv-play-btn" aria-hidden="true">▶</span>
      </div>
      <div class="home-mv-lead-body">
        <div class="home-mv-meta-line">
          <span class="home-mv-year">${escapeHtml(lead.year || '')} · ${lead.era === 'classic' ? '经典殿堂' : '最新热播'}</span>
          ${lead.director ? `<span class="home-mv-director">导演：${escapeHtml(lead.director)}</span>` : ''}
        </div>
        <h3 class="home-mv-lead-title">${escapeHtml(lead.title || `${lead.artist}《${lead.song}》`)}</h3>
        ${lead.editorial ? `<p class="home-mv-lead-desc">${escapeHtml(lead.editorial)}</p>` : ''}
      </div>
    </a>
  `;

  const sidesHtml = sides
    .map((mv) => {
      const href = `./mv.html?id=${encodeURIComponent(mv.id || mv.bvid)}`;
      const thumb = mv.image ? proxifyImageUrl(mv.image, 360) : '';
      const modeLbl = mv.mode === 'subbed' ? '中字版' : '双语同步';
      const noteCnt = Array.isArray(mv.lyrics) ? mv.lyrics.filter((l) => l && l.note).length : 0;
      return `
        <a href="${escapeHtml(href)}" class="home-mv-side-card">
          <div class="home-mv-side-thumb">
            ${thumb ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(mv.song || mv.title)}" loading="lazy" referrerpolicy="no-referrer" />` : ''}
            <span class="home-mv-side-mode">${escapeHtml(modeLbl)}</span>
            ${mv.duration_label ? `<span class="home-mv-side-dur">${escapeHtml(mv.duration_label)}</span>` : ''}
          </div>
          <div class="home-mv-side-body">
            <div class="home-mv-side-meta">
              <span class="home-mv-year">${escapeHtml(mv.year || '')}</span>
              <span>${mv.era === 'classic' ? '经典殿堂' : '最新热播'}</span>
            </div>
            <h4 class="home-mv-side-title">${escapeHtml(mv.artist || '')}《${escapeHtml(mv.song || mv.title || '')}》</h4>
            <p class="home-mv-side-sub">${escapeHtml(mv.director ? `导演：${mv.director}` : mv.artist || '')}${noteCnt ? ` · 💡 ${noteCnt} 条典故` : ''}</p>
          </div>
        </a>
      `;
    })
    .join('');

  grid.innerHTML = `${leadHtml}<div class="home-mv-side-stack">${sidesHtml}</div>`;
}

function renderHomePage() {
  const activeKey = getActiveDatasetKey();
  const baseList = state.data[activeKey] || [];
  const meta = TAB_META[state.tab] || TAB_META.home;

  // Nav active highlight
  document.querySelectorAll('.nav-link[data-tab]').forEach((btn) => {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  const onReleases = isReleasesTab();
  document.querySelectorAll('.nav-dropdown[data-nav-dropdown="releases"] .nav-dropdown-trigger').forEach((trigger) => {
    trigger.classList.toggle('is-active', onReleases);
    if (onReleases) trigger.setAttribute('aria-current', 'page');
    else trigger.removeAttribute('aria-current');
  });
  document.querySelectorAll('.nav-dropdown-item[data-tab]').forEach((itemBtn) => {
    const active = itemBtn.dataset.tab === state.tab;
    itemBtn.classList.toggle('is-active', active);
    if (active) itemBtn.setAttribute('aria-current', 'page');
    else itemBtn.removeAttribute('aria-current');
  });

  document.getElementById('feedPanelTitle').textContent = meta.title;
  const subEl = document.getElementById('feedPanelSub');
  if (subEl) {
    subEl.textContent = meta.sub || '';
    subEl.classList.toggle('is-hidden', !meta.sub);
  }

  const sortSelect = document.getElementById('sortSelect');
  const ratingOpt = sortSelect?.querySelector('option[value="rating"]');
  if (ratingOpt) {
    ratingOpt.hidden = true;
    if (state.sort === 'rating') {
      state.sort = 'latest';
      sortSelect.value = 'latest';
    }
  }

  const showHomeStage = state.tab === 'home' && !isFilterActive();
  document.getElementById('slushHomeStage')?.classList.toggle('is-hidden', !showHomeStage);

  renderTickerStrip();
  const heroUrls = renderHeroMosaic(state.data.news);
  renderHomeMvSection();
  renderSourceAndTags(baseList);

  const hideSidebar = onReleases || state.tab === 'reviews';
  document.querySelector('.portal-grid')?.classList.toggle('is-single-col', hideSidebar);
  document.querySelector('.portal-sidebar')?.classList.toggle('is-hidden', hideSidebar);
  if (!hideSidebar) {
    renderHomeSidebar();
  }

  let filtered = filterList(baseList);
  const fullForDrawer = filtered;

  // 首页未筛选时，下方资讯流自动跳过头版 1+4 已展示的 5 条，避免重复
  const streamItems =
    state.tab === 'home' && !isFilterActive() && heroUrls.size
      ? filtered.filter((it) => !heroUrls.has(it.url))
      : filtered;

  const visibleItems = streamItems.slice(0, state.visibleCount);

  document.getElementById('resetFiltersBtn')?.classList.toggle('is-hidden', !isFilterActive());
  document.getElementById('searchClear')?.classList.toggle('is-hidden', !state.search);

  const statusTextEl = document.getElementById('statusText');
  if (statusTextEl) {
    statusTextEl.textContent = `当前频道 ${filtered.length} 条${
      state.onlyBookmarked ? '收藏' : ''
    } · 官方资讯 ${state.data.news.length} / 实时X ${state.data.flash.length} / 音乐分享 ${state.data.releases.length} / 乐评解析 ${state.data.reviews.length}`;
  }

  const latestIso = filtered[0]?.published_at;
  const lastUpdatedEl = document.getElementById('lastUpdated');
  if (lastUpdatedEl) {
    lastUpdatedEl.textContent = latestIso ? `最新同步 ${formatRelative(latestIso)}` : '';
  }

  const container = document.getElementById('feedContainer');
  if (!visibleItems.length) {
    container.innerHTML = `<div class="empty-state">没有匹配的说唱内容，试试切换媒体来源或清空筛选条件。</div>`;
    document.getElementById('loadMoreWrap').classList.add('is-hidden');
    return;
  }

  let html = '';
  if (activeKey === 'releases') {
    const allEntries = streamItems.map((item) => ({
      item,
      drawerIdx: fullForDrawer.findIndex((x) => x.url === item.url),
    }));
    const usingServerPaging = USE_SAME_ORIGIN_IMG_PROXY && state.releasesLoadedGroup === getReleasesGroupForTab();
    const visibleLimit = Math.max(1, state.releasesVisiblePages) * RELEASES_PAGE_SIZE;
    const entries = allEntries.slice(0, visibleLimit);

    html = `
      <div class="release-group-grid">
        ${entries.map((e) => renderFeedRow(e.item, e.drawerIdx, 'releases')).join('')}
      </div>
    `;

    container.innerHTML = html;
    container.querySelectorAll('.feed-row-trigger').forEach((el) => {
      el.addEventListener('click', () => {
        openDrawerWithList(fullForDrawer, Number(el.dataset.idx));
      });
    });
    const loadMoreWrap = document.getElementById('loadMoreWrap');
    const loadMoreBtn = document.getElementById('loadMoreBtn');
    const hasMoreBuffered = allEntries.length > entries.length;
    const hasMoreServer = usingServerPaging && state.releasesHasMore && !state.onlyBookmarked;
    if (hasMoreBuffered || hasMoreServer) {
      loadMoreWrap.classList.remove('is-hidden');
      if (loadMoreBtn) {
        const loadedCount = entries.length;
        const estimatedTotal = usingServerPaging
          ? Math.max(allEntries.length, state.releasesTotal - getHiddenReleasesCount())
          : allEntries.length;
        const totalCount = Math.max(estimatedTotal, loadedCount);
        loadMoreBtn.disabled = Boolean(state.releasesLoadingMore);
        loadMoreBtn.textContent = state.releasesLoadingMore
          ? '正在加载更多专辑...'
          : `加载更多专辑（已加载 ${loadedCount} / 共 ${totalCount} 张）`;
      }
    } else {
      loadMoreWrap.classList.add('is-hidden');
    }
    if (usingServerPaging && entries.length < visibleLimit && state.releasesHasMore && !state.onlyBookmarked) {
      ensureReleasesPageFilled();
    }
    return;
  }

  if (activeKey === 'reviews') {
    const reviewEntries = visibleItems.map((item) => ({
      item,
      drawerIdx: fullForDrawer.findIndex((x) => x.url === item.url),
    }));
    html = `
      <div class="reviews-magazine-grid">
        ${reviewEntries.map((e) => renderFeedRow(e.item, e.drawerIdx, activeKey)).join('')}
      </div>
    `;
  } else {
    const groups = new Map();
    for (const item of visibleItems) {
      const key = getDayKey(item.published_at);
      if (!groups.has(key)) groups.set(key, []);
      const drawerIdx = fullForDrawer.findIndex((x) => x.url === item.url);
      groups.get(key).push({ item, drawerIdx });
    }

    for (const [dayKey, entries] of groups.entries()) {
      html += `
        <div class="day-divider">
          <span>${formatDayLabel(dayKey)}</span>
          <span>${entries.length} 条</span>
        </div>
        <div>
          ${entries.map((e) => renderFeedRow(e.item, e.drawerIdx, activeKey)).join('')}
        </div>
      `;
    }
  }

  container.innerHTML = html;
  container.querySelectorAll('.feed-row-trigger').forEach((el) => {
    el.addEventListener('click', () => {
      openDrawerWithList(fullForDrawer, Number(el.dataset.idx));
    });
  });

  const loadMoreWrap = document.getElementById('loadMoreWrap');
  const remaining = streamItems.length - visibleItems.length;
  if (remaining > 0) {
    loadMoreWrap.classList.remove('is-hidden');
    document.getElementById('loadMoreBtn').textContent = `加载更多（剩余 ${remaining} 条）`;
  } else {
    loadMoreWrap.classList.add('is-hidden');
  }
}

/* ==================================================
   DEDICATED FLASH SUB-PAGE (flash.html) RENDERING
   ================================================== */
function renderFlashPageSidebar() {
  // 1) 关注 X 博主清单
  const accGrid = document.getElementById('trackedAccountsGrid');
  if (accGrid) {
    const countMap = new Map();
    for (const it of state.data.flash) {
      const s = it.source || '';
      if (s) countMap.set(s, (countMap.get(s) || 0) + 1);
    }

    const configuredHandles = [];
    if (state.xConfig) {
      for (const h of [...(state.xConfig.handles || []), ...(state.xConfig.mixed_handles || [])]) {
        const label = h.startsWith('@') ? h : `@${h}`;
        if (!configuredHandles.includes(label)) configuredHandles.push(label);
      }
    }
    for (const s of countMap.keys()) {
      if (!configuredHandles.includes(s)) configuredHandles.unshift(s);
    }

    accGrid.innerHTML = configuredHandles.length
      ? configuredHandles
          .map((handle) => {
            const cnt = countMap.get(handle) || 0;
            const active = state.source === handle;
            return `
              <button type="button" class="account-chip ${active ? 'is-active' : ''}" data-account="${escapeHtml(handle)}">
                <span>${escapeHtml(handle)}</span>
                ${cnt ? `<span class="account-chip-count">${cnt}</span>` : ''}
              </button>
            `;
          })
          .join('')
      : `<span class="panel-subtitle">暂无已配置博主</span>`;

    accGrid.querySelectorAll('.account-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.account;
        state.source = state.source === target ? '全部' : target;
        state.visibleCount = PAGE_SIZE;
        render();
      });
    });
  }

  // 2) 官方媒体要闻交叉入口
  const officialEl = document.getElementById('sidebarOfficialNewsList');
  if (officialEl) {
    const topOfficial = state.data.news.slice(0, 6);
    officialEl.innerHTML = topOfficial.length
      ? topOfficial
          .map(
            (item, idx) => `
            <article class="side-review-item" data-side-official="${idx}">
              <div class="side-score is-unrated" style="min-width:30px;height:28px;font-size:12px">${idx + 1}</div>
              <div class="side-item-body">
                <div class="side-item-title">${escapeHtml(item.title)}</div>
                <div class="side-item-meta">${escapeHtml(item.source || '')} · ${formatRelative(item.published_at)}</div>
              </div>
            </article>
          `
          )
          .join('')
      : `<div class="empty-state" style="padding:24px 14px">暂无官方资讯</div>`;

    officialEl.querySelectorAll('.side-review-item').forEach((el) => {
      el.addEventListener('click', () => {
        openDrawerWithList(state.data.news, Number(el.dataset.sideOfficial));
      });
    });
  }
}

function renderFlashPage() {
  const baseList = state.data.flash;
  renderSourceAndTags(baseList);
  renderFlashPageSidebar();

  const filtered = filterList(baseList);
  const visibleItems = filtered.slice(0, state.visibleCount);

  const mediaBtn = document.getElementById('onlyMediaBtn');
  if (mediaBtn) {
    mediaBtn.classList.toggle('is-active', state.onlyWithMedia);
    mediaBtn.setAttribute('aria-pressed', state.onlyWithMedia ? 'true' : 'false');
  }

  document.getElementById('resetFiltersBtn')?.classList.toggle('is-hidden', !isFilterActive());
  document.getElementById('searchClear')?.classList.toggle('is-hidden', !state.search);
  const statusTextEl = document.getElementById('statusText');
  if (statusTextEl) {
    statusTextEl.textContent = `显示 ${filtered.length} 条实时X（总计 ${baseList.length} 条，已与官方媒体资讯分离）`;
  }

  const latestIso = filtered[0]?.published_at;
  const lastUpdatedEl = document.getElementById('lastUpdated');
  if (lastUpdatedEl) {
    lastUpdatedEl.textContent = latestIso ? `最新推文 ${formatRelative(latestIso)}` : '';
  }

  const container = document.getElementById('flashTimelineContainer');
  if (!visibleItems.length) {
    container.innerHTML = `<div class="empty-state">当前筛选条件下暂无实时X，试试点击「清除筛选」或查看全部博主。</div>`;
    document.getElementById('loadMoreWrap').classList.add('is-hidden');
    return;
  }

  const groups = new Map();
  visibleItems.forEach((item, idx) => {
    const key = getDayKey(item.published_at);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ item, idx });
  });

  let html = '';
  for (const [dayKey, entries] of groups.entries()) {
    html += `
      <section class="live-timeline-group">
        <div class="day-divider">
          <span>${formatDayLabel(dayKey)}</span>
          <span>${entries.length} 条</span>
        </div>
        <div class="live-timeline-list">
          ${entries
            .map(({ item, idx }) => {
              const saved = state.bookmarks.includes(item.url);

              return `
                <article class="live-entry">
                  <div class="live-entry-timecol">
                    <span class="live-entry-time">${formatClockTime(item.published_at)}</span>
                    <span class="live-entry-rel">${formatRelative(item.published_at)}</span>
                  </div>
                  <div class="live-entry-main" data-flash-idx="${idx}">
                    <div class="live-entry-card">
                      <div class="live-entry-inline">
                        <h3 class="live-entry-title">
                          ${item._pinned ? '<span class="pin-badge">置顶</span>' : ''}
                          <span class="x-handle-pill x-handle-pill--inline">${escapeHtml(item.source || '@X')}</span>
                          <span class="live-entry-title-text">${escapeHtml(item.title)}</span>
                        </h3>
                        ${saved ? '<span class="row-bookmark-star live-entry-star" title="已收藏">★</span>' : ''}
                      </div>
                    </div>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      </section>
    `;
  }

  container.innerHTML = html;
  container.querySelectorAll('.live-entry-main').forEach((el) => {
    el.addEventListener('click', () => {
      openDrawerWithList(filtered, Number(el.dataset.flashIdx));
    });
  });

  const loadMoreWrap = document.getElementById('loadMoreWrap');
  const remaining = filtered.length - visibleItems.length;
  if (remaining > 0) {
    loadMoreWrap.classList.remove('is-hidden');
    document.getElementById('loadMoreBtn').textContent = `加载更多实时X（剩余 ${remaining} 条）`;
  } else {
    loadMoreWrap.classList.add('is-hidden');
  }
}

function render() {
  updateNavCounts();
  if (PAGE_MODE === 'flash') {
    renderFlashPage();
  } else {
    renderHomePage();
  }
}

/* ==================================================
   SHARED FULL-TEXT READING DRAWER
   ================================================== */
function renderContentBlocks(item) {
  const mode = hasTranslation(item) ? state.langMode : item?.editorial_mode === 'cms_v1' ? 'zh' : 'en';
  if (mode === 'en' && Array.isArray(item.raw_en_blocks) && item.raw_en_blocks.length) {
    const rawParts = item.raw_en_blocks
      .map((b) => {
        if (!b || !b.content) return '';
        const isHeading = b.type === 'heading';
        const tag = isHeading ? 'h4' : 'p';
        const cls = isHeading ? 'article-heading' : 'article-paragraph';
        return `<${tag} class="${cls}">${escapeHtml(b.content)}</${tag}>`;
      })
      .filter(Boolean)
      .join('');
    return rawParts ? `<div class="article-content">${rawParts}</div>` : '';
  }

  const blocks = Array.isArray(item.content_blocks) ? item.content_blocks : [];
  if (!blocks.length) return '';

  const heroUrl = item.image || '';
  let skippedHeroDup = false;

  const htmlParts = blocks.map((b) => {
    if (!b || !b.type) return '';
    if (b.type === 'music_embed') {
      const platform = String(b.platform || '').toLowerCase();
      const kind = b.kind === 'album' ? 'album' : 'track';
      const id = String(b.id || '').trim();
      const href = String(b.url || '').trim();
      const labelTitle = String(b.title || '').trim();
      const labelArtist = String(b.artist || '').trim();
      const displayLabel = labelArtist && labelTitle
        ? `${labelArtist} -《${labelTitle}》`
        : labelTitle || labelArtist || (platform === 'netease' ? '网易云音乐试听' : 'Spotify 试听');

      if (platform === 'netease' && href) {
        const neteaseSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.7 13.2a4.6 4.6 0 0 1-4.6 3.7c-2.7 0-4.8-2-4.8-4.7 0-2.5 1.8-4.4 4.1-4.8l.4-1.7c.4-1.5 1.7-2.4 3.2-2.1 1.1.2 1.8 1.2 1.6 2.2-.1.5-.6.8-1.1.7-.5-.1-.8-.6-.7-1.1.1-.3-.1-.5-.3-.5-.5-.1-.9.2-1.1.8l-.3 1.4c2.4.3 4.1 2.2 4.1 4.6 0 .9-.2 1.8-.5 2.5zm-4.5-4.1c-1.5.2-2.7 1.4-2.7 3 0 1.6 1.2 2.9 2.9 2.9 1.4 0 2.5-.9 2.8-2.2.2-.9-.1-1.9-.7-2.6l-.5 2.2a1.7 1.7 0 1 1-1.6-2.1c.2 0 .4 0 .6.1l.4-1.3c-.4-.1-.8-.1-1.2 0z"/></svg>`;
        const trackTitle = labelTitle || displayLabel;
        return `
          <div class="article-music-embed">
            <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="streaming-banner-card streaming-banner-card--netease" aria-label="在网易云音乐收听 ${escapeHtml(displayLabel)}">
              <div class="streaming-banner-art">
                ${heroUrl
                  ? `<img src="${escapeHtml(proxifyImageUrl(heroUrl, 480))}" alt="${escapeHtml(trackTitle)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.display='none'" />`
                  : neteaseSvg}
              </div>
              <div class="streaming-banner-body">
                <div class="streaming-banner-brand">${neteaseSvg}<span>网易云音乐</span></div>
                <div class="streaming-banner-album">${escapeHtml(trackTitle)}</div>
                ${labelArtist ? `<div class="streaming-banner-artist">${escapeHtml(labelArtist)}</div>` : ''}
              </div>
              <div class="streaming-banner-cta">
                <span>在网易云音乐收听</span>
                <span aria-hidden="true">↗</span>
              </div>
            </a>
          </div>
        `;
      }

      if (platform === 'spotify' && id) {
        const spUrl = href || `https://open.spotify.com/${kind}/${id}`;
        const spotifySvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.59 14.42a.62.62 0 0 1-.86.21c-2.35-1.44-5.31-1.76-8.8-.96a.62.62 0 0 1-.28-1.22c3.82-.87 7.1-.5 9.73 1.11.3.18.39.57.21.86zm1.22-2.72a.78.78 0 0 1-1.07.26c-2.69-1.65-6.79-2.13-9.97-1.16a.78.78 0 0 1-.45-1.49c3.64-1.1 8.16-.57 11.24 1.32.37.22.48.7.25 1.07zm.11-2.83C14.7 8.95 9.38 8.77 6.3 9.7a.94.94 0 1 1-.54-1.79c3.54-1.07 9.41-.87 13.12 1.34a.94.94 0 0 1-.96 1.62z"/></svg>`;
        return `
          <div class="article-music-embed">
            <div class="streaming-embed-box streaming-embed-box--spotify">
              <iframe src="https://open.spotify.com/embed/${kind}/${escapeHtml(id)}?utm_source=generator&theme=0" width="100%" height="152" frameborder="0" allowfullscreen="" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy" title="${escapeHtml(displayLabel)} - Spotify"></iframe>
              <div class="streaming-embed-foot">
                <a href="${escapeHtml(spUrl)}" target="_blank" rel="noopener noreferrer" class="streaming-embed-link streaming-embed-link--spotify">
                  ${spotifySvg}<span>在 Spotify 收听${kind === 'album' ? '完整专辑' : '单曲'} ↗</span>
                </a>
              </div>
            </div>
          </div>
        `;
      }
      return '';
    }

    if (b.type === 'divider') {
      return '<hr class="article-divider" />';
    }

    if (b.type === 'image') {
      const isDataImg = CMS_DATA_IMAGE_RE.test(String(b.url || '').trim());
      if (!b.url || (!isDataImg && isJunkArticleImage(b.url, b.alt))) return '';
      if (!isDataImg && !skippedHeroDup && heroUrl && b.url === heroUrl) {
        skippedHeroDup = true;
        return '';
      }
      const sizeCls =
        b.size === 'medium'
          ? ' article-figure--medium'
          : b.size === 'small'
          ? ' article-figure--small'
          : '';
      const imgSrc = isDataImg ? b.url : proxifyImageUrl(b.url, 720);
      const captionHtml =
        item.editorial_mode === 'cms_v1' && b.alt
          ? `<figcaption>${escapeHtml(b.alt)}</figcaption>`
          : '';
      return `
        <figure class="article-figure${sizeCls}">
          <img src="${escapeHtml(imgSrc)}" loading="lazy" referrerpolicy="no-referrer" alt="${escapeHtml(b.alt || '')}" onerror="this.parentElement.style.display='none'" />
          ${captionHtml}
        </figure>
      `;
    }

    const zhText = b.content || '';
    const enText = b.content_en || '';
    const isCms = item.editorial_mode === 'cms_v1';
    const formatText = (txt) => (isCms ? renderCmsInlineText(txt) : escapeHtml(txt));

    if (b.type === 'quote') {
      return `<blockquote class="article-quote">${formatText(zhText)}</blockquote>`;
    }

    const isSubheading = b.type === 'subheading';
    const isHeading = b.type === 'heading';
    const tag = isSubheading ? 'h5' : isHeading ? 'h4' : 'p';
    const cls = isSubheading
      ? 'article-subheading'
      : isHeading
      ? 'article-heading'
      : 'article-paragraph';

    if (mode === 'en' && enText) {
      return `<${tag} class="${cls}">${escapeHtml(enText)}</${tag}>`;
    }
    if (mode === 'bi' && enText && enText !== zhText) {
      return `
        <div>
          <${tag} class="${cls}">${formatText(zhText)}</${tag}>
          <p class="article-paragraph-en">${escapeHtml(enText)}</p>
        </div>
      `;
    }
    return `<${tag} class="${cls}">${formatText(zhText)}</${tag}>`;
  });

  const content = htmlParts.filter(Boolean).join('');
  const styleMeta = buildCmsStyleMeta(item._cmsStyle);
  return content
    ? `<div class="article-content${styleMeta.hasStyle ? ' has-cms-style' : ''}"${styleMeta.attr}>${content}</div>`
    : '';
}

const X_LOGO_SVG = `<svg class="x-platform-logo" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`;

const X_HEART_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M20.884 13.19c-1.351 2.48-4.001 5.12-8.379 7.67l-.503.3-.504-.3c-4.379-2.55-7.029-5.19-8.382-7.67-1.36-2.5-1.41-4.86-.514-6.67.887-1.79 2.647-2.91 4.601-3.01 1.651-.09 3.368.56 4.798 2.01 1.429-1.45 3.146-2.1 4.796-2.01 1.954.1 3.714 1.22 4.601 3.01.896 1.81.846 4.17-.514 6.67z"/></svg>`;

const X_REPLY_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M1.751 10c0-4.42 3.584-8 8.005-8h4.366c4.49 0 8.129 3.64 8.129 8.13 0 2.96-1.607 5.68-4.196 7.11l-8.054 4.46v-3.69h-.067c-4.49.1-8.183-3.51-8.183-8.01z"/></svg>`;

const X_LINK_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M18.36 5.64c-1.95-1.96-5.11-1.96-7.07 0L9.88 7.05 8.46 5.64l1.42-1.42c2.73-2.73 7.16-2.73 9.9 0 2.73 2.74 2.73 7.17 0 9.9l-1.42 1.42-1.41-1.42 1.41-1.41c1.96-1.96 1.96-5.12 0-7.07zm-2.12 3.53l-7.07 7.07-1.41-1.41 7.07-7.07 1.41 1.41zm-12.02.71l1.42-1.42 1.41 1.42-1.41 1.41c-1.96 1.96-1.96 5.12 0 7.07 1.95 1.96 5.11 1.96 7.07 0l1.41-1.41 1.42 1.41-1.42 1.42c-2.73 2.73-7.16 2.73-9.9 0-2.73-2.74-2.73-7.17 0-9.9z"/></svg>`;

const X_PLAY_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 5.14v14l11-7-11-7z"/></svg>`;

function extractXHandle(item) {
  const src = String(item?.source || '').trim();
  if (src.startsWith('@') && src.length > 1) return src.slice(1);
  const urlMatch = String(item?.url || '').match(/https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,20})\/status\//i);
  if (urlMatch) return urlMatch[1];
  return src.replace(/^@+/, '') || 'X';
}

function formatXEmbedDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const timeStr = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  const dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${timeStr} · ${dateStr}`;
}

function formatCompactCount(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(num);
}

function cleanXText(text) {
  return String(text || '')
    .replace(/\s*(?:详情|全文|原文|Details|Read more)\s*[:：]?\s*https?:\/\/\S+/gi, '')
    .replace(/[，。]?\s*(?:详细内容请点击链接查看详情|详细内容请通过链接了解|详细信息可点击链接查看|相关细节可通过指定链接进一步了解)[。！!.]*$/g, '')
    .trim();
}

function formatTweetRichText(text) {
  return escapeHtml(cleanXText(text))
    .replace(/(^|\s)([@#][A-Za-z0-9_]+)/g, '$1<span class="x-embed-token">$2</span>')
    .replace(/\n/g, '<br/>');
}

function buildXTranslatedBodyHtml(item, mode) {
  if (item?.editorial_mode === 'cms_v1' && Array.isArray(item.content_blocks) && item.content_blocks.length) {
    return renderContentBlocks(item);
  }
  const blocks = Array.isArray(item.content_blocks) ? item.content_blocks : [];
  const textBlocks = blocks
    .filter((b) => b && (b.type === 'text' || b.type === 'heading'))
    .map((b) => ({
      zh: cleanXText(b.content || ''),
      en: cleanXText(b.content_en || ''),
    }))
    .filter((b) => b.zh || b.en);

  const summaryZh = cleanXText(item.summary || '');
  const summaryEn = cleanXText(item.summary_en || '');

  // 判断逐段译文是否完整流畅；若存在碎片未译片段或与标题完全重复，优先使用完整直译摘要
  const hasCjk = (s) => /[\u4e00-\u9fff]/.test(s);
  const zhLines = textBlocks.map((b) => b.zh).filter(Boolean);
  const enLines = textBlocks.map((b) => b.en || b.zh).filter(Boolean);
  const zhJoined = zhLines.join(' ').trim();
  const hasUntranslatedFragment = zhLines.some((line) => !hasCjk(line) && /[A-Za-z]{3,}/.test(line) && !line.startsWith('#') && !line.startsWith('@'));
  const duplicatesTitle = zhJoined && cleanXText(item.title || '') && zhJoined === cleanXText(item.title || '');
  const preferSummaryZh = Boolean(summaryZh && hasCjk(summaryZh) && (!zhLines.length || hasUntranslatedFragment || duplicatesTitle));

  if (mode === 'en') {
    const srcParas = enLines.length ? enLines : summaryEn ? [summaryEn] : [];
    return srcParas.map((p) => `<p class="article-paragraph">${escapeHtml(p)}</p>`).join('');
  }

  if (preferSummaryZh) {
    if (mode === 'bi' && summaryEn && summaryEn !== summaryZh) {
      return `
        <div>
          <p class="article-paragraph">${escapeHtml(summaryZh)}</p>
          <p class="article-paragraph-en">${escapeHtml(summaryEn)}</p>
        </div>
      `;
    }
    return `<p class="article-paragraph">${escapeHtml(summaryZh)}</p>`;
  }

  return textBlocks
    .map((b) => {
      if (mode === 'bi' && b.en && b.en !== b.zh) {
        return `
          <div>
            <p class="article-paragraph">${escapeHtml(b.zh)}</p>
            <p class="article-paragraph-en">${escapeHtml(b.en)}</p>
          </div>
        `;
      }
      return `<p class="article-paragraph">${escapeHtml(b.zh || b.en)}</p>`;
    })
    .join('');
}

function renderXEmbedCard(item, handleNoAt) {
  const tweetUrl = item.url || `https://x.com/${handleNoAt}`;
  const profileUrl = `https://x.com/${handleNoAt}`;
  const authorName = String(item.author_name || handleNoAt).trim();
  const initials = getInitials(authorName || handleNoAt);

  const blocks = Array.isArray(item.content_blocks) ? item.content_blocks : [];
  const rawTextLines = blocks
    .filter((b) => b && (b.type === 'text' || b.type === 'heading'))
    .map((b) => cleanXText(b.content_en || b.content || ''))
    .filter(Boolean);

  // 解析引用推文（支持结构化 item.quote 或旧数据中的 “引用 @handle：...” 文本块）
  let quoteObj = item.quote && typeof item.quote === 'object' ? item.quote : null;
  const mainLines = [];
  rawTextLines.forEach((line) => {
    const qMatch = line.match(/^引用\s*@([A-Za-z0-9_]+)\s*[：:]\s*(.+)$/);
    if (qMatch) {
      if (!quoteObj) {
        quoteObj = {
          author_name: qMatch[1],
          handle: `@${qMatch[1]}`,
          text: qMatch[2],
          url: tweetUrl,
          images: [],
        };
      }
    } else {
      mainLines.push(line);
    }
  });

  const embedBodyText = mainLines.length
    ? mainLines.join('\n')
    : cleanXText(item.summary_en || item.title_en || item.summary || item.title || '');

  // 收集推文配图 / 视频封面（最多 4 张，按 X 原生 1 / 2 / 3 / 4 宫格排布）
  const mediaItems = [];
  const seenMedia = new Set();
  blocks.forEach((b) => {
    if (b && b.type === 'image' && b.url && !seenMedia.has(b.url)) {
      seenMedia.add(b.url);
      const isVideo =
        b.media_kind === 'video' ||
        /video_thumb/i.test(b.url) ||
        /视频/.test(b.alt || '');
      mediaItems.push({ url: b.url, alt: b.alt || `@${handleNoAt} 推文媒体`, isVideo });
    }
  });
  if (!mediaItems.length && item.image) {
    mediaItems.push({
      url: item.image,
      alt: `@${handleNoAt} 推文配图`,
      isVideo: /video_thumb/i.test(item.image),
    });
  }
  const visibleMedia = mediaItems.slice(0, 4);

  const mediaGridHtml = visibleMedia.length
    ? `
      <a href="${escapeHtml(tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-media x-embed-media--${visibleMedia.length}" aria-label="前往 X 查看原推媒体">
        ${visibleMedia
          .map(
            (m) => `
              <span class="x-embed-media-tile">
                <img src="${escapeHtml(proxifyImageUrl(m.url, 720))}" loading="lazy" referrerpolicy="no-referrer" alt="${escapeHtml(m.alt)}" onerror="this.parentElement.style.display='none'" />
                ${m.isVideo ? `<span class="x-embed-play-badge" aria-hidden="true">${X_PLAY_SVG}</span>` : ''}
              </span>
            `
          )
          .join('')}
      </a>
    `
    : '';

  const quoteHtml = quoteObj && quoteObj.text
    ? `
      <a href="${escapeHtml(quoteObj.url || tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-quote">
        <div class="x-embed-quote-head">
          <span class="x-embed-quote-name">${escapeHtml(quoteObj.author_name || quoteObj.handle || 'X')}</span>
          ${quoteObj.handle ? `<span class="x-embed-quote-handle">${escapeHtml(quoteObj.handle.startsWith('@') ? quoteObj.handle : '@' + quoteObj.handle)}</span>` : ''}
        </div>
        <div class="x-embed-quote-text">${formatTweetRichText(quoteObj.text)}</div>
      </a>
    `
    : '';

  const avatarHtml = item.author_avatar
    ? `<span class="x-embed-avatar">
         <img src="${escapeHtml(proxifyImageUrl(item.author_avatar, 120))}" alt="" referrerpolicy="no-referrer" onerror="this.remove()" />
         <span class="x-embed-avatar-fallback" aria-hidden="true">${escapeHtml(initials)}</span>
       </span>`
    : `<span class="x-embed-avatar" aria-hidden="true">
         <span class="x-embed-avatar-fallback">${escapeHtml(initials)}</span>
       </span>`;

  const likeCount = Number(item.likes || item.engagement || 0);
  const likeLabel = formatCompactCount(likeCount);
  const replyCount = Number(item.replies || 0);
  const ctaText = replyCount > 0 ? `在 X 上查看原文及 ${formatCompactCount(replyCount)} 条回复` : '在 X 上查看原文';
  const embedDate = formatXEmbedDate(item.published_at);

  return `
    <section class="x-embed-card" aria-label="X 原推分享卡片">
      <div class="x-embed-head">
        <a href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-author">
          ${avatarHtml}
          <span class="x-embed-author-meta">
            <span class="x-embed-name">${escapeHtml(authorName)}</span>
            <span class="x-embed-sub">
              <span>@${escapeHtml(handleNoAt)}</span>
              <span aria-hidden="true">·</span>
              <span class="x-embed-follow">Follow</span>
            </span>
          </span>
        </a>
        <a href="${escapeHtml(tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-x-link" title="在 X 上查看原帖" aria-label="在 X 上查看原帖">
          ${X_LOGO_SVG}
        </a>
      </div>

      ${
        embedBodyText
          ? `<a href="${escapeHtml(tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-text-link">${formatTweetRichText(embedBodyText)}</a>`
          : ''
      }

      ${quoteHtml}
      ${mediaGridHtml}

      <div class="x-embed-time-row">
        <a href="${escapeHtml(tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-time">${escapeHtml(embedDate)}</a>
        <a href="${escapeHtml(tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-info-icon" title="跳转 X 原帖" aria-label="跳转 X 原帖">ⓘ</a>
      </div>

      <div class="x-embed-actions">
        ${
          likeLabel
            ? `<a href="${escapeHtml(tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-action x-embed-action--heart">${X_HEART_SVG}<span>${escapeHtml(likeLabel)}</span></a>`
            : ''
        }
        <a href="${escapeHtml(tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-action x-embed-action--reply">${X_REPLY_SVG}<span>Reply</span></a>
      </div>

      <a href="${escapeHtml(tweetUrl)}" target="_blank" rel="noopener noreferrer" class="x-embed-cta">
        ${escapeHtml(ctaText)}
      </a>
    </section>
  `;
}

function renderDrawerContent() {
  const item = state.drawerList[state.drawerIndex];
  if (!item) return;

  const translated = hasTranslation(item);
  const distilled = isDistilledNews(item);
  const isCmsItem = item.editorial_mode === 'cms_v1';
  let mode = translated ? state.langMode : isCmsItem ? 'zh' : 'en';
  if ((distilled || isCmsItem) && mode === 'bi') mode = 'zh';
  const readMins = estimateReadMinutes(item);
  const xMode = isXItem(item);
  const releaseMode = isReleaseItem(item);

  const drawerMetaEl = document.getElementById('drawerMeta');
  if (xMode) {
    const handleNoAt = extractXHandle(item);
    drawerMetaEl.innerHTML = item._cmsCustom
      ? `<span class="drawer-x-brand"><span class="drawer-x-handle">${escapeHtml(item.source || 'DopeMusicCN 编辑部')}</span></span>`
      : `
      <a href="https://x.com/${escapeHtml(handleNoAt)}" target="_blank" rel="noopener noreferrer" class="drawer-x-brand">
        ${X_LOGO_SVG}
        <span class="drawer-x-handle">@${escapeHtml(handleNoAt)}</span>
      </a>
    `;
  } else if (releaseMode) {
    drawerMetaEl.textContent = `音乐分享 · ${formatReleaseSubline(item)}`;
  } else {
    const prefix = item._cmsCustom ? '编辑部发布' : '官方媒体';
    drawerMetaEl.textContent = `${prefix} · ${item.source || ''} · ${getDayKey(item.published_at)} ${formatClockTime(item.published_at)}`;
  }

  const hasExternalUrl = Boolean(item.url && /^https?:\/\//i.test(item.url) && !item.url.includes('#cms-'));
  const drawerLinkEl = document.getElementById('drawerLink');
  if (drawerLinkEl) {
    drawerLinkEl.href = hasExternalUrl ? item.url : '#';
    drawerLinkEl.classList.toggle('is-hidden', releaseMode || !hasExternalUrl);
  }

  const langSwitch = document.getElementById('langSwitch');
  langSwitch.classList.toggle('is-hidden', !translated || releaseMode);
  langSwitch.querySelectorAll('.lang-btn').forEach((btn) => {
    if (btn.dataset.lang === 'bi') {
      btn.classList.toggle('is-hidden', distilled);
    }
    btn.classList.toggle('is-active', btn.dataset.lang === mode);
  });

  const primaryTitle = releaseMode
    ? formatReleaseDisplayTitle(item)
    : mode === 'en' && item.title_en
    ? item.title_en
    : item.title;
  const secondaryTitle = !releaseMode && !distilled && mode === 'bi' && item.title_en && item.title_en !== item.title ? item.title_en : '';

  const drawerBody = document.getElementById('drawerBody');
  const commentsMountHtml = `<section id="drawerCommentsMount" class="drawer-comments-section" aria-label="乐迷评论"></section>`;

  if (xMode) {
    const handleNoAt = extractXHandle(item);
    const bodyHtml = buildXTranslatedBodyHtml(item, mode);
    const hasTweetUrl = Boolean(item.url && /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(item.url));
    const embedCardHtml = hasTweetUrl ? renderXEmbedCard(item, handleNoAt) : '';
    const customHeroImg =
      !hasTweetUrl && item.image
        ? `<figure class="article-figure drawer-hero-figure" style="margin:0"><img src="${escapeHtml(proxifyImageUrl(item.image, 720))}" referrerpolicy="no-referrer" alt="${escapeHtml(primaryTitle)}" onerror="this.parentElement.style.display='none'" class="drawer-hero-img" /></figure>`
        : '';
    const heatCount = formatCompactCount(item.engagement || item.likes || 0);

    drawerBody.innerHTML = `
      <div class="drawer-article drawer-article--x ${state.largeFont ? 'font-lg' : ''}">
        ${customHeroImg}
        <div>
          <h2 class="drawer-title">${escapeHtml(primaryTitle)}</h2>
          ${secondaryTitle ? `<p class="drawer-title-en">${escapeHtml(secondaryTitle)}</p>` : ''}
        </div>
        ${bodyHtml ? `<div class="x-translated-body">${bodyHtml}</div>` : ''}
        ${embedCardHtml}
        <div class="x-drawer-footmeta">
          <div class="x-drawer-footmeta-left">
            ${heatCount ? `<span class="x-foot-stat" title="X 综合互动热度（点赞、转发与回复）">综合热度 ${escapeHtml(heatCount)}</span>` : ''}
          </div>
          ${
            hasExternalUrl
              ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="x-drawer-footmeta-right" title="跳转 X 原文">
                   <span>${escapeHtml(formatRelative(item.published_at))}</span>
                   <span aria-hidden="true">↗</span>
                 </a>`
              : `<span class="x-drawer-footmeta-right">${escapeHtml(formatRelative(item.published_at))}</span>`
          }
        </div>
        ${commentsMountHtml}
      </div>
    `;

    mountCurrentDrawerComments(item, primaryTitle);
    drawerBody.scrollTop = 0;
    document.getElementById('drawerProgressBar').style.transform = 'scaleX(0)';
    updateBookmarkBtn();
    document.getElementById('prevArticleBtn').disabled = state.drawerIndex <= 0;
    document.getElementById('nextArticleBtn').disabled = state.drawerIndex >= state.drawerList.length - 1;
    return;
  }

  if (releaseMode) {
    const rd = item.release_details && typeof item.release_details === 'object' ? item.release_details : {};
    const tracklist = Array.isArray(item.tracklist) ? item.tracklist : [];

    const coverFallback = `<div class="vinyl-monogram"><span class="vinyl-initials">${escapeHtml(
      getInitials(item.artist || item.title)
    )}</span><span class="vinyl-type">${escapeHtml((item.release_type || 'NEW').slice(0, 6))}</span></div>`;

    const coverHtml = item.image
      ? `<div class="release-detail-cover">
           <img src="${escapeHtml(proxifyImageUrl(item.image, 480))}" referrerpolicy="no-referrer" alt="${escapeHtml(primaryTitle)}" onerror="this.parentElement.innerHTML='${coverFallback.replace(/"/g, '&quot;')}'" />
         </div>`
      : `<div class="release-detail-cover">${coverFallback}</div>`;

    const releaseArtistName = String(rd.artist || item.artist || '').trim();
    const rawAlbumName = String(item.album || rd.name || item.title || '').trim();
    let albumOnlyName = rawAlbumName;
    if (releaseArtistName) {
      const escapedArtist = releaseArtistName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      albumOnlyName = albumOnlyName.replace(new RegExp(`^${escapedArtist}\\s*[-–—:]\\s*`, 'i'), '').trim();
    }
    if (albumOnlyName === rawAlbumName && /\s+[-–—]\s+/.test(rawAlbumName)) {
      albumOnlyName = rawAlbumName.split(/\s+[-–—]\s+/).slice(1).join(' - ').trim() || rawAlbumName;
    }

    const metaRows = [
      { label: '专辑名称', value: albumOnlyName, isMono: false },
      { label: '风格', value: rd.genre || '', isMono: false },
      { label: '发行时间', value: rd.year || '', isMono: true },
      { label: '艺人', value: releaseArtistName, isMono: false },
      { label: '厂牌', value: rd.label || '', isMono: false },
      { label: '助阵艺人', value: rd.featuring || '', isMono: false },
      { label: '制作人', value: rd.producers || '', isMono: false },
      { label: '总时长', value: rd.duration || '', isMono: true },
      { label: '简要', value: rd.description_zh || rd.description || '', isMono: false },
    ].filter((r) => String(r.value || '').trim());

    const metaCardHtml = metaRows.length
      ? `
        <section class="release-meta-card" aria-label="专辑发行信息">
          <dl class="release-meta-list">
            ${metaRows
              .map(
                (row) => `
                  <div class="release-meta-row">
                    <dt class="release-meta-label">${escapeHtml(row.label)}</dt>
                    <dd class="release-meta-value ${row.isMono ? 'release-meta-value--mono' : ''}">${escapeHtml(row.value)}</dd>
                  </div>
                `
              )
              .join('')}
          </dl>
        </section>
      `
      : '';

    const trackCount = tracklist.filter((t) => t && t.type !== 'section').length;
    const tracklistHtml = tracklist.length
      ? `
        <section class="release-tracklist-box" aria-label="曲目列表">
          <div class="release-tracklist-head">
            <h3 class="release-tracklist-title">曲目列表</h3>
            ${trackCount ? `<span class="release-tracklist-count">${trackCount} 首</span>` : ''}
          </div>
          <ol class="release-tracklist">
            ${tracklist
              .map((entry) => {
                if (!entry) return '';
                if (entry.type === 'section') {
                  const secLabel = entry.text_zh || entry.text || '';
                  return `<li class="release-track-section">${escapeHtml(secLabel)}</li>`;
                }
                const rawTrack = cleanTrackTitle(entry.text || '');
                if (!rawTrack) return '';
                const m = rawTrack.match(/^(\[\d{1,2}:\d{2}(?::\d{2})?\])\s*(.*)$/);
                if (m) {
                  return `
                    <li class="release-track-item">
                      <span class="release-track-time">${escapeHtml(m[1])}</span>
                      <span class="release-track-name">${escapeHtml(m[2])}</span>
                    </li>
                  `;
                }
                return `
                  <li class="release-track-item">
                    <span class="release-track-name">${escapeHtml(rawTrack)}</span>
                  </li>
                `;
              })
              .join('')}
          </ol>
        </section>
      `
      : '';

    const SPOTIFY_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.59 14.42a.62.62 0 0 1-.86.21c-2.35-1.44-5.31-1.76-8.8-.96a.62.62 0 0 1-.28-1.22c3.82-.87 7.1-.5 9.73 1.11.3.18.39.57.21.86zm1.22-2.72a.78.78 0 0 1-1.07.26c-2.69-1.65-6.79-2.13-9.97-1.16a.78.78 0 0 1-.45-1.49c3.64-1.1 8.16-.57 11.24 1.32.37.22.48.7.25 1.07zm.11-2.83C14.7 8.95 9.38 8.77 6.3 9.7a.94.94 0 1 1-.54-1.79c3.54-1.07 9.41-.87 13.12 1.34a.94.94 0 0 1-.96 1.62z"/></svg>`;
    const NETEASE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.7 13.2a4.6 4.6 0 0 1-4.6 3.7c-2.7 0-4.8-2-4.8-4.7 0-2.5 1.8-4.4 4.1-4.8l.4-1.7c.4-1.5 1.7-2.4 3.2-2.1 1.1.2 1.8 1.2 1.6 2.2-.1.5-.6.8-1.1.7-.5-.1-.8-.6-.7-1.1.1-.3-.1-.5-.3-.5-.5-.1-.9.2-1.1.8l-.3 1.4c2.4.3 4.1 2.2 4.1 4.6 0 .9-.2 1.8-.5 2.5zm-4.5-4.1c-1.5.2-2.7 1.4-2.7 3 0 1.6 1.2 2.9 2.9 2.9 1.4 0 2.5-.9 2.8-2.2.2-.9-.1-1.9-.7-2.6l-.5 2.2a1.7 1.7 0 1 1-1.6-2.1c.2 0 .4 0 .6.1l.4-1.3c-.4-.1-.8-.1-1.2 0z"/></svg>`;

    const buildBannerCard = ({ cls, href, iconSvg, brand, ctaText }) => `
      <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="streaming-banner-card streaming-banner-card--${cls}" aria-label="${escapeHtml(ctaText)} ${escapeHtml(albumOnlyName)}">
        <div class="streaming-banner-art">
          ${
            item.image
              ? `<img src="${escapeHtml(proxifyImageUrl(item.image, 120))}" loading="lazy" referrerpolicy="no-referrer" alt="${escapeHtml(albumOnlyName)}" onerror="this.remove()" />`
              : iconSvg
          }
        </div>
        <div class="streaming-banner-body">
          <div class="streaming-banner-brand">${iconSvg}<span>${escapeHtml(brand)}</span></div>
          <div class="streaming-banner-album">${escapeHtml(albumOnlyName)}</div>
          ${releaseArtistName ? `<div class="streaming-banner-artist">${escapeHtml(releaseArtistName)}</div>` : ''}
        </div>
        <div class="streaming-banner-cta">
          <span>${escapeHtml(ctaText)}</span>
          <span aria-hidden="true">↗</span>
        </div>
      </a>
    `;

    const platformBlocks = [];

    // 1) Spotify（仅实际匹配到专辑时展示）
    if (item.spotify_id) {
      const spUrl = item.spotify_url || `https://open.spotify.com/album/${item.spotify_id}`;
      platformBlocks.push(`
        <div class="streaming-embed-box streaming-embed-box--spotify">
          <iframe src="https://open.spotify.com/embed/album/${escapeHtml(item.spotify_id)}?utm_source=generator&theme=0" width="100%" height="152" frameborder="0" allowfullscreen="" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy" title="${escapeHtml(albumOnlyName)} - Spotify"></iframe>
          <div class="streaming-embed-foot">
            <a href="${escapeHtml(spUrl)}" target="_blank" rel="noopener noreferrer" class="streaming-embed-link streaming-embed-link--spotify">
              ${SPOTIFY_SVG}<span>在 Spotify 打开完整专辑 ↗</span>
            </a>
          </div>
        </div>
      `);
    } else if (item.spotify_url) {
      platformBlocks.push(
        buildBannerCard({
          cls: 'spotify',
          href: item.spotify_url,
          iconSvg: SPOTIFY_SVG,
          brand: 'Spotify',
          ctaText: '在 Spotify 收听',
        })
      );
    }

    // 2) 网易云音乐（仅实际匹配到专辑时展示）
    const neteaseDirectUrl = item.netease_url || (item.netease_id ? `https://music.163.com/#/album?id=${item.netease_id}` : '');
    if (neteaseDirectUrl) {
      platformBlocks.push(
        buildBannerCard({
          cls: 'netease',
          href: neteaseDirectUrl,
          iconSvg: NETEASE_SVG,
          brand: '网易云音乐',
          ctaText: '在网易云音乐收听',
        })
      );
    }

    const streamingHubHtml = platformBlocks.length
      ? `
        <section class="release-streaming-section" aria-label="在线收听">
          <div class="release-streaming-head">
            <h3 class="release-streaming-title">在线收听</h3>
          </div>
          <div class="release-streaming-stack">
            ${platformBlocks.join('')}
          </div>
        </section>
      `
      : '';

    const fanReviews = Array.isArray(item.fan_reviews)
      ? item.fan_reviews
          .filter((r) => r && r.author && r.source !== '网易云音乐' && (r.content_zh || r.content))
          .slice(0, 2)
      : [];

    const fanReviewsHtml = fanReviews.length
      ? `
        <div class="aoty-review-list">
          ${fanReviews
            .map((rev) => {
              const handle = String(rev.author || '').trim().replace(/^@+/, '');
              const bodyText = String(rev.content_zh || rev.content || '').trim();
              const likes = Number(rev.likes) || 0;
              const likeLabel = formatCompactCount(likes);
              return `
                <article class="aoty-review-item">
                  <p class="aoty-review-body">
                    <span class="aoty-review-author">@${escapeHtml(handle)}：</span>${escapeHtml(bodyText)}
                  </p>
                  ${likeLabel ? `<div class="aoty-review-foot">♥ ${escapeHtml(likeLabel)}</div>` : ''}
                </article>
              `;
            })
            .join('')}
        </div>
      `
      : '';

    const communitySectionHtml = fanReviewsHtml
      ? `
        <section class="release-community-section" aria-label="网友短评">
          <div class="release-streaming-head">
            <h3 class="release-streaming-title">网友短评</h3>
          </div>
          ${fanReviewsHtml}
        </section>
      `
      : '';

    drawerBody.innerHTML = `
      <div class="drawer-article drawer-article--release ${state.largeFont ? 'font-lg' : ''}">
        <div class="release-detail-hero">
          ${coverHtml}
          <div class="release-detail-heading">
            <h2 class="drawer-title">${escapeHtml(primaryTitle)}</h2>
            <p class="release-detail-subline">${escapeHtml(formatReleaseSubline(item))}</p>
          </div>
        </div>
        ${metaCardHtml}
        ${tracklistHtml}
        ${streamingHubHtml}
        ${communitySectionHtml}
        ${commentsMountHtml}
      </div>
    `;
    mountCurrentDrawerComments(item, primaryTitle);
    drawerBody.scrollTop = 0;
    document.getElementById('drawerProgressBar').style.transform = 'scaleX(0)';
    updateBookmarkBtn();
    document.getElementById('prevArticleBtn').disabled = state.drawerIndex <= 0;
    document.getElementById('nextArticleBtn').disabled = state.drawerIndex >= state.drawerList.length - 1;
    return;
  }

  const primarySummary = mode === 'en' && item.summary_en ? item.summary_en : item.summary;

  const badges = [];

  const blocksHtml = renderContentBlocks(item);
  const fallbackBodyHtml = !blocksHtml && primarySummary
    ? `<div class="article-content"><p class="article-paragraph">${escapeHtml(primarySummary)}</p></div>`
    : '';

  const isReviewArticle = item.category === 'reviews' || item.category === 'review' || state.tab === 'reviews';
  const heroSection = !isReviewArticle && item.image
    ? `<figure class="article-figure drawer-hero-figure" style="margin:0">
         <img src="${escapeHtml(proxifyImageUrl(item.image, 720))}" referrerpolicy="no-referrer" alt="${escapeHtml(primaryTitle)}" onerror="this.parentElement.style.display='none'" class="drawer-hero-img" />
       </figure>`
    : '';

  const getRelatedItems = (cur, limit = 4) => {
    const curUrl = cur?.url || '';
    const pool = isReviewArticle
      ? [...(state.data.reviews || []), ...(state.data.news || [])]
      : [...(state.data.news || []), ...(state.data.reviews || [])];
    const curTags = new Set((Array.isArray(cur?.tags) ? cur.tags : []).map((t) => String(t).toLowerCase()));
    const curTokens = new Set(
      `${cur?.title_en || ''} ${cur?.title || ''} ${cur?.artist || ''}`
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
        .split(' ')
        .filter((w) => w.length >= 3)
    );
    const seen = new Set([curUrl]);
    const scored = [];
    for (const cand of pool) {
      if (!cand || !cand.url || seen.has(cand.url)) continue;
      seen.add(cand.url);
      let score = 0;
      if (cand.category === cur.category) score += 2;
      if (cand.source && cand.source === cur.source) score += 1;
      for (const t of Array.isArray(cand.tags) ? cand.tags : []) {
        if (curTags.has(String(t).toLowerCase())) score += 3;
      }
      const cWords = `${cand.title_en || ''} ${cand.title || ''} ${cand.artist || ''}`
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
        .split(' ');
      let hits = 0;
      for (const w of cWords) {
        if (w.length >= 3 && curTokens.has(w)) {
          hits += 1;
          if (hits >= 4) break;
        }
      }
      score += hits * 2;
      scored.push({ cand, score, ts: Date.parse(cand.published_at || '') || 0 });
    }
    scored.sort((a, b) => b.score - a.score || b.ts - a.ts);
    return scored.slice(0, limit).map((x) => x.cand);
  };

  const relatedItems = getRelatedItems(item, 4);
  const relatedHtml = relatedItems.length
    ? `
      <section class="drawer-related" aria-label="相关阅读推荐">
        <div class="drawer-related-head">
          <h3 class="drawer-related-title">相关阅读</h3>
        </div>
        <div class="drawer-related-list">
          ${relatedItems
            .map(
              (rel, rIdx) => `
            <button type="button" class="drawer-related-card" data-related-idx="${rIdx}">
              ${
                rel.image
                  ? `<span class="drawer-related-thumb"><img src="${escapeHtml(proxifyImageUrl(rel.image, 120))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.style.display='none'" /></span>`
                  : ''
              }
              <span class="drawer-related-body">
                <span class="drawer-related-card-title">${escapeHtml(rel.title || '')}</span>
                <span class="drawer-related-card-meta">${escapeHtml(rel.source || '')} · ${escapeHtml(formatRelative(rel.published_at))}</span>
              </span>
            </button>
          `
            )
            .join('')}
        </div>
      </section>
    `
    : '';

  drawerBody.innerHTML = `
    <div class="drawer-article ${state.largeFont ? 'font-lg' : ''}">
      ${heroSection}
      <div>
        <h2 class="drawer-title">${escapeHtml(primaryTitle)}</h2>
        ${secondaryTitle ? `<p class="drawer-title-en">${escapeHtml(secondaryTitle)}</p>` : ''}
        <div class="drawer-source-inline">信息来源 · ${escapeHtml(item.source || '原站')}</div>
      </div>
      ${badges.length ? `<div class="drawer-badges">${badges.join('')}</div>` : ''}
      ${blocksHtml || fallbackBodyHtml}
      ${relatedHtml}
      ${commentsMountHtml}
    </div>
  `;
  drawerBody.querySelectorAll('[data-related-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rIdx = Number(btn.dataset.relatedIdx);
      if (Number.isInteger(rIdx) && relatedItems[rIdx]) {
        openDrawerWithList(relatedItems, rIdx);
      }
    });
  });
  mountCurrentDrawerComments(item, primaryTitle);
  drawerBody.scrollTop = 0;
  document.getElementById('drawerProgressBar').style.transform = 'scaleX(0)';

  updateBookmarkBtn();
  document.getElementById('prevArticleBtn').disabled = state.drawerIndex <= 0;
  document.getElementById('nextArticleBtn').disabled = state.drawerIndex >= state.drawerList.length - 1;
}

let drawerHistoryPushed = false;

function openDrawerWithList(list, idx) {
  if (!Array.isArray(list) || idx < 0 || idx >= list.length) return;
  state.drawerList = list;
  state.drawerIndex = idx;
  const targetItem = list[idx];
  if (targetItem && targetItem._lite) {
    hydrateReleaseDetailIfNeeded(targetItem);
  }
  renderDrawerContent();
  const overlay = document.getElementById('drawerOverlay');
  const drawer = document.getElementById('detailDrawer');
  const wasOpen = drawer.classList.contains('is-open');
  overlay.classList.add('is-open');
  overlay.setAttribute('aria-hidden', 'false');
  overlay.style.opacity = '';
  drawer.classList.add('is-open');
  drawer.setAttribute('aria-hidden', 'false');
  drawer.removeAttribute('inert');
  drawer.style.transform = '';
  document.body.style.overflow = 'hidden';
  document.body.classList.add('is-drawer-open');
  if (!wasOpen) {
    try {
      history.pushState({ dopeDrawer: true }, '', window.location.href);
      drawerHistoryPushed = true;
    } catch {
      drawerHistoryPushed = false;
    }
  }
}

function closeDrawer(opts = {}) {
  const fromPopstate = Boolean(opts && opts.fromPopstate);
  const overlay = document.getElementById('drawerOverlay');
  const drawer = document.getElementById('detailDrawer');
  if (!drawer || !drawer.classList.contains('is-open')) return;
  overlay.classList.remove('is-open', 'is-swiping');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.opacity = '';
  drawer.classList.remove('is-open', 'is-swiping');
  drawer.setAttribute('aria-hidden', 'true');
  drawer.setAttribute('inert', '');
  drawer.style.transform = '';
  document.body.style.overflow = '';
  document.body.classList.remove('is-drawer-open');
  if (fromPopstate) {
    drawerHistoryPushed = false;
  } else if (drawerHistoryPushed) {
    drawerHistoryPushed = false;
    try {
      if (history.state && history.state.dopeDrawer) {
        history.back();
      }
    } catch {
      // ignore history errors
    }
  }
}

function initDrawerSwipeBack() {
  const drawer = document.getElementById('detailDrawer');
  const overlay = document.getElementById('drawerOverlay');
  if (!drawer || !overlay) return;

  let tracking = false;
  let lockedHorizontal = false;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let currentDx = 0;

  drawer.addEventListener(
    'touchstart',
    (e) => {
      if (!drawer.classList.contains('is-open') || e.touches.length !== 1) return;
      const t = e.touches[0];
      const target = e.target;
      const fromLeftEdge = t.clientX <= 28;
      if (!fromLeftEdge && target && target.closest && target.closest('input, textarea, select, iframe, .streaming-embed-box')) {
        return;
      }
      tracking = true;
      lockedHorizontal = false;
      startX = t.clientX;
      startY = t.clientY;
      startTime = Date.now();
      currentDx = 0;
    },
    { passive: true }
  );

  drawer.addEventListener(
    'touchmove',
    (e) => {
      if (!tracking || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (!lockedHorizontal) {
        if (dx > 10 && dx > Math.abs(dy) * 1.35) {
          lockedHorizontal = true;
          drawer.classList.add('is-swiping');
          overlay.classList.add('is-swiping');
        } else if (Math.abs(dy) > 10) {
          tracking = false;
          return;
        } else {
          return;
        }
      }

      if (lockedHorizontal) {
        e.preventDefault();
        currentDx = Math.max(0, dx);
        const width = Math.max(drawer.offsetWidth || 360, 1);
        const progress = Math.min(1, currentDx / width);
        drawer.style.transform = `translateX(${currentDx}px)`;
        overlay.style.opacity = String(Math.max(0, 1 - progress));
      }
    },
    { passive: false }
  );

  const finishSwipe = () => {
    if (!tracking) return;
    tracking = false;
    if (!lockedHorizontal) return;
    lockedHorizontal = false;

    const width = Math.max(drawer.offsetWidth || 360, 1);
    const elapsed = Math.max(Date.now() - startTime, 1);
    const velocity = currentDx / elapsed;
    const shouldClose = currentDx > Math.min(110, width * 0.28) || (currentDx > 45 && velocity > 0.45);

    drawer.classList.remove('is-swiping');
    overlay.classList.remove('is-swiping');

    if (shouldClose) {
      closeDrawer();
    } else {
      drawer.style.transform = '';
      overlay.style.opacity = '';
    }
    currentDx = 0;
  };

  drawer.addEventListener('touchend', finishSwipe, { passive: true });
  drawer.addEventListener('touchcancel', finishSwipe, { passive: true });
}

function updateBookmarkBtn() {
  const item = state.drawerList[state.drawerIndex];
  if (!item) return;
  const saved = state.bookmarks.includes(item.url);
  const btn = document.getElementById('drawerBookmark');
  btn.textContent = saved ? '★ 已收藏' : '☆ 收藏';
  btn.classList.toggle('is-active', saved);
}

function closeAllNavDropdowns({ dismissHover = false } = {}) {
  document.querySelectorAll('.nav-dropdown').forEach((dd) => {
    dd.classList.remove('is-open');
    if (dismissHover) dd.classList.add('is-dismissed');
    const trigger = dd.querySelector('.nav-dropdown-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
    if (document.activeElement && dd.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
  });
}

function switchTab(nextTab) {
  if (PAGE_MODE !== 'home') return;
  const normalizedTab = nextTab === 'releases' ? 'releases-new' : nextTab;
  state.tab = normalizedTab;
  state.source = '全部';
  state.tag = '全部';
  state.releaseGroup = 'all';
  state.visibleCount = PAGE_SIZE;
  state.releasesVisiblePages = 1;
  closeAllNavDropdowns({ dismissHover: true });
  const newHash = normalizedTab === 'home' ? '' : `#${normalizedTab}`;
  if (window.location.hash !== newHash) {
    history.replaceState(null, '', `${window.location.pathname}${newHash}`);
  }
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });

  if (USE_SAME_ORIGIN_IMG_PROXY) {
    const neededGroup = isReleasesTab(normalizedTab) ? getReleasesGroupForTab(normalizedTab) : 'all';
    const currentQ = String(state.search || '').trim();
    const shouldReloadReleases =
      isReleasesTab(normalizedTab)
        ? state.releasesLoadedGroup !== neededGroup || state.releasesQuery !== currentQ
        : state.releasesLoadedGroup !== 'all' || state.releasesQuery !== '';
    if (shouldReloadReleases) {
      loadReleasesPage({
        page: 1,
        size: RELEASES_PAGE_SIZE,
        group: neededGroup,
        q: isReleasesTab(normalizedTab) ? currentQ : '',
      }).then(() => {
        applyCmsOverlay();
        render();
      });
    }
  }
}

function resetFilters() {
  state.source = '全部';
  state.tag = '全部';
  state.releaseGroup = 'all';
  state.onlyBookmarked = false;
  state.onlyWithMedia = false;
  state.search = '';
  state.visibleCount = PAGE_SIZE;
  state.releasesVisiblePages = 1;
  const searchEl = document.getElementById('searchInput');
  if (searchEl) searchEl.value = '';
  closeAllNavDropdowns();
  render();
  if (isReleasesTab()) {
    scheduleReleasesServerSearch();
  }
}

function syncTabFromHash() {
  if (PAGE_MODE !== 'home') return;
  const h = (window.location.hash || '').replace(/^#/, '');
  if (h === 'releases-new' || h === 'releases') {
    state.tab = 'releases-new';
  } else if (h === 'releases-classic') {
    state.tab = 'releases-classic';
  } else if (h === 'reviews') {
    state.tab = 'reviews';
  } else {
    state.tab = 'home';
  }
}

/* ==================================================
   EVENT BINDINGS
   ================================================== */
document.querySelectorAll('.nav-link[data-tab], .nav-dropdown-item[data-tab]').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllNavDropdowns({ dismissHover: true });
    switchTab(btn.dataset.tab);
  });
});

document.querySelectorAll('.nav-dropdown').forEach((dropdown) => {
  const trigger = dropdown.querySelector('.nav-dropdown-trigger');
  if (!trigger) return;
  dropdown.addEventListener('mouseleave', () => {
    dropdown.classList.remove('is-dismissed');
  });
  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropdown.classList.remove('is-dismissed');
    const willOpen = !dropdown.classList.contains('is-open');
    closeAllNavDropdowns();
    if (willOpen) {
      dropdown.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
    }
  });
});

document.getElementById('sourceFilterTrigger')?.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  const dd = document.getElementById('sourceFilterDropdown');
  if (!dd) return;
  const willOpen = !dd.classList.contains('is-open');
  closeAllNavDropdowns();
  dd.classList.toggle('is-open', willOpen);
  e.currentTarget.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.nav-dropdown')) {
    closeAllNavDropdowns();
  }
  if (!e.target.closest('#sourceFilterDropdown')) {
    closeSourceDropdown();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeAllNavDropdowns();
    closeSourceDropdown();
  }
});

const brandReset = document.getElementById('brandReset');
if (brandReset && PAGE_MODE === 'home') {
  brandReset.addEventListener('click', (e) => {
    e.preventDefault();
    switchTab('home');
    resetFilters();
  });
}

document.getElementById('goReviewsBtn')?.addEventListener('click', () => switchTab('reviews'));
document.getElementById('goReleasesBtn')?.addEventListener('click', () => switchTab('releases-new'));
document.getElementById('resetFiltersBtn')?.addEventListener('click', resetFilters);

document.getElementById('onlyMediaBtn')?.addEventListener('click', () => {
  state.onlyWithMedia = !state.onlyWithMedia;
  state.visibleCount = PAGE_SIZE;
  render();
});

let releasesSearchTimer = null;
function scheduleReleasesServerSearch() {
  if (!USE_SAME_ORIGIN_IMG_PROXY || !isReleasesTab()) return;
  if (releasesSearchTimer) clearTimeout(releasesSearchTimer);
  releasesSearchTimer = setTimeout(async () => {
    state.releasesVisiblePages = 1;
    await loadReleasesPage({
      page: 1,
      size: RELEASES_PAGE_SIZE,
      group: getReleasesGroupForTab(),
      q: state.search,
    });
    applyCmsOverlay();
    render();
  }, 240);
}

document.getElementById('searchInput')?.addEventListener('input', (e) => {
  state.search = e.target.value;
  state.visibleCount = PAGE_SIZE;
  state.releasesVisiblePages = 1;
  render();
  scheduleReleasesServerSearch();
});

document.getElementById('searchClear')?.addEventListener('click', () => {
  state.search = '';
  const el = document.getElementById('searchInput');
  if (el) {
    el.value = '';
    el.focus();
  }
  state.visibleCount = PAGE_SIZE;
  state.releasesVisiblePages = 1;
  render();
  scheduleReleasesServerSearch();
});

document.getElementById('sortSelect')?.addEventListener('change', (e) => {
  state.sort = e.target.value;
  state.visibleCount = PAGE_SIZE;
  render();
});

document.getElementById('loadMoreBtn')?.addEventListener('click', async () => {
  if (isReleasesTab()) {
    state.releasesVisiblePages += 1;
    const neededCount = state.releasesVisiblePages * RELEASES_PAGE_SIZE;
    const currentBuffered = filterList(state.data.releases || []).length;
    if (USE_SAME_ORIGIN_IMG_PROXY && state.releasesHasMore && currentBuffered < neededCount) {
      if (state.releasesLoadingMore) return;
      state.releasesLoadingMore = true;
      render();
      try {
        await loadReleasesPage({
          page: state.releasesPage + 1,
          size: RELEASES_PAGE_SIZE,
          group: getReleasesGroupForTab(),
          q: state.releasesQuery || state.search,
          append: true,
        });
        applyCmsOverlay();
      } finally {
        state.releasesLoadingMore = false;
        render();
      }
      return;
    }
    render();
    return;
  }
  state.visibleCount += PAGE_SIZE;
  render();
});

document.getElementById('bookmarkFilterBtn')?.addEventListener('click', () => {
  state.onlyBookmarked = !state.onlyBookmarked;
  state.visibleCount = PAGE_SIZE;
  render();
});

document.getElementById('reloadBtn')?.addEventListener('click', () => loadAllData({ force: true }));
document.getElementById('closeDrawer')?.addEventListener('click', () => closeDrawer());
document.getElementById('drawerOverlay')?.addEventListener('click', () => closeDrawer());

document.getElementById('drawerBody')?.addEventListener('scroll', (e) => {
  const el = e.currentTarget;
  const max = el.scrollHeight - el.clientHeight;
  const ratio = max > 0 ? Math.min(1, el.scrollTop / max) : 0;
  document.getElementById('drawerProgressBar').style.transform = `scaleX(${ratio})`;
});

document.querySelectorAll('#langSwitch .lang-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.langMode = btn.dataset.lang;
    localStorage.setItem('raphunt_lang', state.langMode);
    renderDrawerContent();
  });
});

document.getElementById('fontSizeToggle')?.addEventListener('click', () => {
  state.largeFont = !state.largeFont;
  localStorage.setItem('raphunt_font_lg', state.largeFont ? '1' : '0');
  document.getElementById('fontSizeToggle').classList.toggle('is-active', state.largeFont);
  renderDrawerContent();
});

document.getElementById('prevArticleBtn')?.addEventListener('click', () => {
  if (state.drawerIndex > 0) openDrawerWithList(state.drawerList, state.drawerIndex - 1);
});

document.getElementById('nextArticleBtn')?.addEventListener('click', () => {
  if (state.drawerIndex < state.drawerList.length - 1) {
    openDrawerWithList(state.drawerList, state.drawerIndex + 1);
  }
});

document.getElementById('drawerBookmark')?.addEventListener('click', () => {
  const item = state.drawerList[state.drawerIndex];
  if (!item) return;
  const u = item.url;
  state.bookmarks = state.bookmarks.includes(u)
    ? state.bookmarks.filter((x) => x !== u)
    : [...state.bookmarks, u];
  localStorage.setItem('raphunt_bookmarks', JSON.stringify(state.bookmarks));
  updateBookmarkBtn();
  render();
});

document.getElementById('themeToggle')?.addEventListener('click', () => {
  const isDark = document.documentElement.classList.toggle('dark');
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  localStorage.setItem('raphunt_theme', isDark ? 'dark' : 'light');
  document.getElementById('themeToggle').textContent = isDark ? '☀' : '◐';
});

document.querySelectorAll('[data-slush-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.slushTab;
    if (target) switchTab(target);
  });
});

document.querySelectorAll('[data-slush-radio]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.getElementById('radioToggleBtn')?.click();
  });
});

window.addEventListener('hashchange', () => {
  if (PAGE_MODE === 'home') {
    syncTabFromHash();
    state.source = '全部';
    state.tag = '全部';
    state.visibleCount = PAGE_SIZE;
    state.releasesVisiblePages = 1;
    closeAllNavDropdowns();
    render();
    if (USE_SAME_ORIGIN_IMG_PROXY) {
      const neededGroup = isReleasesTab() ? getReleasesGroupForTab() : 'all';
      if (state.releasesLoadedGroup !== neededGroup) {
        loadReleasesPage({
          page: 1,
          size: RELEASES_PAGE_SIZE,
          group: neededGroup,
          q: isReleasesTab() ? state.search : '',
        }).then(() => {
          applyCmsOverlay();
          render();
        });
      }
    }
  }
});

window.addEventListener('popstate', () => {
  if (document.getElementById('detailDrawer')?.classList.contains('is-open')) {
    closeDrawer({ fromPopstate: true });
  }
});

const refreshOpenDrawerComments = () => {
  const drawerOpen = document.getElementById('detailDrawer')?.classList.contains('is-open');
  if (!drawerOpen) return;
  const item = state.drawerList[state.drawerIndex];
  if (!item) return;
  const title = isReleaseItem(item) ? formatReleaseDisplayTitle(item) : item.title;
  mountCurrentDrawerComments(item, title);
};
window.addEventListener('dopeauth:ready', refreshOpenDrawerComments);
window.addEventListener('dopeauth:change', refreshOpenDrawerComments);
window.addEventListener('dopecms:ready', (e) => {
  const items = e?.detail?.items;
  if (Array.isArray(items)) {
    state.cmsItems = items;
    applyCmsOverlay();
    render();
  }
});

document.addEventListener('keydown', (e) => {
  const modalOpen =
    document.getElementById('adminModal')?.classList.contains('is-open') ||
    document.getElementById('authModal')?.classList.contains('is-open');
  if (modalOpen) return;

  const activeTag = document.activeElement?.tagName || '';
  const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT' || Boolean(document.activeElement?.isContentEditable);
  const drawerOpen = document.getElementById('detailDrawer')?.classList.contains('is-open');

  if (e.key === 'Escape' && drawerOpen) {
    closeDrawer();
    return;
  }
  if (isTyping) return;

  if (drawerOpen && e.key === 'ArrowLeft' && state.drawerIndex > 0) {
    openDrawerWithList(state.drawerList, state.drawerIndex - 1);
    return;
  }
  if (drawerOpen && e.key === 'ArrowRight' && state.drawerIndex < state.drawerList.length - 1) {
    openDrawerWithList(state.drawerList, state.drawerIndex + 1);
    return;
  }
  if (e.key === '/' && !drawerOpen) {
    e.preventDefault();
    document.getElementById('searchInput')?.focus();
  }
});

// Init saved theme & font preference
if (localStorage.getItem('raphunt_theme') === 'dark') {
  document.documentElement.classList.add('dark');
  document.documentElement.dataset.theme = 'dark';
  const tBtn = document.getElementById('themeToggle');
  if (tBtn) tBtn.textContent = '☀';
} else {
  document.documentElement.dataset.theme = 'light';
}
if (state.largeFont) {
  document.getElementById('fontSizeToggle')?.classList.add('is-active');
}

initDrawerSwipeBack();
syncTabFromHash();
loadAllData();

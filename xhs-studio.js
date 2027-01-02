/* ==========================================
   DopeMusicCN · 小红书笔记工坊 (3:4 HD 图文 + 自定义模板引擎 + 合规文案生成器)
   - 导出 1080×1440 (3:4) 封面图 + 详情干货卡 PNG（零跨域污染）
   - 4 套内置预设：黑胶杂志 / 极简白墙 / 街头海报 / 上文下图
   - 方案C 全功能自定义模板：
     * 可视化参数：版式 / 配色 / 渐变 / 字号 / 对齐 / 圆角 / 构图焦点 / 遮罩 / 品牌与页脚
     * 自定义 PNG 图层：上传 1080×1440 背景底图、透明装饰边框/水印层、本地替换封面图
     * 我的模板库：IndexedDB 持久化保存 + 随时套用/覆盖/删除 + JSON 模板包导入导出
   - 自动生成 ≤20 字标题、分段正文、话题标签 + 小红书导流词实时体检
   ========================================== */

const CARD_W = 1080;
const CARD_H = 1440;
const IDB_NAME = 'dopemusiccn_xhs_studio_v1';
const IDB_STORE = 'custom_templates';
const LS_FALLBACK_KEY = 'dopemusiccn_xhs_custom_templates_v1';

const CHANNEL_META = {
  news: { label: '官方资讯', kicker: 'HIP-HOP NEWS · 每日速递', emoji: '💥', prefix: '说唱头条' },
  flash: { label: '实时X', kicker: 'LIVE X · 街头快讯', emoji: '⚡', prefix: '实时快讯' },
  releases: { label: '音乐分享', kicker: 'NEW DROP · 新专速递', emoji: '🔥', prefix: '新专速递' },
  reviews: { label: '乐评解析', kicker: 'ALBUM REVIEW · 深度乐评', emoji: '💿', prefix: '乐评解析' },
  concerts: { label: '演出信息', kicker: 'LIVE TOUR · 演出日历', emoji: '🎤', prefix: '演出情报' },
};

const LAYOUT_OPTIONS = [
  { id: 'card', label: '杂志卡片' },
  { id: 'gallery', label: '留白画廊' },
  { id: 'poster', label: '满幅海报' },
  { id: 'text_top', label: '上文下图' },
];

const FONT_OPTIONS = [
  {
    id: 'sans',
    label: '现代黑体（默认）',
    family: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  },
  {
    id: 'serif',
    label: '杂志宋体（高级感）',
    family: '"Newsreader", "Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif',
  },
  {
    id: 'poster',
    label: '街头粗黑（海报感）',
    family: '"Outfit", "PingFang SC", "Heiti SC", "Microsoft YaHei", "Arial Black", sans-serif',
  },
  {
    id: 'kai',
    label: '文艺楷体（叙事感）',
    family: '"Kaiti SC", "STKaiti", "KaiTi", "BiauKai", "FangSong", "Noto Serif CJK SC", serif',
  },
  {
    id: 'round',
    label: '圆润手账（小红书风）',
    family: '"Yuanti SC", "STYuanti", "Hiragino Maru Gothic ProN", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  {
    id: 'mono',
    label: '潮流等宽（机能杂志）',
    family: '"IBM Plex Mono", ui-monospace, "SFMono-Regular", Menlo, "PingFang SC", "Microsoft YaHei", monospace',
  },
];

const TITLE_WEIGHT_OPTIONS = [
  { value: 600, label: '适中' },
  { value: 700, label: '加粗' },
  { value: 800, label: '粗黑' },
  { value: 900, label: '特粗' },
];

const DEFAULT_STYLE = {
  layout: 'card',
  bgColor: '#111016',
  bgColor2: '#23132e',
  useGradientBg: true,
  textColor: '#ffffff',
  subColor: '#d0cadb',
  accentColor: '#df1d78',
  accentColor2: '#ff8a1e',
  titleFont: 'sans',
  bodyFont: 'sans',
  titleWeight: 800,
  titleSize: 48,
  subSize: 27,
  lineHeight: 1.5,
  customFontName: '',
  customFontDataUrl: '',
  textAlign: 'left',
  imgRadius: 28,
  imgFocusY: 24,
  scrimOpacity: 78,
  showLogo: true,
  showBadge: true,
  brandName: 'DopeMusicCN',
  kickerOverride: '',
  footerLeftOverride: '',
  footerRight: '右滑看详情 →',
  detailFooterRight: '搜 DopeMusicCN 看更多',
  customBgDataUrl: '',
  customBgOpacity: 100,
  customFrameDataUrl: '',
  customFrameOpacity: 100,
  frameScope: 'both', // 'both' | 'cover' | 'detail'
};

const BUILTIN_TEMPLATES = [
  {
    id: 'vinyl',
    name: '黑胶杂志',
    desc: '深色唱片质感 · 强对比',
    builtin: true,
    style: {
      ...DEFAULT_STYLE,
      layout: 'card',
      bgColor: '#111016',
      bgColor2: '#251332',
      useGradientBg: true,
      textColor: '#ffffff',
      subColor: '#d0cadb',
      accentColor: '#742bf0',
      accentColor2: '#ff8a1e',
      titleFont: 'sans',
      bodyFont: 'sans',
      titleWeight: 800,
      titleSize: 48,
      subSize: 27,
      imgRadius: 28,
    },
  },
  {
    id: 'gallery',
    name: '极简白墙',
    desc: '纯白画廊风 · 高收藏感',
    builtin: true,
    style: {
      ...DEFAULT_STYLE,
      layout: 'gallery',
      bgColor: '#ffffff',
      bgColor2: '#f6f4fa',
      useGradientBg: false,
      textColor: '#0f0d14',
      subColor: '#595566',
      accentColor: '#4d49fc',
      accentColor2: '#d9254f',
      titleFont: 'serif',
      bodyFont: 'sans',
      titleWeight: 700,
      titleSize: 48,
      subSize: 27,
      imgRadius: 26,
    },
  },
  {
    id: 'poster',
    name: '街头海报',
    desc: '满幅大图封面 · 强冲击',
    builtin: true,
    style: {
      ...DEFAULT_STYLE,
      layout: 'poster',
      bgColor: '#0a090e',
      bgColor2: '#1d1428',
      useGradientBg: true,
      textColor: '#ffffff',
      subColor: '#e4dfee',
      accentColor: '#df1d78',
      accentColor2: '#ff8a1e',
      titleFont: 'poster',
      bodyFont: 'sans',
      titleWeight: 900,
      titleSize: 54,
      subSize: 28,
      imgRadius: 0,
      scrimOpacity: 82,
    },
  },
  {
    id: 'editorial',
    name: '上文下图',
    desc: '杂志刊头排版 · 标题吸睛',
    builtin: true,
    style: {
      ...DEFAULT_STYLE,
      layout: 'text_top',
      bgColor: '#f7f4ee',
      bgColor2: '#efe9dd',
      useGradientBg: true,
      textColor: '#141218',
      subColor: '#5a554c',
      accentColor: '#d9254f',
      accentColor2: '#ff7a1a',
      titleFont: 'serif',
      bodyFont: 'sans',
      titleWeight: 800,
      titleSize: 50,
      subSize: 27,
      imgRadius: 24,
    },
  },
];

const RISK_PATTERNS = [
  { re: /https?:\/\/\S+/gi, label: '外部网址 (http/https)' },
  { re: /\b[a-z0-9-]+\.(?:com|cn|net|org|io|run|app|xyz)\b/gi, label: '域名后缀' },
  { re: /微信|加\s*v|vx|v信|wx号|公众号/gi, label: '站外联系方式词' },
  { re: /二维码|扫码|戳链接|点链接|复制链接|外链|主页链接/gi, label: '站外导流引导词' },
  { re: /私信领|私信发|私信获取|踢我发/gi, label: '私信导流高危词' },
];

const imageCache = new Map();
const loadedCustomFontMap = new Map();
let brandLogoPromise = null;

function isValidFontId(id, hasCustom) {
  if (id === 'custom' && hasCustom) return true;
  return FONT_OPTIONS.some((o) => o.id === id);
}

function normalizeStyle(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const merged = { ...DEFAULT_STYLE, ...src };
  merged.layout = LAYOUT_OPTIONS.some((o) => o.id === merged.layout) ? merged.layout : 'card';
  const hasCustomFont = Boolean(merged.customFontDataUrl);
  merged.titleFont = isValidFontId(merged.titleFont, hasCustomFont) ? merged.titleFont : 'sans';
  merged.bodyFont = isValidFontId(merged.bodyFont, hasCustomFont) ? merged.bodyFont : 'sans';
  merged.titleWeight = TITLE_WEIGHT_OPTIONS.some((o) => o.value === Number(merged.titleWeight))
    ? Number(merged.titleWeight)
    : 800;
  merged.titleSize = clampNum(merged.titleSize, 28, 84, 48);
  merged.subSize = clampNum(merged.subSize, 18, 46, 27);
  const lh = Number(merged.lineHeight);
  merged.lineHeight = Number.isFinite(lh) ? Math.max(1.2, Math.min(2.0, Math.round(lh * 20) / 20)) : 1.5;
  merged.customFontName = String(merged.customFontName || '').slice(0, 32);
  merged.customFontDataUrl = String(merged.customFontDataUrl || '');
  merged.imgRadius = clampNum(merged.imgRadius, 0, 56, 28);
  merged.imgFocusY = clampNum(merged.imgFocusY, 0, 100, 24);
  merged.scrimOpacity = clampNum(merged.scrimOpacity, 0, 95, 78);
  merged.customBgOpacity = clampNum(merged.customBgOpacity, 10, 100, 100);
  merged.customFrameOpacity = clampNum(merged.customFrameOpacity, 10, 100, 100);
  merged.textAlign = merged.textAlign === 'center' ? 'center' : 'left';
  merged.frameScope = ['both', 'cover', 'detail'].includes(merged.frameScope) ? merged.frameScope : 'both';
  merged.useGradientBg = Boolean(merged.useGradientBg);
  merged.showLogo = merged.showLogo !== false;
  merged.showBadge = merged.showBadge !== false;
  return merged;
}

function getCustomFontFamilyKey(dataUrl) {
  if (!dataUrl) return '';
  if (loadedCustomFontMap.has(dataUrl)) return loadedCustomFontMap.get(dataUrl).family;
  return '';
}

async function ensureCustomFontLoaded(style) {
  const dataUrl = String(style?.customFontDataUrl || '');
  if (!dataUrl || typeof FontFace === 'undefined') return '';
  if (loadedCustomFontMap.has(dataUrl)) {
    const entry = loadedCustomFontMap.get(dataUrl);
    await entry.promise;
    return entry.family;
  }
  const family = `XhsCustomFont_${loadedCustomFontMap.size + 1}`;
  const promise = (async () => {
    try {
      const ff = new FontFace(family, `url(${dataUrl})`);
      const loaded = await ff.load();
      document.fonts.add(loaded);
      return family;
    } catch {
      return '';
    }
  })();
  loadedCustomFontMap.set(dataUrl, { family, promise });
  return await promise;
}

function resolveFontFamily(fontId, style) {
  if (fontId === 'custom' && style?.customFontDataUrl) {
    const key = getCustomFontFamilyKey(style.customFontDataUrl);
    if (key) {
      return `"${key}", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
    }
  }
  const found = FONT_OPTIONS.find((o) => o.id === fontId);
  return found ? found.family : FONT_OPTIONS[0].family;
}

function readUploadedFontAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fname = String(file?.name || '');
    if (!file || !/\.(ttf|otf|woff2?|ttc)$/i.test(fname)) {
      reject(new Error('仅支持 .ttf / .otf / .woff / .woff2 字体文件'));
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      reject(new Error('字体文件请控制在 12MB 以内'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('字体文件读取失败'));
    reader.onload = () => {
      const cleanName = fname.replace(/\.[^.]+$/, '').slice(0, 28) || '自定义字体';
      resolve({ name: cleanName, dataUrl: String(reader.result || '') });
    };
    reader.readAsDataURL(file);
  });
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function hexToRgb(hex) {
  const clean = String(hex || '').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return { r: 17, g: 16, b: 22 };
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

function isLightHex(hex) {
  const { r, g, b } = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum >= 0.56;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripUrlsAndRiskText(text) {
  let s = String(text || '');
  s = s.replace(/https?:\/\/\S+/gi, '');
  s = s.replace(/\b[a-z0-9-]+\.(?:com|cn|net|org|io|run|app|xyz)\b/gi, '');
  s = s.replace(/点击链接[^\n。！？]*/gi, '');
  s = s.replace(/(?:微信|加\s*v|vx|v信|二维码|扫码|戳链接|点链接|复制链接|外链|主页链接|私信领|私信发|私信获取)/gi, '');
  s = s.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

function detectComplianceRisks(text) {
  const hits = [];
  const src = String(text || '');
  for (const rule of RISK_PATTERNS) {
    rule.re.lastIndex = 0;
    const m = src.match(rule.re);
    if (m && m.length) {
      hits.push({ label: rule.label, samples: Array.from(new Set(m)).slice(0, 3) });
    }
  }
  return hits;
}

/* ==========================================
   INDEXEDDB STORAGE FOR CUSTOM TEMPLATES
   ========================================== */
function openTemplatesDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IDB open failed'));
  });
}

async function idbLoadAllTemplates() {
  try {
    const db = await openTemplatesDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => {
        const list = (req.result || [])
          .filter((x) => x && x.id && x.name && x.style)
          .map((x) => ({
            id: String(x.id),
            name: String(x.name).slice(0, 24),
            builtin: false,
            updatedAt: Number(x.updatedAt) || 0,
            style: normalizeStyle(x.style),
          }))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_FALLBACK_KEY) || '[]');
      return Array.isArray(raw)
        ? raw.map((x) => ({ ...x, builtin: false, style: normalizeStyle(x.style) }))
        : [];
    } catch {
      return [];
    }
  }
}

async function idbPutTemplate(tpl) {
  const clean = {
    id: String(tpl.id),
    name: String(tpl.name).trim().slice(0, 24) || '自定义模板',
    builtin: false,
    updatedAt: Date.now(),
    style: normalizeStyle(tpl.style),
  };
  try {
    const db = await openTemplatesDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(clean);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try {
      const cur = await idbLoadAllTemplates();
      const next = [clean, ...cur.filter((x) => x.id !== clean.id)];
      localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota fallback error
    }
  }
  return clean;
}

async function idbDeleteTemplate(id) {
  try {
    const db = await openTemplatesDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try {
      const cur = await idbLoadAllTemplates();
      localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(cur.filter((x) => x.id !== id)));
    } catch {
      // Ignore
    }
  }
}

/* ==========================================
   IMAGE LOADING & FILE UPLOAD HELPERS
   ========================================== */
function loadLocalLogo() {
  if (!brandLogoPromise) {
    brandLogoPromise = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = './assets/logo.png';
    });
  }
  return brandLogoPromise;
}

function loadCoverImage(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return Promise.resolve(null);
  if (imageCache.has(url)) return imageCache.get(url);

  const p = new Promise((resolve) => {
    const img = new Image();
    if (!url.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve(img);
      else resolve(null);
    };
    img.onerror = () => resolve(null);
    if (/^https?:\/\//i.test(url)) {
      img.src = `/api/img?url=${encodeURIComponent(url)}`;
    } else {
      img.src = url;
    }
  });
  // Keep data: URL cache bounded
  if (!url.startsWith('data:') || imageCache.size < 40) {
    imageCache.set(url, p);
  }
  return p;
}

function readUploadedImageAsDataUrl(file, { preserveAlpha = false, maxEdge = 1600 } = {}) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(png|jpeg|jpg|webp)$/i.test(file.type || '')) {
      reject(new Error('仅支持 PNG / JPG / WebP 格式图片'));
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      reject(new Error('单张图片请控制在 15MB 以内'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.onload = () => {
      const rawDataUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => reject(new Error('无法解析该图片文件'));
      img.onload = () => {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        // If already reasonable size and PNG alpha needed, keep crisp original or scale down proportionally
        if (w <= maxEdge && h <= maxEdge && (preserveAlpha || file.size <= 1.2 * 1024 * 1024)) {
          resolve(rawDataUrl);
          return;
        }
        const scale = Math.min(1, maxEdge / Math.max(w, h));
        const nw = Math.max(1, Math.round(w * scale));
        const nh = Math.max(1, Math.round(h * scale));
        const c = document.createElement('canvas');
        c.width = nw;
        c.height = nh;
        const cx = c.getContext('2d');
        cx.drawImage(img, 0, 0, nw, nh);
        resolve(preserveAlpha ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.9));
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/* ==========================================
   COPY & DRAFT GENERATOR (PRESERVED)
   ========================================== */
function isSingleSlideChannel(channel) {
  return channel === 'news';
}

function extractBodyParagraphs(item) {
  const out = [];
  if (Array.isArray(item.content_blocks)) {
    for (const b of item.content_blocks) {
      if (b && b.type === 'text' && b.content) {
        const clean = stripUrlsAndRiskText(b.content);
        if (clean.length >= 8) out.push(clean);
      }
    }
  }
  if (!out.length && Array.isArray(item.detail_blocks)) {
    for (const b of item.detail_blocks) {
      if (b && b.type === 'text' && b.content) {
        const clean = stripUrlsAndRiskText(b.content);
        if (clean.length >= 8) out.push(clean);
      }
    }
  }
  if (!out.length && item.bodyText) {
    const parts = String(item.bodyText)
      .split(/\n{2,}|\n/)
      .map((s) => stripUrlsAndRiskText(s))
      .filter((s) => s.length >= 8);
    out.push(...parts);
  }
  if (!out.length && item.notes) {
    const clean = stripUrlsAndRiskText(item.notes);
    if (clean) out.push(clean);
  }
  if (!out.length && item.summary) {
    const clean = stripUrlsAndRiskText(item.summary);
    if (clean) out.push(clean);
  }
  return out;
}

function formatBadgeDate(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) {
    return `${m[1]}.${m[2].padStart(2, '0')}.${m[3].padStart(2, '0')}`;
  }
  return 'NEWS';
}

function buildXhsDraftFromItem(item, channel) {
  const meta = CHANNEL_META[channel] || CHANNEL_META.news;
  const rawTitle = stripUrlsAndRiskText(item.title || '');
  const rawSummary = stripUrlsAndRiskText(item.summary || item.subtitle || '');
  const paragraphs = extractBodyParagraphs(item);
  const artist = String(item.artist || '').trim();
  const source = String(item.source || '').trim();
  const publishedDate = formatBadgeDate(item.published_at || item.date);

  // 1) Compact ≤20-char Xiaohongshu hook title
  let shortCore = rawTitle
    .replace(/^(?:乐评|专访|快讯|深度)[：:\s]+/, '')
    .replace(/\s*\([^)]{10,}\)\s*/g, ' ')
    .trim();
  if (shortCore.length > 15) {
    shortCore = shortCore.slice(0, 15).replace(/[，,、；;：:\-–—\s]+$/, '') + '…';
  }
  let xhsTitle = `${meta.emoji}${meta.prefix}｜${shortCore}`;
  if (xhsTitle.length > 20) {
    xhsTitle = `${meta.emoji}${rawTitle.slice(0, 18)}`;
  }

  // 2) Card display headline & kicker
  const cardHeadline = rawTitle || 'DopeMusicCN 说唱精选';
  let cardSub = rawSummary;
  let detailLines = [];
  let detailHeading = '核心速览';

  if (channel === 'releases') {
    const rd = item.release_details || {};
    const region = String(item.artist_region || '').toUpperCase();
    const regionLabel = { US: '美国', UK: '英国', CA: '加拿大', CN: '中国' }[region] || '精选';
    const yearStr = rd.year || String(item.published_at || '').slice(0, 4) || '2026';
    const rtype = item.release_type || 'Album';
    cardSub = `${regionLabel}说唱 · ${rtype} · ${yearStr}${artist ? ` · ${artist}` : ''}`;
    detailHeading = '专辑曲目与亮点';
    const tracks = (item.tracklist || [])
      .filter((t) => t && t.type === 'track' && t.text)
      .map((t) => t.text.trim())
      .slice(0, 10);
    if (tracks.length) {
      detailLines = tracks;
    } else {
      detailLines = [
        `主唱艺人：${artist || rawTitle.split(' - ')[0] || '说唱歌手'}`,
        `发行年份：${yearStr} 年 · 类型：${rtype}`,
        `所属地区：${regionLabel} Hip-Hop`,
        '更多完整曲目、乐迷短评与流媒体试听入口，欢迎搜索 DopeMusicCN 查看。',
      ];
    }
  } else if (channel === 'concerts') {
    const dateStr = item.date || String(item.published_at || '').slice(0, 10);
    const cityStr = item.city || '';
    const venueStr = item.venue || '';
    cardSub = [dateStr, cityStr, venueStr].filter(Boolean).join(' · ') || rawSummary;
    detailHeading = '演出信息卡';
    detailLines = [
      artist ? `🎤 演出艺人：${artist}` : '',
      dateStr ? `📅 演出日期：${dateStr}${item.end_date && item.end_date !== dateStr ? ` 至 ${item.end_date}` : ''}${item.time ? ` ${item.time}` : ''}` : '',
      cityStr ? `📍 演出城市：${item.country_label ? `${item.country_label} · ` : ''}${cityStr}` : '',
      venueStr ? `🏟 演出场馆：${venueStr}` : '',
      item.price_range ? `🎫 票价参考：${item.price_range}` : '',
      ...paragraphs.slice(0, 2),
    ].filter(Boolean);
  } else if (channel === 'news') {
    detailHeading = '新闻详情';
    if (!cardSub && paragraphs.length) {
      cardSub = paragraphs[0].slice(0, 96);
    }
    const mergedNewsParas = [];
    const seenPrefix = new Set();
    const pushPara = (txt) => {
      const clean = String(txt || '').trim();
      if (!clean) return;
      const sig = clean.slice(0, 26);
      if (seenPrefix.has(sig)) return;
      seenPrefix.add(sig);
      mergedNewsParas.push(clean.length > 220 ? `${clean.slice(0, 218)}…` : clean);
    };
    if (rawSummary) pushPara(rawSummary);
    for (const p of paragraphs) {
      if (mergedNewsParas.length >= 4) break;
      pushPara(p);
    }
    detailLines = mergedNewsParas.length ? mergedNewsParas : [cardHeadline];
  } else {
    detailHeading = channel === 'reviews' ? '乐评核心观点' : '快讯详情';
    if (!cardSub && paragraphs.length) {
      cardSub = paragraphs[0].slice(0, 88);
    }
    detailLines = paragraphs.length
      ? paragraphs.slice(0, 4).map((p) => (p.length > 130 ? `${p.slice(0, 128)}…` : p))
      : [cardSub || cardHeadline];
  }

  // 3) Xiaohongshu Body Copy (clean, emoji-structured, zero external URLs)
  const bodyParts = [];
  if (channel === 'releases') {
    const tracks = (item.tracklist || [])
      .filter((t) => t && t.type === 'track' && t.text)
      .map((t) => t.text.trim())
      .slice(0, 6);
    bodyParts.push(`💿 今日说唱新专推荐：${cardHeadline}`);
    bodyParts.push(`📌 ${cardSub}`);
    if (tracks.length) {
      bodyParts.push(`🎧 精选曲目抢先看：\n${tracks.map((t) => `· ${t}`).join('\n')}`);
    }
    bodyParts.push('💬 这张新专你最循环哪一首？来评论区聊聊你的听感👇');
  } else if (channel === 'concerts') {
    bodyParts.push(`🎤 近期说唱演出情报：${cardHeadline}`);
    bodyParts.push(detailLines.slice(0, 4).join('\n'));
    if (rawSummary) bodyParts.push(`✨ 演出看点：${rawSummary}`);
    bodyParts.push('💬 有计划冲这场现场的吗？评论区找搭子👇');
  } else {
    bodyParts.push(`${meta.emoji} ${cardHeadline}`);
    if (rawSummary) bodyParts.push(rawSummary);
    const extra = paragraphs.filter((p) => p !== rawSummary).slice(0, 2);
    for (const p of extra) {
      bodyParts.push(`▪️ ${p.length > 160 ? `${p.slice(0, 158)}…` : p}`);
    }
    if (source) bodyParts.push(`🗞 资讯来源：${source}（DopeMusicCN 中文整理）`);
    bodyParts.push(
      channel === 'reviews'
        ? '💬 你给这张专辑打几分？欢迎在评论区聊聊你的看法👇'
        : '💬 你怎么看这件事？评论区说说你的想法👇'
    );
  }
  bodyParts.push('—\n关注 DopeMusicCN，每日追踪全球 Hip-Hop 资讯、新专、乐评与演出动态。');

  // 4) Curated Hashtags (6-8 relevant tags)
  const tagSet = new Set(['#HipHop', '#说唱', '#DopeMusicCN']);
  if (channel === 'releases') {
    tagSet.add('#说唱新专');
    tagSet.add('#每日听歌');
    if (String(item.artist_region || '').toUpperCase() === 'CN') {
      tagSet.add('#中文说唱');
    } else {
      tagSet.add('#欧美说唱');
    }
  } else if (channel === 'concerts') {
    tagSet.add('#说唱演出');
    tagSet.add('#音乐节');
    tagSet.add(item.region === 'CN' ? '#中文说唱现场' : '#欧美巡演');
  } else if (channel === 'reviews') {
    tagSet.add('#欧美说唱');
    tagSet.add('#乐评');
    tagSet.add('#专辑推荐');
  } else {
    tagSet.add('#欧美说唱');
    tagSet.add('#嘻哈资讯');
    tagSet.add('#说唱新闻');
  }
  if (artist && artist.length <= 16 && !/[\s/&,()]/.test(artist)) {
    tagSet.add(`#${artist}`);
  }
  const tagsLine = Array.from(tagSet).slice(0, 8).join(' ');

  return {
    channel,
    kicker: meta.kicker,
    cardHeadline,
    cardSub,
    detailHeading,
    detailLines,
    publishedDate,
    coverUrl: item.image || item.tour_poster || '',
    customCoverDataUrl: '',
    sourceLabel: source || 'DopeMusicCN',
    xhsTitle,
    xhsBody: bodyParts.join('\n\n'),
    xhsTags: tagsLine,
    slideIndex: 0, // 0 = Cover (or Single News Card), 1 = Detail Card
  };
}

/* ==========================================
   CANVAS DRAWING ENGINE (1080×1440 HD)
   ========================================== */
function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawCoverImageCropped(ctx, img, x, y, w, h, radius = 0, focusY = 0.25) {
  ctx.save();
  if (radius > 0) {
    roundRectPath(ctx, x, y, w, h, radius);
    ctx.clip();
  } else {
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
  }
  const imgRatio = img.naturalWidth / img.naturalHeight;
  const boxRatio = w / h;
  let drawW = w;
  let drawH = h;
  let dx = x;
  let dy = y;
  if (imgRatio > boxRatio) {
    drawH = h;
    drawW = h * imgRatio;
    dx = x - (drawW - w) / 2;
  } else {
    drawW = w;
    drawH = w / imgRatio;
    dy = y - (drawH - h) * focusY;
  }
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();
}

const NO_LINE_START_PUNCT_RE = /^[，。！？、；：）》」』”’.,!?;:)\]]$/;

function tokenizeForWrap(str) {
  const raw = str.match(/[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*|[ \t]+|./gu) || [];
  const out = [];
  for (const tok of raw) {
    if (NO_LINE_START_PUNCT_RE.test(tok) && out.length && !/^[ \t]+$/.test(out[out.length - 1])) {
      out[out.length - 1] += tok;
    } else {
      out.push(tok);
    }
  }
  return out;
}

function wrapLines(ctx, text, maxWidth, maxLines = 4) {
  const clean = String(text || '')
    .replace(/\r/g, '')
    .replace(/’/g, "'")
    .trim();
  if (!clean) return [];
  const paragraphs = clean.split('\n');
  const lines = [];
  for (const para of paragraphs) {
    if (!para.trim()) continue;
    const tokens = tokenizeForWrap(para.trim());
    let cur = '';
    for (const tok of tokens) {
      const test = cur + tok;
      if (ctx.measureText(test).width > maxWidth && cur.trim()) {
        lines.push(cur.trimEnd());
        if (lines.length >= maxLines) {
          let last = lines[lines.length - 1];
          while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
            last = last.slice(0, -1).trimEnd();
          }
          lines[lines.length - 1] = `${last}…`;
          return lines;
        }
        cur = /^[ \t]+$/.test(tok) ? '' : tok;
        if (ctx.measureText(cur).width > maxWidth) {
          let piece = '';
          for (const ch of cur) {
            if (ctx.measureText(piece + ch).width > maxWidth && piece) {
              lines.push(piece);
              if (lines.length >= maxLines) {
                lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, -1)}…`;
                return lines;
              }
              piece = ch;
            } else {
              piece += ch;
            }
          }
          cur = piece;
        }
      } else {
        cur = !cur && /^[ \t]+$/.test(tok) ? '' : test;
      }
    }
    if (cur.trim()) {
      lines.push(cur.trimEnd());
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

function drawAlignedTextLines(ctx, lines, { x, width, startY, lineHeight, align = 'left', maxY = Infinity }) {
  let y = startY;
  ctx.save();
  ctx.textAlign = align === 'center' ? 'center' : 'left';
  const anchorX = align === 'center' ? x + width / 2 : x;
  for (const line of lines) {
    if (y > maxY) break;
    ctx.fillText(line, anchorX, y);
    y += lineHeight;
  }
  ctx.restore();
  return y;
}

function drawAccentBar(ctx, { x, y, width, containerW, height = 8, align = 'left', color1, color2 }) {
  const bx = align === 'center' ? x + Math.round((containerW - width) / 2) : x;
  const grad = ctx.createLinearGradient(bx, 0, bx + width, 0);
  grad.addColorStop(0, color1);
  grad.addColorStop(1, color2 || color1);
  roundRectPath(ctx, bx, y, width, height, Math.round(height / 2));
  ctx.fillStyle = grad;
  ctx.fill();
}

function drawBaseBackground(ctx, style, bgImg, isDarkUi) {
  if (style.useGradientBg) {
    const grad = ctx.createLinearGradient(0, 0, CARD_W, CARD_H);
    grad.addColorStop(0, style.bgColor);
    grad.addColorStop(1, style.bgColor2 || style.bgColor);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = style.bgColor;
  }
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // Ambient subtle accent halo when dark and no custom bg image
  if (isDarkUi && !bgImg) {
    const { r, g, b } = hexToRgb(style.accentColor);
    const glow = ctx.createRadialGradient(840, 220, 40, 840, 220, 560);
    glow.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.22)`);
    glow.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, CARD_W, CARD_H);
  }

  // Optional custom uploaded background image (Plan B)
  if (bgImg) {
    ctx.save();
    ctx.globalAlpha = clampNum(style.customBgOpacity, 10, 100, 100) / 100;
    drawCoverImageCropped(ctx, bgImg, 0, 0, CARD_W, CARD_H, 0, 0.5);
    ctx.restore();
  }
}

function drawCustomFrameOverlay(ctx, frameImg, style, slideIndex) {
  if (!frameImg) return;
  if (style.frameScope === 'cover' && slideIndex !== 0) return;
  if (style.frameScope === 'detail' && slideIndex !== 1) return;
  ctx.save();
  ctx.globalAlpha = clampNum(style.customFrameOpacity, 10, 100, 100) / 100;
  ctx.drawImage(frameImg, 0, 0, CARD_W, CARD_H);
  ctx.restore();
}

function drawBrandHeader(ctx, logoImg, style, { dark = true, kicker = '', slideBadge = '' } = {}) {
  const padX = 76;
  const topY = 64;
  const titleFamily = resolveFontFamily(style.titleFont, style);
  const fg = style.layout === 'poster' ? '#ffffff' : style.textColor || (dark ? '#f6f4fa' : '#141219');
  const muted = style.layout === 'poster'
    ? 'rgba(255,255,255,0.74)'
    : style.subColor || (dark ? 'rgba(246,244,250,0.68)' : '#5c5868');

  let textX = padX;
  if (style.showLogo && logoImg) {
    ctx.drawImage(logoImg, padX, topY, 64, 52);
    textX = padX + 80;
  }

  const brandLabel = String(style.brandName || '').trim();
  const kickerLabel = String(style.kickerOverride || kicker || '').trim();

  if (brandLabel) {
    ctx.fillStyle = fg;
    ctx.font = `800 32px ${titleFamily}`;
    ctx.fillText(brandLabel, textX, topY + 28);
  }

  if (kickerLabel) {
    ctx.fillStyle = muted;
    ctx.font = '500 20px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(kickerLabel.toUpperCase(), textX, brandLabel ? topY + 54 : topY + 34);
  }

  if (style.showBadge && slideBadge) {
    ctx.save();
    ctx.font = '600 22px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(slideBadge).width;
    const bw = tw + 36;
    const bh = 44;
    const bx = CARD_W - padX - bw;
    const by = topY + 6;
    roundRectPath(ctx, bx, by, bw, bh, 22);
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.14)' : 'rgba(20,18,25,0.08)';
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.fillText(slideBadge, bx + 18, by + 30);
    ctx.restore();
  }
}

function drawBrandFooter(ctx, style, { dark = true, leftText = '', rightText = '' } = {}) {
  const padX = 76;
  const yLine = CARD_H - 116;
  const bodyFamily = resolveFontFamily(style.bodyFont, style);
  ctx.save();
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.15)' : 'rgba(20,18,25,0.11)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padX, yLine);
  ctx.lineTo(CARD_W - padX, yLine);
  ctx.stroke();

  ctx.fillStyle = style.layout === 'poster'
    ? 'rgba(255,255,255,0.72)'
    : style.subColor || (dark ? 'rgba(246,244,250,0.68)' : '#5c5868');
  ctx.font = `500 23px ${bodyFamily}`;
  if (leftText) ctx.fillText(leftText, padX, CARD_H - 64);

  if (rightText) {
    ctx.fillStyle = style.accentColor2 || style.accentColor || (dark ? '#ff8a1e' : '#4d49fc');
    ctx.font = `600 23px ${bodyFamily}`;
    const rw = ctx.measureText(rightText).width;
    ctx.fillText(rightText, CARD_W - padX - rw, CARD_H - 64);
  }
  ctx.restore();
}

function drawFallbackBackdrop(ctx, x, y, w, h, radius, style, dark = true) {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  if (dark) {
    grad.addColorStop(0, style.accentColor || '#271744');
    grad.addColorStop(0.6, '#3a183e');
    grad.addColorStop(1, style.bgColor || '#1d1828');
  } else {
    grad.addColorStop(0, '#f3eef8');
    grad.addColorStop(0.55, '#fbe8ef');
    grad.addColorStop(1, '#fef2e7');
  }
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

function drawNewsDetailPanel(ctx, paragraphs, { x, y, w, h }, style, { dark = true, frosted = false } = {}) {
  const list = (Array.isArray(paragraphs) ? paragraphs : [])
    .map((p) => String(p || '').trim())
    .filter(Boolean);
  if (!list.length || h < 120) return;

  const bodyFamily = resolveFontFamily(style.bodyFont, style);
  const padTop = 26;
  const padBot = 24;
  const padLeft = 40;
  const padRight = 30;
  const innerW = w - padLeft - padRight;
  const headerH = 38;

  ctx.save();
  roundRectPath(ctx, x, y, w, h, 24);
  if (frosted) {
    ctx.fillStyle = 'rgba(12, 11, 18, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else {
    ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(20, 18, 25, 0.045)';
    ctx.fill();
    ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(20, 18, 25, 0.07)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  const stripeGrad = ctx.createLinearGradient(0, y + 24, 0, y + h - 24);
  stripeGrad.addColorStop(0, style.accentColor || '#df1d78');
  stripeGrad.addColorStop(1, style.accentColor2 || style.accentColor || '#ff8a1e');
  roundRectPath(ctx, x + 16, y + 24, 6, Math.max(40, h - 48), 3);
  ctx.fillStyle = stripeGrad;
  ctx.fill();

  ctx.fillStyle = style.accentColor2 || style.accentColor || (dark ? '#ff8a1e' : '#4d49fc');
  ctx.font = '700 20px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('NEWS DETAIL · 新闻详情', x + padLeft, y + padTop + 18);

  // Directly respect user-chosen body font size and line height
  const fontSize = clampNum(style.subSize, 18, 46, 27);
  const lineH = Math.round(fontSize * (style.lineHeight || 1.5));
  const paraGap = Math.round(fontSize * 0.56);
  ctx.font = `400 ${fontSize}px ${bodyFamily}`;
  const blocks = list.map((p) => wrapLines(ctx, p, innerW, 18));

  ctx.fillStyle = frosted
    ? 'rgba(255, 255, 255, 0.92)'
    : dark
      ? 'rgba(246, 244, 250, 0.88)'
      : '#221f29';

  const maxBaselineY = y + h - padBot;
  let curY = y + padTop + headerH + Math.round(fontSize * 0.85);
  const align = style.textAlign === 'center' ? 'center' : 'left';
  ctx.textAlign = align;
  const anchorX = align === 'center' ? x + padLeft + innerW / 2 : x + padLeft;

  outer: for (let bi = 0; bi < blocks.length; bi += 1) {
    const lines = blocks[bi];
    if (bi > 0) curY += paraGap;
    for (let li = 0; li < lines.length; li += 1) {
      if (curY > maxBaselineY) break outer;
      const isLastFittingLine =
        curY + lineH > maxBaselineY && (li < lines.length - 1 || bi < blocks.length - 1);
      let textToDraw = lines[li];
      if (isLastFittingLine && !textToDraw.endsWith('…')) {
        while (textToDraw.length > 1 && ctx.measureText(`${textToDraw}…`).width > innerW) {
          textToDraw = textToDraw.slice(0, -1).trimEnd();
        }
        textToDraw = `${textToDraw.replace(/[，,、；;：:\s]+$/, '')}…`;
      }
      ctx.fillText(textToDraw, anchorX, curY);
      curY += lineH;
      if (isLastFittingLine) break outer;
    }
  }
  ctx.restore();
}

function renderSingleNewsCard(ctx, { draft, style, coverImg, logoImg, bgImg, frameImg, padX, contentW, isBgDark, focusY, footerLeft }) {
  const titleFamily = resolveFontFamily(style.titleFont, style);
  const headWeight = style.titleWeight || 800;
  const headSize = clampNum(style.titleSize, 28, 84, 48);
  const titleLH = Math.round(headSize * 1.26);
  const badgeText = draft.publishedDate || 'NEWS';
  const footerRight =
    !style.footerRight || style.footerRight === '右滑看详情 →'
      ? style.detailFooterRight || '搜 DopeMusicCN 看更多'
      : style.footerRight;
  const newsParas =
    Array.isArray(draft.detailLines) && draft.detailLines.length
      ? draft.detailLines
      : [draft.cardSub || draft.cardHeadline];
  const bottomLimit = CARD_H - 134;

  // 1) Full-bleed Poster Single News Card
  if (style.layout === 'poster') {
    if (coverImg) {
      drawCoverImageCropped(ctx, coverImg, 0, 0, CARD_W, CARD_H, 0, focusY);
    } else if (bgImg) {
      drawCoverImageCropped(ctx, bgImg, 0, 0, CARD_W, CARD_H, 0, 0.5);
    } else {
      drawBaseBackground(ctx, style, null, true);
    }

    const scrimAlpha = style.scrimOpacity / 100;
    const topScrim = ctx.createLinearGradient(0, 0, 0, 300);
    topScrim.addColorStop(0, `rgba(10, 9, 14, ${Math.min(0.92, scrimAlpha)})`);
    topScrim.addColorStop(1, 'rgba(10, 9, 14, 0)');
    ctx.fillStyle = topScrim;
    ctx.fillRect(0, 0, CARD_W, 300);

    const botScrim = ctx.createLinearGradient(0, 340, 0, CARD_H);
    botScrim.addColorStop(0, 'rgba(10, 9, 14, 0)');
    botScrim.addColorStop(0.28, `rgba(10, 9, 14, ${Math.min(0.92, scrimAlpha * 0.88)})`);
    botScrim.addColorStop(1, `rgba(10, 9, 14, ${Math.min(0.98, scrimAlpha + 0.16)})`);
    ctx.fillStyle = botScrim;
    ctx.fillRect(0, 340, CARD_W, CARD_H - 340);

    drawBrandHeader(ctx, logoImg, style, { dark: true, kicker: draft.kicker, slideBadge: badgeText });

    drawAccentBar(ctx, {
      x: padX,
      y: 458,
      width: 112,
      containerW: contentW,
      height: 8,
      align: style.textAlign,
      color1: style.accentColor,
      color2: style.accentColor2,
    });

    ctx.fillStyle = style.textColor || '#ffffff';
    ctx.font = `${headWeight} ${headSize}px ${titleFamily}`;
    const titleLines = wrapLines(ctx, draft.cardHeadline, contentW, 3);
    const titleStartY = 478 + Math.round(headSize * 0.98);
    const afterTitleY = drawAlignedTextLines(ctx, titleLines, {
      x: padX,
      width: contentW,
      startY: titleStartY,
      lineHeight: titleLH,
      align: style.textAlign,
      maxY: bottomLimit - 280,
    });

    const boxY = Math.min(afterTitleY + 4, bottomLimit - 260);
    drawNewsDetailPanel(ctx, newsParas, { x: padX, y: boxY, w: contentW, h: bottomLimit - boxY }, style, {
      dark: true,
      frosted: true,
    });

    drawBrandFooter(ctx, style, { dark: true, leftText: footerLeft, rightText: footerRight });
    drawCustomFrameOverlay(ctx, frameImg, style, 0);
    return;
  }

  // 2) Editorial Text-Top Single News Card (Headline -> Photo -> Full News Details)
  if (style.layout === 'text_top') {
    drawBaseBackground(ctx, style, bgImg, isBgDark);
    drawBrandHeader(ctx, logoImg, style, { dark: isBgDark, kicker: draft.kicker, slideBadge: badgeText });

    drawAccentBar(ctx, {
      x: padX,
      y: 146,
      width: 96,
      containerW: contentW,
      height: 7,
      align: style.textAlign,
      color1: style.accentColor,
      color2: style.accentColor2,
    });

    ctx.fillStyle = style.textColor;
    ctx.font = `${headWeight} ${headSize}px ${titleFamily}`;
    const hLines = wrapLines(ctx, draft.cardHeadline, contentW, 3);
    const titleStartY = 166 + Math.round(headSize * 0.95);
    const afterTitleY = drawAlignedTextLines(ctx, hLines, {
      x: padX,
      width: contentW,
      startY: titleStartY,
      lineHeight: titleLH,
      align: style.textAlign,
      maxY: 460,
    });

    const imgY = Math.min(afterTitleY + 4, 456);
    const imgH = Math.max(260, Math.min(348, bottomLimit - imgY - 300));
    if (!isBgDark) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.10)';
      ctx.shadowBlur = 32;
      ctx.shadowOffsetY = 12;
      roundRectPath(ctx, padX, imgY, contentW, imgH, style.imgRadius);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }
    if (coverImg) {
      drawCoverImageCropped(ctx, coverImg, padX, imgY, contentW, imgH, style.imgRadius, focusY);
    } else {
      drawFallbackBackdrop(ctx, padX, imgY, contentW, imgH, style.imgRadius, style, isBgDark);
      ctx.fillStyle = isBgDark ? '#ffffff' : '#16141a';
      ctx.font = `800 46px ${titleFamily}`;
      ctx.fillText(style.brandName || 'DOPEMUSICCN', padX + 40, imgY + imgH - 48);
    }

    const boxY = imgY + imgH + 22;
    drawNewsDetailPanel(ctx, newsParas, { x: padX, y: boxY, w: contentW, h: bottomLimit - boxY }, style, {
      dark: isBgDark,
      frosted: false,
    });

    drawBrandFooter(ctx, style, { dark: isBgDark, leftText: footerLeft, rightText: footerRight });
    drawCustomFrameOverlay(ctx, frameImg, style, 0);
    return;
  }

  // 3) Card (Vinyl) / Gallery Single News Card (Photo -> Headline -> Full News Details)
  const isGallery = style.layout === 'gallery';
  drawBaseBackground(ctx, style, bgImg, isBgDark);
  drawBrandHeader(ctx, logoImg, style, { dark: isBgDark, kicker: draft.kicker, slideBadge: badgeText });

  const imgY = 148;
  const imgH = headSize > 62 ? 356 : 408;
  if (isGallery || !isBgDark) {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.11)';
    ctx.shadowBlur = 38;
    ctx.shadowOffsetY = 14;
    roundRectPath(ctx, padX, imgY, contentW, imgH, style.imgRadius);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
  }
  if (coverImg) {
    drawCoverImageCropped(ctx, coverImg, padX, imgY, contentW, imgH, style.imgRadius, focusY);
  } else {
    drawFallbackBackdrop(ctx, padX, imgY, contentW, imgH, style.imgRadius, style, isBgDark);
    ctx.fillStyle = isBgDark ? '#ffffff' : '#16141a';
    ctx.font = `800 48px ${titleFamily}`;
    ctx.fillText(style.brandName || 'DOPEMUSICCN', padX + 44, imgY + imgH - 52);
  }

  const barY = imgY + imgH + 30;
  drawAccentBar(ctx, {
    x: padX,
    y: barY,
    width: 96,
    containerW: contentW,
    height: 7,
    align: style.textAlign,
    color1: style.accentColor,
    color2: style.accentColor2,
  });

  ctx.fillStyle = style.textColor;
  ctx.font = `${headWeight} ${headSize}px ${titleFamily}`;
  const hLines = wrapLines(ctx, draft.cardHeadline, contentW, 3);
  const titleStartY = barY + 20 + Math.round(headSize * 0.95);
  const afterTitleY = drawAlignedTextLines(ctx, hLines, {
    x: padX,
    width: contentW,
    startY: titleStartY,
    lineHeight: titleLH,
    align: style.textAlign,
    maxY: bottomLimit - 280,
  });

  const boxY = Math.min(afterTitleY + 4, bottomLimit - 260);
  drawNewsDetailPanel(ctx, newsParas, { x: padX, y: boxY, w: contentW, h: bottomLimit - boxY }, style, {
    dark: isBgDark,
    frosted: false,
  });

  drawBrandFooter(ctx, style, { dark: isBgDark, leftText: footerLeft, rightText: footerRight });
  drawCustomFrameOverlay(ctx, frameImg, style, 0);
}

async function renderXhsCanvas(canvas, draft, styleInput, slideIndex = 0) {
  const ctx = canvas.getContext('2d');
  canvas.width = CARD_W;
  canvas.height = CARD_H;

  const style = normalizeStyle(styleInput);
  const coverSrc = draft.customCoverDataUrl || draft.coverUrl;
  const [coverImg, logoImg, bgImg, frameImg] = await Promise.all([
    loadCoverImage(coverSrc),
    style.showLogo ? loadLocalLogo() : Promise.resolve(null),
    style.customBgDataUrl ? loadCoverImage(style.customBgDataUrl) : Promise.resolve(null),
    style.customFrameDataUrl ? loadCoverImage(style.customFrameDataUrl) : Promise.resolve(null),
    ensureCustomFontLoaded(style),
  ]);

  const titleFamily = resolveFontFamily(style.titleFont, style);
  const bodyFamily = resolveFontFamily(style.bodyFont, style);
  const headWeight = style.titleWeight || 800;
  const bodyLHMult = style.lineHeight || 1.5;

  const padX = 76;
  const contentW = CARD_W - padX * 2;
  const isBgDark = !isLightHex(style.bgColor);
  const focusY = style.imgFocusY / 100;
  const footerLeft = style.footerLeftOverride || `${draft.sourceLabel} · 中文速递`;

  ctx.clearRect(0, 0, CARD_W, CARD_H);

  // Official News (`news`): single self-contained cover card including full news details
  if (isSingleSlideChannel(draft.channel)) {
    renderSingleNewsCard(ctx, {
      draft,
      style,
      coverImg,
      logoImg,
      bgImg,
      frameImg,
      padX,
      contentW,
      isBgDark,
      focusY,
      footerLeft,
    });
    return;
  }

  // ==========================
  // SLIDE 0: COVER CARD (3:4)
  // ==========================
  if (slideIndex === 0) {
    if (style.layout === 'poster') {
      if (coverImg) {
        drawCoverImageCropped(ctx, coverImg, 0, 0, CARD_W, CARD_H, 0, focusY);
      } else if (bgImg) {
        drawCoverImageCropped(ctx, bgImg, 0, 0, CARD_W, CARD_H, 0, 0.5);
      } else {
        drawBaseBackground(ctx, style, null, true);
      }

      const scrimAlpha = style.scrimOpacity / 100;
      const topScrim = ctx.createLinearGradient(0, 0, 0, 340);
      topScrim.addColorStop(0, `rgba(10, 9, 14, ${Math.min(0.92, scrimAlpha)})`);
      topScrim.addColorStop(1, 'rgba(10, 9, 14, 0)');
      ctx.fillStyle = topScrim;
      ctx.fillRect(0, 0, CARD_W, 340);

      const botScrim = ctx.createLinearGradient(0, 480, 0, CARD_H);
      botScrim.addColorStop(0, 'rgba(10, 9, 14, 0)');
      botScrim.addColorStop(0.45, `rgba(10, 9, 14, ${Math.min(0.95, scrimAlpha * 0.92)})`);
      botScrim.addColorStop(1, `rgba(10, 9, 14, ${Math.min(0.98, scrimAlpha + 0.16)})`);
      ctx.fillStyle = botScrim;
      ctx.fillRect(0, 480, CARD_W, CARD_H - 480);

      drawBrandHeader(ctx, logoImg, style, { dark: true, kicker: draft.kicker, slideBadge: '01 / 02' });

      drawAccentBar(ctx, {
        x: padX,
        y: 786,
        width: 124,
        containerW: contentW,
        height: 10,
        align: style.textAlign,
        color1: style.accentColor,
        color2: style.accentColor2,
      });

      const titleLH = Math.round(style.titleSize * 1.28);
      ctx.fillStyle = style.textColor || '#ffffff';
      ctx.font = `${headWeight} ${style.titleSize}px ${titleFamily}`;
      const titleLines = wrapLines(ctx, draft.cardHeadline, contentW, 4);
      let curY = drawAlignedTextLines(ctx, titleLines, {
        x: padX,
        width: contentW,
        startY: 808 + Math.round(style.titleSize * 0.96),
        lineHeight: titleLH,
        align: style.textAlign,
        maxY: CARD_H - 220,
      });

      ctx.fillStyle = style.subColor || 'rgba(255, 255, 255, 0.85)';
      ctx.font = `400 ${style.subSize}px ${bodyFamily}`;
      const subLines = wrapLines(ctx, draft.cardSub, contentW, 2);
      drawAlignedTextLines(ctx, subLines, {
        x: padX,
        width: contentW,
        startY: curY + 10,
        lineHeight: Math.round(style.subSize * bodyLHMult),
        align: style.textAlign,
        maxY: CARD_H - 140,
      });

      drawBrandFooter(ctx, style, { dark: true, leftText: footerLeft, rightText: style.footerRight });
      drawCustomFrameOverlay(ctx, frameImg, style, 0);
      return;
    }

    if (style.layout === 'text_top') {
      drawBaseBackground(ctx, style, bgImg, isBgDark);
      drawBrandHeader(ctx, logoImg, style, { dark: isBgDark, kicker: draft.kicker, slideBadge: '01 / 02' });

      drawAccentBar(ctx, {
        x: padX,
        y: 162,
        width: 100,
        containerW: contentW,
        height: 8,
        align: style.textAlign,
        color1: style.accentColor,
        color2: style.accentColor2,
      });

      const titleLH = Math.round(style.titleSize * 1.28);
      ctx.fillStyle = style.textColor;
      ctx.font = `${headWeight} ${style.titleSize}px ${titleFamily}`;
      const hLines = wrapLines(ctx, draft.cardHeadline, contentW, 3);
      let cy = drawAlignedTextLines(ctx, hLines, {
        x: padX,
        width: contentW,
        startY: 184 + Math.round(style.titleSize * 0.95),
        lineHeight: titleLH,
        align: style.textAlign,
        maxY: 480,
      });

      ctx.fillStyle = style.subColor;
      ctx.font = `400 ${style.subSize}px ${bodyFamily}`;
      const sLines = wrapLines(ctx, draft.cardSub, contentW, 2);
      cy = drawAlignedTextLines(ctx, sLines, {
        x: padX,
        width: contentW,
        startY: cy + 8,
        lineHeight: Math.round(style.subSize * bodyLHMult),
        align: style.textAlign,
        maxY: 590,
      });

      const imgTop = Math.min(Math.max(cy + 22, 420), 610);
      const imgBottom = CARD_H - 148;
      const imgH = Math.max(480, imgBottom - imgTop);

      if (!isBgDark) {
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.10)';
        ctx.shadowBlur = 38;
        ctx.shadowOffsetY = 16;
        roundRectPath(ctx, padX, imgTop, contentW, imgH, style.imgRadius);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.restore();
      }

      if (coverImg) {
        drawCoverImageCropped(ctx, coverImg, padX, imgTop, contentW, imgH, style.imgRadius, focusY);
      } else {
        drawFallbackBackdrop(ctx, padX, imgTop, contentW, imgH, style.imgRadius, style, isBgDark);
        ctx.fillStyle = isBgDark ? '#ffffff' : '#16141a';
        ctx.font = `800 50px ${titleFamily}`;
        ctx.fillText(style.brandName || 'DOPEMUSICCN', padX + 44, imgTop + imgH - 56);
      }

      drawBrandFooter(ctx, style, { dark: isBgDark, leftText: footerLeft, rightText: style.footerRight });
      drawCustomFrameOverlay(ctx, frameImg, style, 0);
      return;
    }

    // Standard Card (Vinyl) OR Gallery layout
    const isGallery = style.layout === 'gallery';
    drawBaseBackground(ctx, style, bgImg, isBgDark);
    drawBrandHeader(ctx, logoImg, style, { dark: isBgDark, kicker: draft.kicker, slideBadge: '01 / 02' });

    const imgY = 166;
    const isSquareCover = draft.channel === 'releases' && !draft.customCoverDataUrl;
    const imgH = isSquareCover ? 650 : 580;
    const imgW = isSquareCover ? 650 : contentW;
    const imgX = isSquareCover ? Math.round((CARD_W - imgW) / 2) : padX;

    if (isGallery || !isBgDark) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.11)';
      ctx.shadowBlur = 44;
      ctx.shadowOffsetY = 18;
      roundRectPath(ctx, imgX, imgY, imgW, imgH, style.imgRadius);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }

    if (coverImg) {
      drawCoverImageCropped(ctx, coverImg, imgX, imgY, imgW, imgH, style.imgRadius, isSquareCover ? 0.5 : focusY);
    } else {
      drawFallbackBackdrop(ctx, imgX, imgY, imgW, imgH, style.imgRadius, style, isBgDark);
      ctx.fillStyle = isBgDark ? '#ffffff' : '#16141a';
      ctx.font = `800 54px ${titleFamily}`;
      ctx.fillText(style.brandName || 'DOPEMUSICCN', imgX + 48, imgY + imgH - 64);
    }

    const textTopY = imgY + imgH + 48;
    drawAccentBar(ctx, {
      x: padX,
      y: textTopY,
      width: 96,
      containerW: contentW,
      height: 8,
      align: style.textAlign,
      color1: style.accentColor,
      color2: style.accentColor2,
    });

    const titleLH = Math.round(style.titleSize * 1.3);
    ctx.fillStyle = style.textColor;
    ctx.font = `${headWeight} ${style.titleSize}px ${titleFamily}`;
    const hLines = wrapLines(ctx, draft.cardHeadline, contentW, 3);
    const cy = drawAlignedTextLines(ctx, hLines, {
      x: padX,
      width: contentW,
      startY: textTopY + 22 + Math.round(style.titleSize * 0.95),
      lineHeight: titleLH,
      align: style.textAlign,
      maxY: CARD_H - 220,
    });

    ctx.fillStyle = style.subColor;
    ctx.font = `400 ${style.subSize}px ${bodyFamily}`;
    const sLines = wrapLines(ctx, draft.cardSub, contentW, 3);
    drawAlignedTextLines(ctx, sLines, {
      x: padX,
      width: contentW,
      startY: cy + 8,
      lineHeight: Math.round(style.subSize * bodyLHMult),
      align: style.textAlign,
      maxY: CARD_H - 144,
    });

    drawBrandFooter(ctx, style, { dark: isBgDark, leftText: footerLeft, rightText: style.footerRight });
    drawCustomFrameOverlay(ctx, frameImg, style, 0);
    return;
  }

  // ==========================
  // SLIDE 1: DETAIL INFO CARD (3:4)
  // ==========================
  const dark = style.layout === 'poster' ? true : isBgDark;
  const detailStyle = style.layout === 'poster' ? { ...style, layout: 'card' } : style;
  drawBaseBackground(ctx, detailStyle, bgImg, dark);
  drawBrandHeader(ctx, logoImg, detailStyle, { dark, kicker: draft.kicker, slideBadge: '02 / 02' });

  const surfaceFill = dark ? 'rgba(255,255,255,0.065)' : 'rgba(20,18,25,0.045)';
  const rowFill = dark ? 'rgba(255,255,255,0.055)' : 'rgba(20,18,25,0.04)';

  const topCardY = 166;
  const topCardH = 190;
  roundRectPath(ctx, padX, topCardY, contentW, topCardH, 24);
  ctx.fillStyle = surfaceFill;
  ctx.fill();

  const thumbSize = 142;
  if (coverImg) {
    drawCoverImageCropped(ctx, coverImg, padX + 24, topCardY + 24, thumbSize, thumbSize, Math.min(style.imgRadius, 20), 0.35);
  } else {
    drawFallbackBackdrop(ctx, padX + 24, topCardY + 24, thumbSize, thumbSize, Math.min(style.imgRadius, 20), style, dark);
  }

  const miniTextX = padX + 24 + thumbSize + 28;
  const miniTextW = contentW - thumbSize - 76;
  ctx.fillStyle = style.accentColor2 || style.accentColor || (dark ? '#ff8a1e' : '#4d49fc');
  ctx.font = '700 22px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(draft.detailHeading, miniTextX, topCardY + 54);

  const miniHeadSize = Math.min(38, Math.max(24, Math.round(style.titleSize * 0.62)));
  ctx.fillStyle = style.textColor || (dark ? '#ffffff' : '#000000');
  ctx.font = `${Math.min(800, headWeight)} ${miniHeadSize}px ${titleFamily}`;
  const miniTitleLines = wrapLines(ctx, draft.cardHeadline, miniTextW, 2);
  let my = topCardY + 104;
  for (const line of miniTitleLines) {
    ctx.fillText(line, miniTextX, my);
    my += Math.round(miniHeadSize * 1.35);
  }

  let rowY = topCardY + topCardH + 56;
  const maxY = CARD_H - 165;
  const linesList =
    Array.isArray(draft.detailLines) && draft.detailLines.length
      ? draft.detailLines
      : [draft.cardSub || draft.cardHeadline];

  if (draft.channel === 'releases' && linesList.length >= 4) {
    ctx.fillStyle = style.subColor || (dark ? 'rgba(246,244,250,0.65)' : '#595959');
    ctx.font = '600 24px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('TRACKLIST · 曲目速览', padX, rowY);
    rowY += 42;

    const trackFontSize = Math.min(34, Math.max(20, style.subSize));
    const trackRowH = Math.max(58, Math.round(trackFontSize * 2.35));
    for (let i = 0; i < linesList.length; i += 1) {
      if (rowY + trackRowH > maxY) break;
      roundRectPath(ctx, padX, rowY, contentW, trackRowH, 14);
      ctx.fillStyle = rowFill;
      ctx.fill();

      ctx.fillStyle = style.textColor || (dark ? '#f4f2f7' : '#141219');
      ctx.font = `500 ${trackFontSize}px ${bodyFamily}`;
      const tl = wrapLines(ctx, linesList[i], contentW - 48, 1)[0] || '';
      ctx.fillText(tl, padX + 26, rowY + Math.round(trackRowH * 0.64));
      rowY += trackRowH + 14;
    }
  } else {
    const bodySize = clampNum(style.subSize, 18, 42, 27);
    const lineH = Math.round(bodySize * bodyLHMult);
    for (let i = 0; i < linesList.length; i += 1) {
      if (rowY + 84 > maxY) break;
      ctx.font = `400 ${bodySize}px ${bodyFamily}`;
      const wrapped = wrapLines(ctx, linesList[i], contentW - 72, 5);
      const boxH = Math.max(84, wrapped.length * lineH + 40);
      if (rowY + boxH > maxY) break;

      roundRectPath(ctx, padX, rowY, contentW, boxH, 20);
      ctx.fillStyle = rowFill;
      ctx.fill();

      roundRectPath(ctx, padX + 22, rowY + 22, 6, boxH - 44, 3);
      ctx.fillStyle = style.accentColor || (dark ? '#df1d78' : '#4d49fc');
      ctx.fill();

      ctx.fillStyle = style.textColor || (dark ? 'rgba(255,255,255,0.92)' : '#1a1820');
      let ly = rowY + 24 + Math.round(bodySize * 0.9);
      for (const l of wrapped) {
        ctx.fillText(l, padX + 48, ly);
        ly += lineH;
      }
      rowY += boxH + 20;
    }
  }

  drawBrandFooter(ctx, detailStyle, {
    dark,
    leftText: style.footerLeftOverride || `${style.brandName || 'DopeMusicCN'} · 每日说唱情报站`,
    rightText: style.detailFooterRight || '搜 DopeMusicCN 看更多',
  });
  drawCustomFrameOverlay(ctx, frameImg, style, 1);
}

function downloadCanvasPng(canvas, filename) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function downloadJsonFile(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = filename;
  link.href = url;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ==========================================
   STATE & PUBLIC EXPORTS
   ========================================== */
export function createXhsStudioState() {
  return {
    channel: 'news',
    q: '',
    selectedKey: '',
    draft: null,
    activeTemplateId: 'vinyl',
    style: normalizeStyle(BUILTIN_TEMPLATES[0].style),
    customTemplates: [],
    templatesLoaded: false,
    showCustomizer: false,
    customizerTab: 'style', // 'style' | 'layers' | 'brand'
    saveNameInput: '',
  };
}

export function openItemInXhsStudio(studioState, item, channel) {
  studioState.channel = CHANNEL_META[channel] ? channel : 'news';
  studioState.selectedKey = item.url || item.id || item.title || '';
  studioState.draft = buildXhsDraftFromItem(item, studioState.channel);
}

/* ==========================================
   MAIN STUDIO VIEW RENDERER
   ========================================== */
export function renderXhsStudioView(root, { studioState, getChannelItems, setBanner }) {
  // Async hydrate saved custom templates from IndexedDB once per session
  if (!studioState.templatesLoaded) {
    studioState.templatesLoaded = true;
    idbLoadAllTemplates().then((saved) => {
      studioState.customTemplates = saved;
      if (saved.length && root.querySelector('#xhsSavedTplList')) {
        renderXhsStudioView(root, { studioState, getChannelItems, setBanner });
      }
    });
  }

  const ch = CHANNEL_META[studioState.channel] ? studioState.channel : 'news';
  const rawList = getChannelItems(ch) || [];
  const q = (studioState.q || '').trim().toLowerCase();
  const filtered = q
    ? rawList.filter((it) => `${it.title || ''} ${it.artist || ''} ${it.source || ''} ${it.summary || ''}`.toLowerCase().includes(q))
    : rawList;
  const visible = filtered.slice(0, 36);

  if (!studioState.draft && visible.length) {
    studioState.selectedKey = visible[0].url || visible[0].id || visible[0].title || '';
    studioState.draft = buildXhsDraftFromItem(visible[0], ch);
  }
  if (!studioState.draft) {
    studioState.draft = buildXhsDraftFromItem({ title: 'DopeMusicCN 说唱速递', summary: '追踪全球欧美及中文 Hip-Hop 每日最新动态。' }, ch);
  }

  const draft = studioState.draft;
  const isSingleNews = isSingleSlideChannel(draft.channel);
  if (isSingleNews) {
    draft.slideIndex = 0;
  }
  const style = normalizeStyle(studioState.style);
  studioState.style = style;

  const allCopyText = `${draft.xhsTitle}\n\n${draft.xhsBody}\n\n${draft.xhsTags}`;
  const risks = detectComplianceRisks(allCopyText);
  const titleLen = Array.from(draft.xhsTitle || '').length;

  const savedTemplates = studioState.customTemplates || [];

  root.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">小红书笔记工坊</h1>
          <p class="view-subtitle">支持可视化自定义模板、上传 1080×1440 背景底图与透明装饰边框、保存我的模板库，并自动体检站外导流敏感词。</p>
        </div>
        <div class="xhs-head-actions">
          <button type="button" id="xhsDownloadBothBtn" class="admin-primary-btn">${
            isSingleNews ? '↓ 下载新闻单图 PNG (1080×1440)' : '↓ 一键下载全套（封面 + 详情卡）'
          }</button>
        </div>
      </div>

      <div class="xhs-studio-grid">
        <!-- Left Column: Channel Picker & Source Item List -->
        <div class="panel xhs-picker-panel">
          <div class="xhs-channel-tabs" role="tablist" aria-label="选择站内频道">
            ${Object.entries(CHANNEL_META)
              .map(
                ([key, cfg]) => `
              <button type="button" class="filter-tab ${ch === key ? 'is-active' : ''}" data-xhs-channel="${key}">
                ${cfg.label}
              </button>`
              )
              .join('')}
          </div>

          <div class="xhs-search-wrap">
            <input type="search" id="xhsSearchInput" class="admin-input" placeholder="搜索标题 / 艺人 / 来源…" value="${escapeHtml(studioState.q || '')}" />
          </div>

          <div class="xhs-item-list">
            ${
              visible.length
                ? visible
                    .map((it, idx) => {
                      const key = it.url || it.id || it.title || String(idx);
                      const isSel = key === studioState.selectedKey;
                      const thumbUrl = it.image || it.tour_poster || '';
                      return `
                        <button type="button" class="xhs-pick-row ${isSel ? 'is-active' : ''}" data-xhs-pick-idx="${idx}">
                          ${
                            thumbUrl
                              ? `<img class="xhs-pick-thumb" src="/api/img?url=${encodeURIComponent(thumbUrl)}&w=160" alt="" loading="lazy" onerror="this.style.display='none'" />`
                              : `<span class="xhs-pick-thumb xhs-pick-thumb--empty">${CHANNEL_META[ch].emoji}</span>`
                          }
                          <span class="xhs-pick-body">
                            <span class="xhs-pick-title">${escapeHtml(it.title || '未命名')}</span>
                            <span class="xhs-pick-meta">${escapeHtml(it.source || CHANNEL_META[ch].label)}${it.date ? ` · ${escapeHtml(it.date)}` : ''}</span>
                          </span>
                        </button>
                      `;
                    })
                    .join('')
                : `<div class="empty-box">该频道下暂无匹配条目</div>`
            }
          </div>
        </div>

        <!-- Center Column: Live 3:4 Canvas Preview, Presets & Custom Template Studio -->
        <div class="panel xhs-preview-panel">
          <div class="xhs-preview-toolbar">
            <div class="xhs-slide-tabs" role="group" aria-label="切换卡片页">
              ${
                isSingleNews
                  ? `<span class="xhs-single-mode-pill">单图新闻卡 · 封面含新闻详情</span>`
                  : `
                      <button type="button" class="admin-btn admin-btn--sm ${draft.slideIndex === 0 ? 'admin-btn--accent' : ''}" data-xhs-slide="0">封面图 (01/02)</button>
                      <button type="button" class="admin-btn admin-btn--sm ${draft.slideIndex === 1 ? 'admin-btn--accent' : ''}" data-xhs-slide="1">详情干货卡 (02/02)</button>
                    `
              }
            </div>
            <button type="button" id="xhsToggleCustomizerBtn" class="admin-btn admin-btn--sm ${studioState.showCustomizer ? 'admin-btn--accent' : ''}">
              🎨 自定义模板 ${studioState.showCustomizer ? '▴' : '▾'}
            </button>
          </div>

          <!-- Built-in Presets & Saved Custom Templates -->
          <div class="xhs-tpl-bank">
            <div class="xhs-tpl-tabs" role="group" aria-label="内置风格模板">
              ${BUILTIN_TEMPLATES.map(
                (t) => `<button type="button" class="admin-btn admin-btn--sm ${studioState.activeTemplateId === t.id ? 'admin-btn--accent' : ''}" data-xhs-tpl="${t.id}" title="${escapeHtml(t.desc)}">${escapeHtml(t.name)}</button>`
              ).join('')}
            </div>

            <div id="xhsSavedTplList" class="xhs-saved-tpls ${savedTemplates.length ? '' : 'is-hidden'}">
              <span class="xhs-saved-label">我的模板：</span>
              ${savedTemplates
                .map(
                  (t) => `
                  <span class="xhs-saved-chip ${studioState.activeTemplateId === t.id ? 'is-active' : ''}">
                    <button type="button" class="xhs-saved-chip-apply" data-xhs-custom-tpl="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>
                    <button type="button" class="xhs-saved-chip-del" data-xhs-del-tpl="${escapeHtml(t.id)}" title="删除此模板" aria-label="删除模板 ${escapeHtml(t.name)}">×</button>
                  </span>
                `
                )
                .join('')}
            </div>
          </div>

          <!-- Collapsible Custom Template Designer (Plan C = A + B) -->
          <div id="xhsCustomizerBox" class="xhs-customizer ${studioState.showCustomizer ? '' : 'is-hidden'}">
            <div class="xhs-customizer-tabs" role="tablist">
              <button type="button" class="xhs-ctab ${studioState.customizerTab === 'style' ? 'is-active' : ''}" data-xhs-ctab="style">版式与配色</button>
              <button type="button" class="xhs-ctab ${studioState.customizerTab === 'layers' ? 'is-active' : ''}" data-xhs-ctab="layers">底图 / PNG边框</button>
              <button type="button" class="xhs-ctab ${studioState.customizerTab === 'brand' ? 'is-active' : ''}" data-xhs-ctab="brand">品牌与页脚</button>
            </div>

            <!-- Tab 1: Style & Layout -->
            <div class="xhs-cpanel ${studioState.customizerTab === 'style' ? '' : 'is-hidden'}" data-xhs-cpanel="style">
              <div class="xhs-ctrl-row">
                <span class="xhs-ctrl-label">版式布局</span>
                <div class="xhs-seg-group">
                  ${LAYOUT_OPTIONS.map(
                    (o) => `<button type="button" class="xhs-seg-btn ${style.layout === o.id ? 'is-active' : ''}" data-xhs-layout="${o.id}">${o.label}</button>`
                  ).join('')}
                </div>
              </div>

              <div class="xhs-color-grid">
                <label class="xhs-color-chip">
                  <span>背景主色</span>
                  <input type="color" id="xhsBgColor" value="${escapeHtml(style.bgColor)}" />
                </label>
                <label class="xhs-color-chip">
                  <span>渐变辅色</span>
                  <input type="color" id="xhsBgColor2" value="${escapeHtml(style.bgColor2)}" />
                </label>
                <label class="xhs-color-chip">
                  <span>主标题色</span>
                  <input type="color" id="xhsTextColor" value="${escapeHtml(style.textColor)}" />
                </label>
                <label class="xhs-color-chip">
                  <span>副导语色</span>
                  <input type="color" id="xhsSubColor" value="${escapeHtml(style.subColor)}" />
                </label>
                <label class="xhs-color-chip">
                  <span>强调色 1</span>
                  <input type="color" id="xhsAccentColor" value="${escapeHtml(style.accentColor)}" />
                </label>
                <label class="xhs-color-chip">
                  <span>强调色 2</span>
                  <input type="color" id="xhsAccentColor2" value="${escapeHtml(style.accentColor2)}" />
                </label>
              </div>

              <div class="xhs-toggle-row">
                <label class="xhs-check"><input type="checkbox" id="xhsUseGradBg" ${style.useGradientBg ? 'checked' : ''} /> <span>开启背景渐变</span></label>
                <div class="xhs-seg-group">
                  <button type="button" class="xhs-seg-btn ${style.textAlign === 'left' ? 'is-active' : ''}" data-xhs-align="left">左对齐</button>
                  <button type="button" class="xhs-seg-btn ${style.textAlign === 'center' ? 'is-active' : ''}" data-xhs-align="center">居中</button>
                </div>
              </div>

              <div class="xhs-slider-grid">
                <label class="xhs-slider-field">
                  <span>图片圆角 <strong id="xhsValRadius">${style.imgRadius}px</strong></span>
                  <input type="range" id="xhsImgRadius" min="0" max="48" value="${style.imgRadius}" />
                </label>
                <label class="xhs-slider-field">
                  <span>构图焦点(上下) <strong id="xhsValFocus">${style.imgFocusY}%</strong></span>
                  <input type="range" id="xhsImgFocusY" min="0" max="100" value="${style.imgFocusY}" />
                </label>
                <label class="xhs-slider-field">
                  <span>海报遮罩强度 <strong id="xhsValScrim">${style.scrimOpacity}%</strong></span>
                  <input type="range" id="xhsScrimOpacity" min="20" max="95" value="${style.scrimOpacity}" />
                </label>
              </div>
            </div>

            <!-- Tab 2: Custom PNG Background, Transparent Frame Overlay & Cover Upload (Plan B) -->
            <div class="xhs-cpanel ${studioState.customizerTab === 'layers' ? '' : 'is-hidden'}" data-xhs-cpanel="layers">
              <div class="xhs-layer-card">
                <div class="xhs-layer-head">
                  <div>
                    <strong>自定义背景底图</strong>
                    <small>铺设于卡片最底层（推荐 1080×1440 JPG/PNG）</small>
                  </div>
                  <div class="xhs-layer-btns">
                    <label class="admin-btn admin-btn--sm xhs-file-btn">
                      上传底图
                      <input type="file" id="xhsUploadBgInput" accept="image/png,image/jpeg,image/webp" hidden />
                    </label>
                    ${style.customBgDataUrl ? `<button type="button" id="xhsClearBgBtn" class="admin-btn admin-btn--sm admin-btn--danger">清除</button>` : ''}
                  </div>
                </div>
                ${
                  style.customBgDataUrl
                    ? `<label class="xhs-slider-field">
                        <span>底图不透明度 <strong id="xhsValBgOp">${style.customBgOpacity}%</strong></span>
                        <input type="range" id="xhsBgOpacity" min="10" max="100" value="${style.customBgOpacity}" />
                      </label>`
                    : `<div class="xhs-layer-status">当前使用纯色/渐变背景</div>`
                }
              </div>

              <div class="xhs-layer-card">
                <div class="xhs-layer-head">
                  <div>
                    <strong>自定义透明边框 / 水印图层 (PNG)</strong>
                    <small>叠加在画布最顶层（Canva/Figma/PS 导出 1080×1440 透明 PNG）</small>
                  </div>
                  <div class="xhs-layer-btns">
                    <label class="admin-btn admin-btn--sm admin-btn--accent xhs-file-btn">
                      上传透明框
                      <input type="file" id="xhsUploadFrameInput" accept="image/png,image/webp" hidden />
                    </label>
                    ${style.customFrameDataUrl ? `<button type="button" id="xhsClearFrameBtn" class="admin-btn admin-btn--sm admin-btn--danger">清除</button>` : ''}
                  </div>
                </div>
                ${
                  style.customFrameDataUrl
                    ? `<div class="xhs-layer-extra">
                        <div class="xhs-seg-group">
                          <button type="button" class="xhs-seg-btn ${style.frameScope === 'both' ? 'is-active' : ''}" data-xhs-fscope="both">封面+详情卡</button>
                          <button type="button" class="xhs-seg-btn ${style.frameScope === 'cover' ? 'is-active' : ''}" data-xhs-fscope="cover">仅封面图</button>
                          <button type="button" class="xhs-seg-btn ${style.frameScope === 'detail' ? 'is-active' : ''}" data-xhs-fscope="detail">仅详情卡</button>
                        </div>
                        <label class="xhs-slider-field">
                          <span>边框不透明度 <strong id="xhsValFrameOp">${style.customFrameOpacity}%</strong></span>
                          <input type="range" id="xhsFrameOpacity" min="10" max="100" value="${style.customFrameOpacity}" />
                        </label>
                      </div>`
                    : `<div class="xhs-layer-status">未上传边框层 · 建议安全区：顶部留 140px、底部留 130px</div>`
                }
              </div>

              <div class="xhs-layer-card">
                <div class="xhs-layer-head">
                  <div>
                    <strong>替换当前笔记封面图（单篇生效）</strong>
                    <small>适合换本地高清海报或解决部分源站防盗链</small>
                  </div>
                  <div class="xhs-layer-btns">
                    <label class="admin-btn admin-btn--sm xhs-file-btn">
                      本地换图
                      <input type="file" id="xhsUploadCoverInput" accept="image/png,image/jpeg,image/webp" hidden />
                    </label>
                    ${draft.customCoverDataUrl ? `<button type="button" id="xhsClearCoverBtn" class="admin-btn admin-btn--sm">恢复原图</button>` : ''}
                  </div>
                </div>
                <div class="xhs-layer-status">${draft.customCoverDataUrl ? '✓ 已使用本地上传封面图' : '当前使用文章默认封面'}</div>
              </div>
            </div>

            <!-- Tab 3: Brand Header & Footer -->
            <div class="xhs-cpanel ${studioState.customizerTab === 'brand' ? '' : 'is-hidden'}" data-xhs-cpanel="brand">
              <div class="xhs-toggle-row">
                <label class="xhs-check"><input type="checkbox" id="xhsShowLogo" ${style.showLogo ? 'checked' : ''} /> <span>显示左上角 LOGO</span></label>
                <label class="xhs-check"><input type="checkbox" id="xhsShowBadge" ${style.showBadge ? 'checked' : ''} /> <span>显示 01/02 角标</span></label>
              </div>
              <div class="xhs-brand-grid">
                <label class="editor-field">
                  <span>左上角品牌名（可改为你的小红书号）</span>
                  <input type="text" id="xhsBrandName" class="editor-input" maxlength="28" value="${escapeHtml(style.brandName)}" placeholder="DopeMusicCN" />
                </label>
                <label class="editor-field">
                  <span>顶部副标（留空自动用频道英文标）</span>
                  <input type="text" id="xhsKickerOverride" class="editor-input" maxlength="40" value="${escapeHtml(style.kickerOverride)}" placeholder="留空自动生成" />
                </label>
                <label class="editor-field">
                  <span>底部左侧署名（留空自动显示来源）</span>
                  <input type="text" id="xhsFooterLeft" class="editor-input" maxlength="40" value="${escapeHtml(style.footerLeftOverride)}" placeholder="留空自动生成" />
                </label>
                <label class="editor-field">
                  <span>封面右下角引导语</span>
                  <input type="text" id="xhsFooterRight" class="editor-input" maxlength="28" value="${escapeHtml(style.footerRight)}" />
                </label>
                <label class="editor-field">
                  <span>详情卡右下角引导语</span>
                  <input type="text" id="xhsDetailFooterRight" class="editor-input" maxlength="28" value="${escapeHtml(style.detailFooterRight)}" />
                </label>
              </div>
            </div>

            <!-- Save / Export / Import Template Bar -->
            <div class="xhs-save-tpl-bar">
              <input type="text" id="xhsSaveTplName" class="editor-input" maxlength="24" placeholder="输入模板名称，如：我的黑金周刊…" value="${escapeHtml(studioState.saveNameInput || '')}" />
              <button type="button" id="xhsSaveTplBtn" class="admin-primary-btn admin-btn--sm">保存为我的模板</button>
              <button type="button" id="xhsExportTplsBtn" class="admin-btn admin-btn--sm" title="导出全部自定义模板（含底图/边框）为 JSON 备份">导出</button>
              <label class="admin-btn admin-btn--sm xhs-file-btn" title="从 JSON 文件导入模板包">
                导入
                <input type="file" id="xhsImportTplsInput" accept="application/json,.json" hidden />
              </label>
            </div>
          </div>

          <div class="xhs-canvas-stage">
            <canvas id="xhsPreviewCanvas" class="xhs-canvas" width="${CARD_W}" height="${CARD_H}"></canvas>
          </div>

          <div class="xhs-download-bar">
            <button type="button" id="xhsDownloadCurBtn" class="admin-btn admin-btn--accent">${
              isSingleNews ? '↓ 下载新闻单图 PNG (1080×1440)' : '↓ 下载当前页 PNG (1080×1440)'
            }</button>
            <button type="button" id="xhsRegenerateBtn" class="admin-btn">↻ 重置文字</button>
          </div>

          <!-- Always-visible Quick Font & Font Size Controls -->
          <div class="xhs-typo-card">
            <div class="xhs-typo-head">
              <strong>字体与字号调整</strong>
              <div class="xhs-layer-btns">
                <label class="admin-btn admin-btn--sm xhs-file-btn" title="上传本地 .ttf / .otf / .woff2 字体文件用于图片渲染">
                  ＋ 上传字体
                  <input type="file" id="xhsUploadFontInput" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2" hidden />
                </label>
                ${
                  style.customFontDataUrl
                    ? `<button type="button" id="xhsClearFontBtn" class="admin-btn admin-btn--sm admin-btn--danger" title="移除自传字体">清除</button>`
                    : ''
                }
              </div>
            </div>

            <div class="xhs-font-row">
              <label class="xhs-mini-field">
                <span>标题字体</span>
                <select id="xhsTitleFont" class="editor-input xhs-select-sm">
                  ${FONT_OPTIONS.map(
                    (f) => `<option value="${f.id}" ${style.titleFont === f.id ? 'selected' : ''}>${escapeHtml(f.label)}</option>`
                  ).join('')}
                  ${
                    style.customFontDataUrl
                      ? `<option value="custom" ${style.titleFont === 'custom' ? 'selected' : ''}>自传：${escapeHtml(style.customFontName || '自定义字体')}</option>`
                      : ''
                  }
                </select>
              </label>

              <label class="xhs-mini-field">
                <span>正文字体</span>
                <select id="xhsBodyFont" class="editor-input xhs-select-sm">
                  ${FONT_OPTIONS.map(
                    (f) => `<option value="${f.id}" ${style.bodyFont === f.id ? 'selected' : ''}>${escapeHtml(f.label)}</option>`
                  ).join('')}
                  ${
                    style.customFontDataUrl
                      ? `<option value="custom" ${style.bodyFont === 'custom' ? 'selected' : ''}>自传：${escapeHtml(style.customFontName || '自定义字体')}</option>`
                      : ''
                  }
                </select>
              </label>
            </div>

            <div class="xhs-size-grid">
              <div class="xhs-slider-field">
                <span class="xhs-stepper-head">
                  <span>标题字号 <strong id="xhsValTitleSize">${style.titleSize}px</strong></span>
                  <span class="xhs-step-btns">
                    <button type="button" class="xhs-step-btn" data-xhs-step="titleSize:-2" aria-label="减小标题字号">−</button>
                    <button type="button" class="xhs-step-btn" data-xhs-step="titleSize:2" aria-label="增大标题字号">+</button>
                  </span>
                </span>
                <input type="range" id="xhsTitleSize" min="28" max="84" value="${style.titleSize}" />
              </div>

              <div class="xhs-slider-field">
                <span class="xhs-stepper-head">
                  <span>${isSingleNews ? '正文字号' : '副标/正文字号'} <strong id="xhsValSubSize">${style.subSize}px</strong></span>
                  <span class="xhs-step-btns">
                    <button type="button" class="xhs-step-btn" data-xhs-step="subSize:-1" aria-label="减小正文字号">−</button>
                    <button type="button" class="xhs-step-btn" data-xhs-step="subSize:1" aria-label="增大正文字号">+</button>
                  </span>
                </span>
                <input type="range" id="xhsSubSize" min="18" max="46" value="${style.subSize}" />
              </div>
            </div>

            <div class="xhs-typo-foot">
              <div class="xhs-weight-wrap">
                <span class="xhs-ctrl-label">标题粗细</span>
                <div class="xhs-seg-group">
                  ${TITLE_WEIGHT_OPTIONS.map(
                    (w) => `<button type="button" class="xhs-seg-btn ${style.titleWeight === w.value ? 'is-active' : ''}" data-xhs-weight="${w.value}">${w.label}</button>`
                  ).join('')}
                </div>
              </div>
              <label class="xhs-slider-field xhs-lh-field">
                <span>正文行距 <strong id="xhsValLineHeight">${style.lineHeight.toFixed(2)}×</strong></span>
                <input type="range" id="xhsLineHeight" min="1.2" max="2.0" step="0.05" value="${style.lineHeight.toFixed(2)}" />
              </label>
            </div>
          </div>

          <div class="xhs-card-tweaks">
            <label class="editor-field">
              <span>${isSingleNews ? '新闻主标题（实时渲染到单图）' : '图片主标题（实时渲染到封面）'}</span>
              <input id="xhsCardHeadline" type="text" class="editor-input" value="${escapeHtml(draft.cardHeadline)}" />
            </label>
            ${
              isSingleNews
                ? ''
                : `<label class="editor-field">
                    <span>图片副导语（实时渲染到封面）</span>
                    <textarea id="xhsCardSub" rows="2" class="editor-input editor-textarea">${escapeHtml(draft.cardSub)}</textarea>
                  </label>`
            }
            <label class="editor-field">
              <span>${
                isSingleNews
                  ? '新闻详情正文（实时渲染到当前封面图，每行一段）'
                  : '详情卡要点（每行一条，实时渲染到 02/02 详情卡）'
              }</span>
              <textarea id="xhsDetailLines" rows="${isSingleNews ? '6' : '4'}" class="editor-input editor-textarea">${escapeHtml((draft.detailLines || []).join('\n'))}</textarea>
            </label>
          </div>
        </div>

        <!-- Right Column: Compliance-Checked Xiaohongshu Copywriter -->
        <div class="panel xhs-copy-panel">
          <div class="panel-head" style="margin-bottom: 4px;">
            <h2 class="panel-title">小红书发布文案</h2>
            <button type="button" id="xhsCopyAllBtn" class="admin-primary-btn admin-btn--sm">一键复制全部</button>
          </div>

          <div id="xhsComplianceBox" class="xhs-compliance ${risks.length ? 'is-warn' : 'is-safe'}">
            ${
              risks.length
                ? `
                  <div class="xhs-compliance-head">
                    <strong>⚠ 检测到可能触发小红书限流的站外导流词：</strong>
                    <button type="button" id="xhsCleanRiskBtn" class="admin-btn admin-btn--sm">一键净化</button>
                  </div>
                  <div class="xhs-compliance-list">${risks.map((r) => `${escapeHtml(r.label)}（${escapeHtml(r.samples.join('、'))}）`).join('；')}</div>
                `
                : `<span>✓ 合规体检通过：未检测到网址、微信号或站外导流词，可安心发布。</span>`
            }
          </div>

          <label class="editor-field">
            <span class="editor-label-row">
              <span>笔记标题（建议 ≤ 20 字）</span>
              <span id="xhsTitleCounter" class="meta-mono ${titleLen > 20 ? 'xhs-count-warn' : ''}">${titleLen} / 20</span>
            </span>
            <input id="xhsPostTitle" type="text" class="editor-input" value="${escapeHtml(draft.xhsTitle)}" />
          </label>

          <label class="editor-field">
            <span>笔记正文（已按小红书阅读习惯分段）</span>
            <textarea id="xhsPostBody" rows="11" class="editor-input editor-textarea">${escapeHtml(draft.xhsBody)}</textarea>
          </label>

          <label class="editor-field">
            <span>话题标签（复制粘贴到正文末尾）</span>
            <textarea id="xhsPostTags" rows="2" class="editor-input editor-textarea">${escapeHtml(draft.xhsTags)}</textarea>
          </label>

          <div class="xhs-copy-actions">
            <button type="button" id="xhsCopyTitleBtn" class="admin-btn">复制标题</button>
            <button type="button" id="xhsCopyBodyBtn" class="admin-btn">复制正文 + 标签</button>
          </div>

          <div class="xhs-publish-tip">
            <strong>发布小贴士：</strong>
            ${
              isSingleNews
                ? `官方资讯已整合为 <code>1 张高清新闻图（含新闻详情）</code>，直接上传这张图并粘贴标题与正文即可发布。`
                : `上传导出的 <code>01封面 + 02详情卡</code>，粘贴标题与正文即可。若已保存自己的专属模板（含 Canva/PS 透明边框），换电脑时可用「导出 / 导入」一键迁移。`
            }
          </div>
        </div>
      </div>
    </section>
  `;

  const canvas = root.querySelector('#xhsPreviewCanvas');
  const redraw = () => {
    if (canvas) renderXhsCanvas(canvas, studioState.draft, studioState.style, studioState.draft.slideIndex);
  };
  redraw();

  let redrawTimer = null;
  const scheduleRedraw = () => {
    clearTimeout(redrawTimer);
    redrawTimer = setTimeout(redraw, 80);
  };

  const rerender = () => renderXhsStudioView(root, { studioState, getChannelItems, setBanner });

  const refreshComplianceUi = () => {
    const d = studioState.draft;
    const len = Array.from(d.xhsTitle || '').length;
    const counter = root.querySelector('#xhsTitleCounter');
    if (counter) {
      counter.textContent = `${len} / 20`;
      counter.classList.toggle('xhs-count-warn', len > 20);
    }
    const box = root.querySelector('#xhsComplianceBox');
    if (!box) return;
    const found = detectComplianceRisks(`${d.xhsTitle}\n\n${d.xhsBody}\n\n${d.xhsTags}`);
    box.classList.toggle('is-warn', found.length > 0);
    box.classList.toggle('is-safe', found.length === 0);
    if (found.length) {
      box.innerHTML = `
        <div class="xhs-compliance-head">
          <strong>⚠ 检测到可能触发小红书限流的站外导流词：</strong>
          <button type="button" id="xhsCleanRiskBtn" class="admin-btn admin-btn--sm">一键净化</button>
        </div>
        <div class="xhs-compliance-list">${found.map((r) => `${escapeHtml(r.label)}（${escapeHtml(r.samples.join('、'))}）`).join('；')}</div>
      `;
      box.querySelector('#xhsCleanRiskBtn')?.addEventListener('click', cleanRisks);
    } else {
      box.innerHTML = `<span>✓ 合规体检通过：未检测到网址、微信号或站外导流词，可安心发布。</span>`;
    }
  };

  const cleanRisks = () => {
    const d = studioState.draft;
    d.xhsTitle = stripUrlsAndRiskText(d.xhsTitle);
    d.xhsBody = stripUrlsAndRiskText(d.xhsBody);
    d.xhsTags = stripUrlsAndRiskText(d.xhsTags);
    const tEl = root.querySelector('#xhsPostTitle');
    const bEl = root.querySelector('#xhsPostBody');
    const gEl = root.querySelector('#xhsPostTags');
    if (tEl) tEl.value = d.xhsTitle;
    if (bEl) bEl.value = d.xhsBody;
    if (gEl) gEl.value = d.xhsTags;
    refreshComplianceUi();
    setBanner('已自动清除可能触发小红书风控的导流词与外链', 'ok');
  };

  root.querySelector('#xhsCleanRiskBtn')?.addEventListener('click', cleanRisks);

  // Channel tabs
  root.querySelectorAll('[data-xhs-channel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.channel = btn.dataset.xhsChannel;
      studioState.q = '';
      studioState.selectedKey = '';
      studioState.draft = null;
      rerender();
    });
  });

  // Search filter
  root.querySelector('#xhsSearchInput')?.addEventListener('input', (e) => {
    studioState.q = e.target.value;
    rerender();
    const inp = root.querySelector('#xhsSearchInput');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });

  // Pick source item (keeps active custom template & PNG layers intact!)
  root.querySelectorAll('[data-xhs-pick-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = visible[Number(btn.dataset.xhsPickIdx)];
      if (!item) return;
      studioState.selectedKey = item.url || item.id || item.title || '';
      studioState.draft = buildXhsDraftFromItem(item, ch);
      rerender();
    });
  });

  // Slide switcher
  root.querySelectorAll('[data-xhs-slide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.draft.slideIndex = Number(btn.dataset.xhsSlide) === 1 ? 1 : 0;
      root.querySelectorAll('[data-xhs-slide]').forEach((b) => {
        b.classList.toggle('admin-btn--accent', Number(b.dataset.xhsSlide) === studioState.draft.slideIndex);
      });
      redraw();
    });
  });

  // Toggle customizer drawer
  root.querySelector('#xhsToggleCustomizerBtn')?.addEventListener('click', () => {
    studioState.showCustomizer = !studioState.showCustomizer;
    rerender();
  });

  // Customizer sub-tabs
  root.querySelectorAll('[data-xhs-ctab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.customizerTab = btn.dataset.xhsCtab;
      rerender();
    });
  });

  // Built-in preset switch
  root.querySelectorAll('[data-xhs-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = BUILTIN_TEMPLATES.find((t) => t.id === btn.dataset.xhsTpl);
      if (!found) return;
      studioState.activeTemplateId = found.id;
      studioState.style = normalizeStyle(found.style);
      studioState.saveNameInput = '';
      rerender();
    });
  });

  // Saved custom template apply
  root.querySelectorAll('[data-xhs-custom-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = (studioState.customTemplates || []).find((t) => t.id === btn.dataset.xhsCustomTpl);
      if (!found) return;
      studioState.activeTemplateId = found.id;
      studioState.style = normalizeStyle(found.style);
      studioState.saveNameInput = found.name;
      setBanner(`已套用自定义模板「${found.name}」`, 'ok');
      rerender();
    });
  });

  // Saved custom template delete
  root.querySelectorAll('[data-xhs-del-tpl]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.xhsDelTpl;
      const target = (studioState.customTemplates || []).find((t) => t.id === id);
      if (!target) return;
      if (!window.confirm(`确定删除自定义模板「${target.name}」吗？`)) return;
      await idbDeleteTemplate(id);
      studioState.customTemplates = studioState.customTemplates.filter((t) => t.id !== id);
      if (studioState.activeTemplateId === id) {
        studioState.activeTemplateId = 'custom_unsaved';
      }
      setBanner(`已删除模板「${target.name}」`, 'ok');
      rerender();
    });
  });

  // Style controls
  const markCustomDirty = () => {
    if (BUILTIN_TEMPLATES.some((t) => t.id === studioState.activeTemplateId)) {
      studioState.activeTemplateId = 'custom_unsaved';
      root.querySelectorAll('[data-xhs-tpl]').forEach((b) => b.classList.remove('admin-btn--accent'));
    }
  };

  root.querySelectorAll('[data-xhs-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.style.layout = btn.dataset.xhsLayout;
      markCustomDirty();
      rerender();
    });
  });

  root.querySelectorAll('[data-xhs-align]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.style.textAlign = btn.dataset.xhsAlign;
      markCustomDirty();
      rerender();
    });
  });

  const bindColor = (sel, key) => {
    root.querySelector(sel)?.addEventListener('input', (e) => {
      studioState.style[key] = e.target.value;
      markCustomDirty();
      scheduleRedraw();
    });
  };
  bindColor('#xhsBgColor', 'bgColor');
  bindColor('#xhsBgColor2', 'bgColor2');
  bindColor('#xhsTextColor', 'textColor');
  bindColor('#xhsSubColor', 'subColor');
  bindColor('#xhsAccentColor', 'accentColor');
  bindColor('#xhsAccentColor2', 'accentColor2');

  root.querySelector('#xhsUseGradBg')?.addEventListener('change', (e) => {
    studioState.style.useGradientBg = e.target.checked;
    markCustomDirty();
    redraw();
  });

  const bindSlider = (sel, valSel, key, unit) => {
    root.querySelector(sel)?.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      studioState.style[key] = val;
      const out = root.querySelector(valSel);
      if (out) out.textContent = `${val}${unit}`;
      markCustomDirty();
      scheduleRedraw();
    });
  };
  bindSlider('#xhsTitleSize', '#xhsValTitleSize', 'titleSize', 'px');
  bindSlider('#xhsSubSize', '#xhsValSubSize', 'subSize', 'px');
  bindSlider('#xhsImgRadius', '#xhsValRadius', 'imgRadius', 'px');
  bindSlider('#xhsImgFocusY', '#xhsValFocus', 'imgFocusY', '%');
  bindSlider('#xhsScrimOpacity', '#xhsValScrim', 'scrimOpacity', '%');
  bindSlider('#xhsBgOpacity', '#xhsValBgOp', 'customBgOpacity', '%');
  bindSlider('#xhsFrameOpacity', '#xhsValFrameOp', 'customFrameOpacity', '%');

  // Typography quick controls (font family, weight, size steppers, line height, custom font upload)
  root.querySelector('#xhsTitleFont')?.addEventListener('change', (e) => {
    studioState.style.titleFont = e.target.value;
    markCustomDirty();
    redraw();
  });
  root.querySelector('#xhsBodyFont')?.addEventListener('change', (e) => {
    studioState.style.bodyFont = e.target.value;
    markCustomDirty();
    redraw();
  });
  root.querySelectorAll('[data-xhs-weight]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.style.titleWeight = Number(btn.dataset.xhsWeight) || 800;
      root.querySelectorAll('[data-xhs-weight]').forEach((b) => {
        b.classList.toggle('is-active', Number(b.dataset.xhsWeight) === studioState.style.titleWeight);
      });
      markCustomDirty();
      redraw();
    });
  });
  root.querySelectorAll('[data-xhs-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [key, deltaStr] = String(btn.dataset.xhsStep || '').split(':');
      const delta = Number(deltaStr) || 0;
      if (key === 'titleSize') {
        studioState.style.titleSize = clampNum((studioState.style.titleSize || 48) + delta, 28, 84, 48);
        const inp = root.querySelector('#xhsTitleSize');
        const out = root.querySelector('#xhsValTitleSize');
        if (inp) inp.value = String(studioState.style.titleSize);
        if (out) out.textContent = `${studioState.style.titleSize}px`;
      } else if (key === 'subSize') {
        studioState.style.subSize = clampNum((studioState.style.subSize || 27) + delta, 18, 46, 27);
        const inp = root.querySelector('#xhsSubSize');
        const out = root.querySelector('#xhsValSubSize');
        if (inp) inp.value = String(studioState.style.subSize);
        if (out) out.textContent = `${studioState.style.subSize}px`;
      }
      markCustomDirty();
      redraw();
    });
  });
  root.querySelector('#xhsLineHeight')?.addEventListener('input', (e) => {
    const val = Math.max(1.2, Math.min(2.0, Number(e.target.value) || 1.5));
    studioState.style.lineHeight = Math.round(val * 20) / 20;
    const out = root.querySelector('#xhsValLineHeight');
    if (out) out.textContent = `${studioState.style.lineHeight.toFixed(2)}×`;
    markCustomDirty();
    scheduleRedraw();
  });
  root.querySelector('#xhsUploadFontInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { name, dataUrl } = await readUploadedFontAsDataUrl(file);
      studioState.style.customFontName = name;
      studioState.style.customFontDataUrl = dataUrl;
      await ensureCustomFontLoaded(studioState.style);
      studioState.style.titleFont = 'custom';
      studioState.style.bodyFont = 'custom';
      markCustomDirty();
      setBanner(`已加载本地字体「${name}」并应用于图片标题与正文（保存模板可长期复用）`, 'ok');
      rerender();
    } catch (err) {
      setBanner(err.message || '字体加载失败', 'error');
    }
  });
  root.querySelector('#xhsClearFontBtn')?.addEventListener('click', () => {
    studioState.style.customFontName = '';
    studioState.style.customFontDataUrl = '';
    if (studioState.style.titleFont === 'custom') studioState.style.titleFont = 'sans';
    if (studioState.style.bodyFont === 'custom') studioState.style.bodyFont = 'sans';
    markCustomDirty();
    setBanner('已移除自传字体并恢复默认字体', 'ok');
    rerender();
  });

  // Layer uploads (Plan B: Background, Transparent PNG Frame, Per-post Cover)
  root.querySelector('#xhsUploadBgInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readUploadedImageAsDataUrl(file, { preserveAlpha: false, maxEdge: 1440 });
      studioState.style.customBgDataUrl = dataUrl;
      markCustomDirty();
      setBanner('已载入自定义背景底图，可点击「保存为我的模板」长期复用', 'ok');
      rerender();
    } catch (err) {
      setBanner(err.message || '底图载入失败', 'error');
    }
  });
  root.querySelector('#xhsClearBgBtn')?.addEventListener('click', () => {
    studioState.style.customBgDataUrl = '';
    markCustomDirty();
    rerender();
  });

  root.querySelector('#xhsUploadFrameInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readUploadedImageAsDataUrl(file, { preserveAlpha: true, maxEdge: 1440 });
      studioState.style.customFrameDataUrl = dataUrl;
      markCustomDirty();
      setBanner('已叠加自定义透明边框图层，可点击「保存为我的模板」长期复用', 'ok');
      rerender();
    } catch (err) {
      setBanner(err.message || '透明边框载入失败', 'error');
    }
  });
  root.querySelector('#xhsClearFrameBtn')?.addEventListener('click', () => {
    studioState.style.customFrameDataUrl = '';
    markCustomDirty();
    rerender();
  });
  root.querySelectorAll('[data-xhs-fscope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.style.frameScope = btn.dataset.xhsFscope;
      markCustomDirty();
      rerender();
    });
  });

  root.querySelector('#xhsUploadCoverInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readUploadedImageAsDataUrl(file, { preserveAlpha: false, maxEdge: 1440 });
      studioState.draft.customCoverDataUrl = dataUrl;
      setBanner('已替换当前笔记的本地封面图', 'ok');
      rerender();
    } catch (err) {
      setBanner(err.message || '封面图载入失败', 'error');
    }
  });
  root.querySelector('#xhsClearCoverBtn')?.addEventListener('click', () => {
    studioState.draft.customCoverDataUrl = '';
    setBanner('已恢复文章默认封面图', 'ok');
    rerender();
  });

  // Brand & footer controls
  root.querySelector('#xhsShowLogo')?.addEventListener('change', (e) => {
    studioState.style.showLogo = e.target.checked;
    markCustomDirty();
    redraw();
  });
  root.querySelector('#xhsShowBadge')?.addEventListener('change', (e) => {
    studioState.style.showBadge = e.target.checked;
    markCustomDirty();
    redraw();
  });

  const bindTextStyle = (sel, key) => {
    root.querySelector(sel)?.addEventListener('input', (e) => {
      studioState.style[key] = e.target.value;
      markCustomDirty();
      scheduleRedraw();
    });
  };
  bindTextStyle('#xhsBrandName', 'brandName');
  bindTextStyle('#xhsKickerOverride', 'kickerOverride');
  bindTextStyle('#xhsFooterLeft', 'footerLeftOverride');
  bindTextStyle('#xhsFooterRight', 'footerRight');
  bindTextStyle('#xhsDetailFooterRight', 'detailFooterRight');

  // Save / Export / Import custom templates
  root.querySelector('#xhsSaveTplName')?.addEventListener('input', (e) => {
    studioState.saveNameInput = e.target.value;
  });

  root.querySelector('#xhsSaveTplBtn')?.addEventListener('click', async () => {
    const name = String(studioState.saveNameInput || '').trim().slice(0, 24);
    if (!name) {
      setBanner('请先输入自定义模板名称（例如：我的黑金周刊）', 'error');
      root.querySelector('#xhsSaveTplName')?.focus();
      return;
    }
    const existing = (studioState.customTemplates || []).find((t) => t.name === name);
    const id = existing ? existing.id : `custom_${Date.now()}`;
    const saved = await idbPutTemplate({ id, name, style: studioState.style });
    studioState.customTemplates = [
      saved,
      ...(studioState.customTemplates || []).filter((t) => t.id !== saved.id),
    ];
    studioState.activeTemplateId = saved.id;
    setBanner(`已保存自定义模板「${saved.name}」，以后可一键套用`, 'ok');
    rerender();
  });

  root.querySelector('#xhsExportTplsBtn')?.addEventListener('click', () => {
    const list = studioState.customTemplates || [];
    if (!list.length) {
      setBanner('暂无已保存的自定义模板，请先保存至少 1 套模板再导出', 'warn');
      return;
    }
    downloadJsonFile(
      { version: 1, exportedAt: new Date().toISOString(), templates: list },
      `DopeMusicCN_XHS_Templates_${new Date().toISOString().slice(0, 10)}.json`
    );
    setBanner(`已导出 ${list.length} 套自定义模板备份文件`, 'ok');
  });

  root.querySelector('#xhsImportTplsInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const arr = Array.isArray(parsed?.templates) ? parsed.templates : Array.isArray(parsed) ? parsed : [];
      if (!arr.length) throw new Error('JSON 文件中未找到有效模板');
      let imported = 0;
      for (const item of arr.slice(0, 30)) {
        if (!item || !item.name || !item.style) continue;
        const saved = await idbPutTemplate({
          id: item.id && String(item.id).startsWith('custom_') ? item.id : `custom_${Date.now()}_${imported}`,
          name: item.name,
          style: item.style,
        });
        studioState.customTemplates = [
          saved,
          ...(studioState.customTemplates || []).filter((t) => t.id !== saved.id),
        ];
        imported += 1;
      }
      if (!imported) throw new Error('模板格式不合法');
      setBanner(`成功导入 ${imported} 套自定义模板`, 'ok');
      rerender();
    } catch (err) {
      setBanner(err.message || '导入模板失败，请确认 JSON 文件有效', 'error');
    }
  });

  // Live card text edits
  root.querySelector('#xhsCardHeadline')?.addEventListener('input', (e) => {
    studioState.draft.cardHeadline = e.target.value;
    scheduleRedraw();
  });
  root.querySelector('#xhsCardSub')?.addEventListener('input', (e) => {
    studioState.draft.cardSub = e.target.value;
    scheduleRedraw();
  });
  root.querySelector('#xhsDetailLines')?.addEventListener('input', (e) => {
    studioState.draft.detailLines = e.target.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    scheduleRedraw();
  });

  // Live copy edits
  root.querySelector('#xhsPostTitle')?.addEventListener('input', (e) => {
    studioState.draft.xhsTitle = e.target.value;
    refreshComplianceUi();
  });
  root.querySelector('#xhsPostBody')?.addEventListener('input', (e) => {
    studioState.draft.xhsBody = e.target.value;
    refreshComplianceUi();
  });
  root.querySelector('#xhsPostTags')?.addEventListener('input', (e) => {
    studioState.draft.xhsTags = e.target.value;
    refreshComplianceUi();
  });

  // Reset text for current item (keeps custom template!)
  root.querySelector('#xhsRegenerateBtn')?.addEventListener('click', () => {
    const match =
      rawList.find((it) => (it.url || it.id || it.title) === studioState.selectedKey) ||
      visible[0];
    if (match) {
      studioState.draft = buildXhsDraftFromItem(match, ch);
      rerender();
      setBanner('已重置当前条目的默认文字与文案（保留当前模板样式）', 'ok');
    }
  });

  // Download single current slide
  const slugify = (s) =>
    String(s || 'dopemusiccn')
      .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28) || 'dopemusiccn';

  root.querySelector('#xhsDownloadCurBtn')?.addEventListener('click', async () => {
    if (!canvas) return;
    const single = isSingleSlideChannel(studioState.draft.channel);
    const idx = single ? 0 : studioState.draft.slideIndex;
    await renderXhsCanvas(canvas, studioState.draft, studioState.style, idx);
    if (single) {
      downloadCanvasPng(canvas, `XHS_${slugify(studioState.draft.cardHeadline)}.png`);
      setBanner('已导出 1080×1440 高清新闻单图 PNG（含新闻详情）', 'ok');
    } else {
      const suffix = idx === 0 ? '01_cover' : '02_detail';
      downloadCanvasPng(canvas, `XHS_${slugify(studioState.draft.cardHeadline)}_${suffix}.png`);
      setBanner(`已导出 1080×1440 高清 PNG（${idx === 0 ? '封面图' : '详情卡'}）`, 'ok');
    }
  });

  // Download full set (1 PNG for official news, 2 PNGs for other channels)
  root.querySelector('#xhsDownloadBothBtn')?.addEventListener('click', async () => {
    if (!canvas) return;
    const base = slugify(studioState.draft.cardHeadline);
    if (isSingleSlideChannel(studioState.draft.channel)) {
      await renderXhsCanvas(canvas, studioState.draft, studioState.style, 0);
      downloadCanvasPng(canvas, `XHS_${base}.png`);
      setBanner('已导出 1080×1440 高清新闻单图 PNG（含新闻详情）', 'ok');
      return;
    }
    const prevIdx = studioState.draft.slideIndex;
    await renderXhsCanvas(canvas, studioState.draft, studioState.style, 0);
    downloadCanvasPng(canvas, `XHS_${base}_01_cover.png`);
    await new Promise((r) => setTimeout(r, 260));
    await renderXhsCanvas(canvas, studioState.draft, studioState.style, 1);
    downloadCanvasPng(canvas, `XHS_${base}_02_detail.png`);
    await renderXhsCanvas(canvas, studioState.draft, studioState.style, prevIdx);
    setBanner('已依次导出全套 2 张 1080×1440 高清小红书图文（封面 + 详情卡）', 'ok');
  });

  // Clipboard helpers
  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      setBanner(`已复制${label}，可直接粘贴到小红书发布页`, 'ok');
    } catch {
      setBanner('浏览器限制自动复制，请手动全选复制文本框内容', 'warn');
    }
  }

  root.querySelector('#xhsCopyTitleBtn')?.addEventListener('click', () => {
    copyText(studioState.draft.xhsTitle, '小红书标题');
  });
  root.querySelector('#xhsCopyBodyBtn')?.addEventListener('click', () => {
    copyText(`${studioState.draft.xhsBody}\n\n${studioState.draft.xhsTags}`, '正文与话题标签');
  });
  root.querySelector('#xhsCopyAllBtn')?.addEventListener('click', () => {
    copyText(
      `${studioState.draft.xhsTitle}\n\n${studioState.draft.xhsBody}\n\n${studioState.draft.xhsTags}`,
      '标题 + 正文 + 标签'
    );
  });
}

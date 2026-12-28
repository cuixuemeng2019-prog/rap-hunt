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

const ADMIN_EMAIL = 'cuixuemeng2019@gmail.com';
const CHANNELS = {
  news: { label: '官方资讯', commentType: 'news' },
  flash: { label: '实时X', commentType: 'flash' },
  releases: { label: '音乐分享', commentType: 'release' },
  reviews: { label: '乐评解析', commentType: 'review' },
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
  activeView: 'overview', // 'overview' | 'content' | 'users' | 'comments'
  scraped: { news: [], flash: [], releases: [], reviews: [] },
  cmsItems: [],
  users: [],
  comments: [],
  banner: { text: '', type: 'ok' },
  contentFilter: { channel: 'news', status: 'all', q: '', limit: 40 },
  userFilter: { status: 'all', q: '' },
  commentFilter: { channel: 'all', status: 'all', q: '', authorId: '', authorLabel: '' },
  editor: null, // { kind: 'custom' | 'override', docId: string|null, existingDoc: object|null, scrapedItem: object|null }
  editingUser: null,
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
    } else if (b.type === 'text' && b.content) {
      parts.push(String(b.content).trim());
    }
  }
  if (parts.length) return parts.join('\n\n').slice(0, 30000);
  return String(item.summary || '').trim().slice(0, 30000);
}

const DELETED_TAG = '__deleted__';

function isCmsDocDeleted(docItem) {
  return Boolean(docItem && docItem.hidden === true && Array.isArray(docItem.tags) && docItem.tags.includes(DELETED_TAG));
}

function visibleTagsOf(tags) {
  return (Array.isArray(tags) ? tags : []).filter((t) => t && t !== DELETED_TAG);
}

function getDeletedKeySet() {
  const set = new Set();
  for (const c of state.cmsItems) {
    if (c.mode === 'override' && c.sourceUrl && isCmsDocDeleted(c)) {
      set.add(`${c.channel}::${c.sourceUrl}`);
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
    .filter((t) => t && t !== DELETED_TAG)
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

async function loadAllAdminData({ silent = false } = {}) {
  if (!state.isAdmin || !db) return;
  const syncBtn = document.getElementById('adminSyncBtn');
  if (syncBtn) {
    syncBtn.disabled = true;
    syncBtn.textContent = '同步中…';
  }

  try {
    const [news, flash, releases, reviews, cmsSnap, usersSnap, privSnap, commentsSnap] = await Promise.all([
      loadJsonSafe('./data/news.json'),
      loadJsonSafe('./data/flash.json'),
      loadJsonSafe('./data/releases.json'),
      loadJsonSafe('./data/reviews.json'),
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
  const scrapedTotal = activeNews + activeFlash + activeReleases + activeReviews;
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
        <div class="kpi-sub">资讯 ${activeNews} · X推 ${activeFlash} · 音乐 ${activeReleases} · 乐评 ${activeReviews}</div>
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
      overrideMap.set(`${docItem.channel}::${docItem.sourceUrl}`, docItem);
    }
  }

  const rows = [];
  if (channelFilter === 'cms_only') {
    for (const c of state.cmsItems) {
      const deleted = isCmsDocDeleted(c);
      rows.push({
        rowKey: c.id,
        kind: c.mode,
        channel: c.channel,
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
      if (c.mode !== 'custom' || c.channel !== ch) continue;
      const deleted = isCmsDocDeleted(c);
      rows.push({
        rowKey: c.id,
        kind: 'custom',
        channel: ch,
        cmsDoc: c,
        scrapedItem: null,
        title: c.title || '(无标题)',
        summary: c.summary || '',
        source: c.source || 'DopeMusicCN 编辑部',
        image: c.image || '',
        tags: visibleTagsOf(c.tags),
        sourceUrl: c.sourceUrl || '',
        publishedAt: c.publishedAt || '',
        sortMs: timestampToMs(c.publishedAt || c.createdAt),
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

  rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.sortMs - a.sortMs);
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
      const hay = `${r.title} ${r.summary} ${r.source} ${(r.tags || []).join(' ')} ${r.sourceUrl}`.toLowerCase();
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
    { key: 'cms_only', label: `仅看后台编辑 / 原创 (${activeCmsCount})` },
  ];

  root.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">内容与新闻管理</h1>
        <p class="view-subtitle">支持发布原创文章，以及对抓取的资讯、实时X与音乐条目进行编辑、置顶、隐藏、删除或还原</p>
      </div>
      <div class="view-actions">
        <button type="button" id="contentNewPostBtn" class="admin-primary-btn">＋ 发布原创内容</button>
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
        channel: row.channel,
        mode: 'override',
        sourceUrl: srcUrl,
        title: String(row.title || '无标题').trim().slice(0, 220) || '无标题',
        summary: String(row.summary || '').trim().slice(0, 600),
        source: String(row.source || '').trim().slice(0, 80),
        image: sanitizeHttpsUrl(row.image || ''),
        tags: (Array.isArray(row.tags) ? row.tags : []).map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 10),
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
    await deleteCmsDoc(row.cmsDoc.id, '确认永久删除这篇原创文章吗？删除后无法恢复。', '已永久删除原创文章并同步至前台');
    return;
  }

  if (!confirm('确认删除这条信息吗？删除后将从前台网站和管理列表中移除（可在“已删除”回收站中恢复）。')) {
    return;
  }

  try {
    if (row.cmsDoc) {
      const updates = {
        hidden: true,
        pinned: false,
        published: true,
        tags: [DELETED_TAG],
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
      const docId = makeOverrideDocId(row.channel, srcUrl);
      const payload = {
        channel: row.channel,
        mode: 'override',
        sourceUrl: srcUrl,
        title: String(row.title || row.scrapedItem?.title || '无标题').trim().slice(0, 220) || '无标题',
        summary: String(row.summary || row.scrapedItem?.summary || '').trim().slice(0, 600),
        source: String(row.source || row.scrapedItem?.source || '').trim().slice(0, 80),
        image: sanitizeHttpsUrl(row.image || row.scrapedItem?.image || ''),
        tags: [DELETED_TAG],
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
      const cleanTags = visibleTagsOf(row.cmsDoc.tags);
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
  if (!wrap || !img) return;
  const clean = sanitizeHttpsUrl(urlStr);
  if (clean) {
    img.src = clean;
    wrap.classList.remove('is-hidden');
  } else {
    img.src = '';
    wrap.classList.add('is-hidden');
  }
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
  state.editor = { kind, docId, existingDoc, scrapedItem, channel: values.channel || 'news' };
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

  chEl.value = values.channel || 'news';
  chEl.disabled = Boolean(channelLocked);
  srcEl.value = values.source || '';
  titleEl.value = values.title || '';
  sumEl.value = values.summary || '';
  imgEl.value = values.image || '';
  tagsEl.value = visibleTagsOf(values.tags).join(', ');
  pubAtEl.value = toDatetimeLocalValue(values.publishedAt || Date.now());
  srcUrlEl.value = values.sourceUrl || '';
  srcUrlEl.readOnly = Boolean(sourceUrlLocked);
  bodyEl.value = values.bodyText || '';
  pubChk.checked = values.published !== false;
  pinChk.checked = Boolean(values.pinned);
  hidChk.checked = Boolean(values.hidden);

  document.getElementById('cmsBodyCounter').textContent = `${bodyEl.value.length} / 30000`;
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
  openCmsEditorDrawer({
    kind: 'custom',
    docId: null,
    existingDoc: null,
    scrapedItem: null,
    modeTag: '原创发布',
    heading: '发布原创内容',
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
      published: true,
      pinned: false,
      hidden: false,
    },
  });
}

function openCmsEditorForExistingCustom(cmsDoc) {
  openCmsEditorDrawer({
    kind: 'custom',
    docId: cmsDoc.id,
    existingDoc: cmsDoc,
    scrapedItem: null,
    modeTag: '原创编辑',
    heading: '编辑原创内容',
    channelLocked: true,
    sourceUrlLocked: true,
    revertBtnLabel: '',
    canDelete: true,
    values: {
      channel: cmsDoc.channel,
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
  const sourceUrl = existingOverride?.sourceUrl || scrapedItem?.url || '';
  const initialBody =
    existingOverride && existingOverride.bodyText
      ? existingOverride.bodyText
      : extractBodyTextFromScraped(scrapedItem);
  const wasDeleted = isCmsDocDeleted(existingOverride);

  openCmsEditorDrawer({
    kind: 'override',
    docId: existingOverride ? existingOverride.id : makeOverrideDocId(channel, sourceUrl),
    existingDoc: existingOverride || null,
    scrapedItem,
    modeTag: wasDeleted ? '已删除条目（保存即可恢复）' : existingOverride ? '修订抓取内容（已有覆盖）' : '修订抓取内容',
    heading: '编辑新闻 / 资讯条目',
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
  const source = document.getElementById('cmsSource').value.trim();
  const title = document.getElementById('cmsTitle').value.trim();
  const summary = document.getElementById('cmsSummary').value.trim();
  const rawImage = document.getElementById('cmsImage').value.trim();
  const tags = parseTagsInput(document.getElementById('cmsTags').value);
  const publishedAt = fromDatetimeLocalValue(document.getElementById('cmsPublishedAt').value);
  const rawSourceUrl = document.getElementById('cmsSourceUrl').value.trim();
  const bodyText = document.getElementById('cmsBodyText').value.trim();
  const published = document.getElementById('cmsPublished').checked;
  const pinned = document.getElementById('cmsPinned').checked;
  const hidden = document.getElementById('cmsHidden').checked;

  if (!hidden && (!title || title.length > 220)) {
    setEditorAlert('请输入 1–220 字的有效文章标题。');
    return;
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
    setEditorAlert('原文参考链接必须是合法的 http:// 或 https:// 地址（或留空）。');
    return;
  }
  if (kind === 'override' && rawSourceUrl.length < 8) {
    setEditorAlert('修订抓取内容需要保留有效的原始链接。');
    return;
  }
  if (bodyText.length > 30000) {
    setEditorAlert('正文内容不能超过 30000 字。');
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
        channel,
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
            ? '原创内容已发布至前台站点'
            : '原创内容已存入草稿箱'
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
  document.getElementById('cmsImage')?.addEventListener('input', (e) => updateImagePreview(e.target.value));
  document.getElementById('cmsBodyText')?.addEventListener('input', (e) => {
    const c = document.getElementById('cmsBodyCounter');
    if (c) c.textContent = `${e.target.value.length} / 30000`;
  });
  document.getElementById('cmsDeleteBtn')?.addEventListener('click', () => {
    if (!state.editor) return;
    const { kind, existingDoc, scrapedItem, channel, docId } = state.editor;
    deleteContentRow({
      rowKey: docId,
      kind,
      channel: channel || existingDoc?.channel || document.getElementById('cmsChannel')?.value || 'news',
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

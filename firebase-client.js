import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

const ADMIN_EMAIL = 'cuixuemeng2019@gmail.com';
const CHANNEL_LABELS = {
  news: '新闻',
  flash: '实时X推',
  release: '音乐分享',
  review: '音乐评论',
};

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

let app = null;
let auth = null;
let db = null;
let initPromise = null;
let initError = null;
let cmsCache = [];
let cmsLoaded = false;
let cmsFetchPromise = null;

const authState = {
  ready: false,
  user: null,
  profile: null,
  needsRegistration: false,
  isAdmin: false,
  authTab: 'profile',
  adminTab: 'comments',
  adminComments: [],
  adminUsers: [],
  adminLoaded: false,
  myComments: [],
  popupFallbackUrl: '',
  authMessage: '',
  authError: '',
  adminMessage: '',
  adminError: '',
  lastMount: null,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SAFE_HTTPS_URL_RE = /^https:\/\/[A-Za-z0-9_-]+([.][A-Za-z0-9_-]+)*(:[0-9]{1,5})?([/?#][^\s"'<>]*)?$/;

function sanitizeOptionalUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 2048) return '';
  const normalized = /^https:\/\//i.test(s) ? `https://${s.slice(8)}` : s;
  return SAFE_HTTPS_URL_RE.test(normalized) ? normalized : '';
}

function getInitial(name) {
  const s = String(name || '').trim();
  return s ? s.slice(0, 1).toUpperCase() : 'U';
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
  if (!ms) return '刚刚';
  const diff = Date.now() - ms;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ms);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day} ${hh}:${mm}`;
}

function isAdminUser(u) {
  return Boolean(u && u.email === ADMIN_EMAIL && u.emailVerified);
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
    return '权限不足或账号已被限制操作，请刷新页面后重试。';
  }
  if (msg.includes('the client is offline') || msg.includes('unavailable')) {
    return '当前网络暂时无法连接云端数据库，请稍后重试。';
  }
  return fallback;
}

function dispatchAuthEvent(name) {
  window.dispatchEvent(
    new CustomEvent(name, {
      detail: {
        ready: authState.ready,
        signedIn: Boolean(authState.user),
        registered: Boolean(authState.profile),
        needsRegistration: authState.needsRegistration,
        isAdmin: authState.isAdmin,
        user: authState.user
          ? {
              uid: authState.user.uid,
              displayName: authState.profile?.displayName || authState.user.displayName || '',
              photoURL: authState.profile?.photoURL || authState.user.photoURL || '',
              status: authState.profile?.status || 'active',
            }
          : null,
      },
    })
  );
}

function normalizeLocalhostForAuth() {
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return false;
  }
  return true;
}

function buildAuthPageUrl(mode = '') {
  const params = new URLSearchParams();
  if (mode) params.set('mode', mode);
  const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next && !next.includes('auth.html')) {
    params.set('next', next);
  }
  const qs = params.toString();
  return qs ? `./auth.html?${qs}` : './auth.html';
}

function goToAuthPage(mode = '') {
  window.location.href = buildAuthPageUrl(mode);
}

async function ensureInitialized() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const resp = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} loading firebase-applet-config.json`);
      }
      const firebaseConfig = await resp.json();
      app = initializeApp(firebaseConfig);
      db = firebaseConfig.firestoreDatabaseId
        ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
        : getFirestore(app);
      auth = getAuth(app);

      onAuthStateChanged(auth, async (user) => {
        authState.user = user || null;
        authState.isAdmin = isAdminUser(user);
        authState.profile = null;
        authState.needsRegistration = false;
        authState.myComments = [];
        authState.adminComments = [];
        authState.adminUsers = [];
        authState.adminLoaded = false;
        authState.authError = '';
        authState.popupFallbackUrl = '';

        if (user && user.emailVerified) {
          await loadCurrentProfile(user);
        }

        authState.ready = true;
        updateHeaderAuthUI();
        renderAuthModalBody();
        if (authState.lastMount) {
          mountDrawerComments(authState.lastMount);
        }
        dispatchAuthEvent('dopeauth:change');
      });

      authState.ready = true;
      updateHeaderAuthUI();
      dispatchAuthEvent('dopeauth:ready');
      loadPublishedCmsItems({ force: true });
    } catch (err) {
      initError = err;
      authState.ready = true;
      console.error('Firebase initialization failed:', err);
      updateHeaderAuthUI();
      dispatchAuthEvent('dopeauth:ready');
    }
  })();
  return initPromise;
}

async function loadPublishedCmsItems({ force = false } = {}) {
  await ensureInitialized();
  if (!db) return [];
  if (!force && cmsLoaded) return cmsCache;
  if (cmsFetchPromise && !force) return cmsFetchPromise;

  cmsFetchPromise = (async () => {
    try {
      const q = query(collection(db, 'cms_items'), where('published', '==', true), limit(200));
      const snap = await getDocs(q);
      cmsCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      cmsLoaded = true;
      window.dispatchEvent(new CustomEvent('dopecms:ready', { detail: { items: cmsCache } }));
      return cmsCache;
    } catch (err) {
      console.warn('CMS overlay load skipped:', err instanceof Error ? err.message : String(err));
      return cmsCache;
    } finally {
      cmsFetchPromise = null;
    }
  })();
  return cmsFetchPromise;
}

async function loadCurrentProfile(user) {
  const path = `users/${user.uid}`;
  try {
    let snap;
    try {
      snap = await getDocFromServer(doc(db, 'users', user.uid));
    } catch (serverErr) {
      const msg = serverErr instanceof Error ? serverErr.message : String(serverErr || '');
      if (msg.includes('the client is offline')) {
        console.warn('Firestore offline check hint: Firebase config or network unavailable.');
      }
      snap = await getDoc(doc(db, 'users', user.uid));
    }
    if (snap.exists()) {
      authState.profile = { id: snap.id, ...snap.data() };
      authState.needsRegistration = false;
    } else if (user.emailVerified && user.email && user.displayName) {
      // Auto-complete atomic registration when returning from email verification link
      await user.getIdToken(true);
      const displayName = String(user.displayName).trim().slice(0, 50);
      const photoURL = sanitizeOptionalUrl(user.photoURL || '');
      const batch = writeBatch(db);
      batch.set(doc(db, 'users', user.uid), {
        uid: user.uid,
        displayName,
        bio: '',
        photoURL,
        role: 'user',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users_private', user.uid), {
        uid: user.uid,
        email: user.email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      const created = await getDoc(doc(db, 'users', user.uid));
      if (created.exists()) {
        authState.profile = { id: created.id, ...created.data() };
        authState.needsRegistration = false;
      } else {
        authState.needsRegistration = true;
      }
    } else {
      authState.profile = null;
      authState.needsRegistration = true;
      authState.authTab = 'profile';
    }
  } catch (err) {
    authState.authError = formatUserFacingError(err, '读取账户资料失败');
    handleFirestoreError(err, OperationType.GET, path);
  }
}

function updateHeaderAuthUI() {
  const authBtn = document.getElementById('authActionBtn');
  const adminBtn = document.getElementById('adminPanelBtn');

  if (adminBtn) {
    adminBtn.classList.toggle('is-hidden', !authState.isAdmin);
  }
  if (!authBtn) return;

  if (!authState.user) {
    authBtn.classList.remove('is-signed-in');
    authBtn.innerHTML = '登录 / 注册';
    authBtn.title = '前往登录或注册页面';
    return;
  }

  if (!authState.user.emailVerified) {
    authBtn.classList.remove('is-signed-in');
    authBtn.innerHTML = '待验证邮箱';
    authBtn.title = '点击完成邮箱验证';
    return;
  }

  const label =
    authState.profile?.displayName ||
    authState.user.displayName ||
    (authState.needsRegistration ? '完善资料' : '已登录');
  const photo = sanitizeOptionalUrl(authState.profile?.photoURL || authState.user.photoURL);
  const avatarHtml = photo
    ? `<img src="${escapeHtml(photo)}" alt="" class="auth-header-avatar" referrerpolicy="no-referrer" />`
    : `<span class="auth-header-initial" aria-hidden="true">${escapeHtml(getInitial(label))}</span>`;

  authBtn.classList.add('is-signed-in');
  authBtn.innerHTML = `${avatarHtml}<span class="auth-header-name">${escapeHtml(label.slice(0, 10))}</span>`;
  authBtn.title = authState.needsRegistration ? '完成社区注册资料' : `账号中心 · ${label}`;
}

async function handleGoogleSignIn() {
  if (!normalizeLocalhostForAuth()) return;
  await ensureInitialized();
  if (!auth) {
    authState.authError = '认证服务尚未就绪，请刷新页面后重试。';
    renderAuthModalBody();
    return;
  }

  authState.authError = '';
  authState.authMessage = '';
  authState.popupFallbackUrl = '';
  renderAuthModalBody();

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    await signInWithPopup(auth, provider);
    if (!authState.needsRegistration) {
      authState.authMessage = '登录成功';
    }
  } catch (err) {
    const code = err?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain'
    ) {
      authState.popupFallbackUrl = window.location.href;
      authState.authError =
        code === 'auth/unauthorized-domain'
          ? '当前域名尚未完成授权，请在新标签页打开部署地址或稍后重试。'
          : '登录弹窗被拦截或已关闭，请点击下方链接在新标签页打开并重试登录。';
    } else {
      authState.authError = `登录失败：${err?.message || '请稍后重试'}`;
    }
  }
  renderAuthModalBody();
}

async function handleSignOut() {
  if (!auth) return;
  try {
    await signOut(auth);
    closeAdminModal();
    closeAuthModal();
  } catch (err) {
    authState.authError = `退出失败：${err?.message || '请稍后重试'}`;
    renderAuthModalBody();
  }
}

async function handleRegistrationSubmit(e) {
  e.preventDefault();
  const user = auth?.currentUser;
  if (!user) return;

  const form = e.currentTarget;
  const displayName = String(form.displayName?.value || '').trim();
  const bio = String(form.bio?.value || '').trim();

  if (!displayName || displayName.length > 50) {
    authState.authError = '昵称长度需在 1 到 50 个字符之间。';
    renderAuthModalBody();
    return;
  }
  if (bio.length > 160) {
    authState.authError = '个人简介最多 160 个字符。';
    renderAuthModalBody();
    return;
  }

  authState.authError = '';
  authState.authMessage = '';
  const submitBtn = form.querySelector('button[type="submit"]');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '保存中…';
  }

  const photoURL = sanitizeOptionalUrl(user.photoURL || '');
  let opPath = `users/${user.uid}`;

  try {
    if (!authState.profile) {
      if (!user.emailVerified || !user.email) {
        authState.authError = '当前 Google 账号邮箱未通过验证，暂无法完成注册。';
        renderAuthModalBody();
        return;
      }
      opPath = `users/${user.uid},users_private/${user.uid}`;
      const batch = writeBatch(db);
      batch.set(doc(db, 'users', user.uid), {
        uid: user.uid,
        displayName,
        bio,
        photoURL,
        role: 'user',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users_private', user.uid), {
        uid: user.uid,
        email: user.email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      authState.authMessage = '注册完成！现在可以在新闻、实时X推与音乐页面发表评论了。';
    } else if (authState.profile.status === 'muted') {
      authState.authError = '你的账号已被禁言，暂时无法修改个人资料。';
      renderAuthModalBody();
      return;
    } else {
      await updateDoc(doc(db, 'users', user.uid), {
        displayName,
        bio,
        photoURL: sanitizeOptionalUrl(authState.profile.photoURL || ''),
        updatedAt: serverTimestamp(),
      });
      authState.authMessage = '资料已更新';
    }
    await loadCurrentProfile(user);
    updateHeaderAuthUI();
    if (authState.lastMount) {
      mountDrawerComments(authState.lastMount);
    }
    dispatchAuthEvent('dopeauth:change');
  } catch (err) {
    authState.authError = formatUserFacingError(err, '保存资料失败，请稍后重试。');
    handleFirestoreError(err, OperationType.WRITE, opPath);
  } finally {
    renderAuthModalBody();
  }
}

async function loadMyComments() {
  const user = auth?.currentUser;
  if (!user || !db) return;
  try {
    const q = query(collection(db, 'comments'), where('authorId', '==', user.uid), limit(100));
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    list.sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
    authState.myComments = list;
  } catch (err) {
    authState.authError = formatUserFacingError(err, '加载我的评论失败');
    handleFirestoreError(err, OperationType.LIST, 'comments');
  }
  renderAuthModalBody();
}

function openAuthModal({ tab = 'profile' } = {}) {
  const overlay = document.getElementById('authModalOverlay');
  const modal = document.getElementById('authModal');
  if (!overlay || !modal) return;
  authState.authTab = tab;
  authState.authError = '';
  authState.authMessage = '';
  if (window.self !== window.top && !authState.user) {
    authState.popupFallbackUrl = window.location.href;
  }
  renderAuthModalBody();
  overlay.classList.add('is-open');
  overlay.setAttribute('aria-hidden', 'false');
  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
  modal.removeAttribute('inert');
  if (authState.user && tab === 'mycomments') {
    loadMyComments();
  }
}

function closeAuthModal() {
  const overlay = document.getElementById('authModalOverlay');
  const modal = document.getElementById('authModal');
  if (!overlay || !modal) return;
  overlay.classList.remove('is-open');
  overlay.setAttribute('aria-hidden', 'true');
  modal.classList.remove('is-open');
  modal.setAttribute('aria-hidden', 'true');
  modal.setAttribute('inert', '');
}

function renderAuthModalBody() {
  const body = document.getElementById('authModalBody');
  const titleEl = document.getElementById('authModalTitle');
  if (!body) return;

  if (initError) {
    body.innerHTML = `<div class="modal-alert modal-alert--error">云端认证服务加载失败，请刷新页面后重试。</div>`;
    return;
  }

  const alertHtml = [
    authState.authError ? `<div class="modal-alert modal-alert--error">${escapeHtml(authState.authError)}</div>` : '',
    authState.authMessage ? `<div class="modal-alert modal-alert--ok">${escapeHtml(authState.authMessage)}</div>` : '',
  ].join('');

  if (!authState.user) {
    if (titleEl) titleEl.textContent = '注册 / 登录 DopeMusicCN';
    const fallbackHtml = authState.popupFallbackUrl
      ? `<a href="${escapeHtml(authState.popupFallbackUrl)}" target="_blank" rel="noopener noreferrer" class="modal-fallback-link">Open in Browser to Sign In（在新标签页打开以完成登录）</a>`
      : '';
    body.innerHTML = `
      ${alertHtml}
      <div class="auth-welcome">
        <p class="auth-welcome-lead">使用 Google 账号一键登录并创建你的乐迷昵称，即可在新闻、实时X推、音乐分享与音乐评论下参与讨论。</p>
        <button type="button" id="googleSignInBtn" class="auth-google-btn">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/>
            <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/>
            <path fill="#FBBC05" d="M5.27 14.29A7.12 7.12 0 0 1 4.9 12c0-.79.14-1.57.37-2.29V6.62H1.29A11.96 11.96 0 0 0 0 12c0 1.92.46 3.74 1.29 5.38l3.98-3.09z"/>
            <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/>
          </svg>
          <span>使用 Google 账号继续</span>
        </button>
        ${fallbackHtml}
        <p class="auth-welcome-note">仅使用公开昵称与头像参与社区讨论，你的邮箱地址不会对其他用户公开。</p>
      </div>
    `;
    body.querySelector('#googleSignInBtn')?.addEventListener('click', handleGoogleSignIn);
    return;
  }

  if (titleEl) {
    titleEl.textContent = authState.needsRegistration ? '完善社区注册资料' : '账号中心';
  }

  const tabsHtml = authState.needsRegistration
    ? ''
    : `
      <div class="modal-tabs" role="tablist">
        <button type="button" class="modal-tab ${authState.authTab === 'profile' ? 'is-active' : ''}" data-auth-tab="profile">个人资料</button>
        <button type="button" class="modal-tab ${authState.authTab === 'mycomments' ? 'is-active' : ''}" data-auth-tab="mycomments">我的评论</button>
      </div>
    `;

  const statusBadge = authState.profile?.status === 'muted'
    ? `<span class="status-pill status-pill--danger">已禁言</span>`
    : authState.profile
    ? `<span class="status-pill status-pill--ok">正常</span>`
    : `<span class="status-pill">待完善注册</span>`;

  const adminBadge = authState.isAdmin ? `<span class="status-pill status-pill--admin">管理员</span>` : '';

  let contentHtml = '';
  if (authState.authTab === 'mycomments' && !authState.needsRegistration) {
    const itemsHtml = authState.myComments.length
      ? authState.myComments
          .map(
            (c) => `
              <article class="modal-comment-row">
                <div class="modal-comment-meta">
                  <span class="channel-chip">${escapeHtml(CHANNEL_LABELS[c.itemType] || '内容')}</span>
                  <span class="modal-comment-title">${escapeHtml(c.itemTitle || '')}</span>
                  ${c.status === 'hidden' ? `<span class="status-pill status-pill--danger">已隐藏</span>` : ''}
                  <span class="meta-mono">${escapeHtml(formatDateTime(c.createdAt))}</span>
                </div>
                <p class="modal-comment-text">${escapeHtml(c.content || '')}</p>
                <div class="modal-comment-actions">
                  <button type="button" class="comment-inline-btn comment-inline-btn--danger" data-del-my-comment="${escapeHtml(c.id)}">删除</button>
                </div>
              </article>
            `
          )
          .join('')
      : `<p class="modal-empty">你还没有发表过评论。</p>`;
    contentHtml = `<div class="modal-comment-list">${itemsHtml}</div>`;
  } else {
    const currentName = authState.profile?.displayName || authState.user.displayName || '';
    const currentBio = authState.profile?.bio || '';
    const isMuted = authState.profile?.status === 'muted';
    contentHtml = `
      <div class="profile-account-summary">
        <div>
          <div class="profile-email">${escapeHtml(authState.user.email || '')}</div>
          <div class="profile-badges">${statusBadge} ${adminBadge}</div>
        </div>
        ${authState.isAdmin ? `<button type="button" id="openAdminFromAuth" class="icon-btn">打开管理后台</button>` : ''}
      </div>
      ${isMuted ? `<div class="modal-alert modal-alert--error">你的账号已被管理员禁言，暂时无法修改个人资料或发表评论。</div>` : ''}
      <form id="profileForm" class="auth-form">
        <label class="auth-field">
          <span>社区昵称（必填，1–50字）</span>
          <input type="text" name="displayName" maxlength="50" required value="${escapeHtml(currentName)}" ${isMuted ? 'disabled' : ''} placeholder="例如：BoomBap老炮" />
        </label>
        <label class="auth-field">
          <span>个人简介（选填，最多160字）</span>
          <textarea name="bio" maxlength="160" rows="3" ${isMuted ? 'disabled' : ''} placeholder="聊聊你喜欢的艺人、专辑或说唱厂牌">${escapeHtml(currentBio)}</textarea>
        </label>
        <div class="auth-form-actions">
          <button type="submit" class="primary-link-btn" ${isMuted ? 'disabled' : ''}>${authState.needsRegistration ? '完成注册' : '保存资料'}</button>
          <button type="button" id="signOutBtn" class="icon-btn">退出登录</button>
        </div>
      </form>
    `;
  }

  body.innerHTML = `${alertHtml}${tabsHtml}${contentHtml}`;

  body.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      authState.authTab = btn.dataset.authTab;
      renderAuthModalBody();
      if (authState.authTab === 'mycomments') loadMyComments();
    });
  });
  body.querySelector('#profileForm')?.addEventListener('submit', handleRegistrationSubmit);
  body.querySelector('#signOutBtn')?.addEventListener('click', handleSignOut);
  body.querySelector('#openAdminFromAuth')?.addEventListener('click', () => {
    closeAuthModal();
    window.location.href = './admin.html';
  });
  body.querySelectorAll('[data-del-my-comment]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delMyComment;
      if (!id || !confirm('确认删除这条评论吗？')) return;
      try {
        await deleteDoc(doc(db, 'comments', id));
        authState.myComments = authState.myComments.filter((c) => c.id !== id);
        if (authState.lastMount) mountDrawerComments(authState.lastMount);
        renderAuthModalBody();
      } catch (err) {
        authState.authError = formatUserFacingError(err, '删除评论失败');
        renderAuthModalBody();
        handleFirestoreError(err, OperationType.DELETE, `comments/${id}`);
      }
    });
  });
}

async function mountDrawerComments(opts) {
  authState.lastMount = opts || null;
  const container = opts?.container || document.getElementById('drawerCommentsMount');
  if (!container) return;

  const itemId = String(opts?.itemId || '').trim();
  const itemType = String(opts?.itemType || 'news').trim();
  const itemTitle = String(opts?.itemTitle || '无标题').trim().slice(0, 220);

  if (!authState.ready) {
    container.innerHTML = `
      <div class="drawer-comments-head"><h3 class="drawer-comments-title">乐迷评论</h3></div>
      <p class="comment-status-note">正在连接评论区…</p>
    `;
    return;
  }

  if (initError) {
    container.innerHTML = `
      <div class="drawer-comments-head"><h3 class="drawer-comments-title">乐迷评论</h3></div>
      <p class="comment-status-note">评论服务暂不可用，请稍后刷新页面重试。</p>
    `;
    return;
  }

  if (!authState.user) {
    container.innerHTML = `
      <div class="drawer-comments-head">
        <h3 class="drawer-comments-title">乐迷评论</h3>
      </div>
      <div class="comment-auth-cta">
        <p>登录后查看并参与乐迷评论讨论</p>
        <button type="button" class="primary-link-btn" data-open-auth="1">登录 / 注册</button>
      </div>
    `;
    container.querySelector('[data-open-auth]')?.addEventListener('click', () => goToAuthPage());
    return;
  }

  if (!authState.user.emailVerified) {
    container.innerHTML = `
      <div class="drawer-comments-head">
        <h3 class="drawer-comments-title">乐迷评论</h3>
      </div>
      <div class="comment-auth-cta">
        <p>请先完成邮箱验证后参与评论</p>
        <button type="button" class="primary-link-btn" data-open-verify="1">去验证邮箱</button>
      </div>
    `;
    container.querySelector('[data-open-verify]')?.addEventListener('click', () => goToAuthPage('verify'));
    return;
  }

  if (!authState.profile) {
    container.innerHTML = `
      <div class="drawer-comments-head">
        <h3 class="drawer-comments-title">乐迷评论</h3>
      </div>
      <div class="comment-auth-cta">
        <p>完成社区昵称注册后即可查看与发表评论</p>
        <button type="button" class="primary-link-btn" data-open-auth="1">完善注册资料</button>
      </div>
    `;
    container.querySelector('[data-open-auth]')?.addEventListener('click', () => openAuthModal({ tab: 'profile' }));
    return;
  }

  container.innerHTML = `
    <div class="drawer-comments-head">
      <h3 class="drawer-comments-title">乐迷评论</h3>
      <span class="meta-mono" id="drawerCommentsCount">加载中…</span>
    </div>
    <div id="drawerCommentComposerSlot"></div>
    <div id="drawerCommentsList" class="comment-list"><p class="comment-status-note">正在加载评论…</p></div>
  `;

  const composerSlot = container.querySelector('#drawerCommentComposerSlot');
  if (authState.profile.status === 'muted') {
    composerSlot.innerHTML = `<div class="modal-alert modal-alert--error">你的账号已被管理员禁言，暂时无法发表评论。</div>`;
  } else {
    composerSlot.innerHTML = `
      <form class="comment-composer" id="drawerCommentForm">
        <textarea name="content" rows="3" maxlength="500" placeholder="说说你的看法…（最多 500 字）" required></textarea>
        <div class="comment-composer-foot">
          <span class="meta-mono" data-char-count="1">0 / 500</span>
          <button type="submit" class="primary-link-btn comment-submit-btn">发表评论</button>
        </div>
        <div class="comment-form-error is-hidden" data-comment-err="1"></div>
      </form>
    `;
    const textarea = composerSlot.querySelector('textarea');
    const counter = composerSlot.querySelector('[data-char-count]');
    textarea?.addEventListener('input', () => {
      if (counter) counter.textContent = `${textarea.value.length} / 500`;
    });
    composerSlot.querySelector('#drawerCommentForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = composerSlot.querySelector('[data-comment-err]');
      const btn = composerSlot.querySelector('button[type="submit"]');
      const text = String(textarea?.value || '').trim();
      if (!text || text.length > 500) {
        if (errBox) {
          errBox.textContent = '评论内容需在 1 到 500 字之间。';
          errBox.classList.remove('is-hidden');
        }
        return;
      }
      if (errBox) errBox.classList.add('is-hidden');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '发送中…';
      }
      try {
        await addDoc(collection(db, 'comments'), {
          itemId,
          itemType: CHANNEL_LABELS[itemType] ? itemType : 'news',
          itemTitle: itemTitle || 'DopeMusicCN',
          authorId: authState.user.uid,
          authorName: String(authState.profile.displayName || '乐迷').slice(0, 50),
          authorPhoto: sanitizeOptionalUrl(authState.profile.photoURL || ''),
          content: text,
          status: 'visible',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (textarea) textarea.value = '';
        if (counter) counter.textContent = '0 / 500';
        await loadDrawerCommentsList({ container, itemId, itemType, itemTitle });
      } catch (err) {
        if (errBox) {
          errBox.textContent = formatUserFacingError(err, '发表评论失败，请稍后重试。');
          errBox.classList.remove('is-hidden');
        }
        handleFirestoreError(err, OperationType.CREATE, 'comments');
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '发表评论';
        }
      }
    });
  }

  await loadDrawerCommentsList({ container, itemId, itemType, itemTitle });
}

async function loadDrawerCommentsList({ container, itemId, itemType, itemTitle }) {
  const listEl = container.querySelector('#drawerCommentsList');
  const countEl = container.querySelector('#drawerCommentsCount');
  if (!listEl || !db || !authState.user) return;

  try {
    const q = query(
      collection(db, 'comments'),
      where('itemId', '==', itemId),
      where('status', '==', 'visible'),
      limit(100)
    );
    const snap = await getDocs(q);
    if (!document.body.contains(listEl)) return;
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    rows.sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));

    if (countEl) countEl.textContent = `${rows.length} 条`;
    if (!rows.length) {
      listEl.innerHTML = `<p class="comment-status-note">暂无评论，来做第一个发言的乐迷吧。</p>`;
      return;
    }

    listEl.innerHTML = rows
      .map((c) => {
        const isMine = authState.user && c.authorId === authState.user.uid;
        const avatarPhoto = sanitizeOptionalUrl(c.authorPhoto);
        const avatarHtml = avatarPhoto
          ? `<img src="${escapeHtml(avatarPhoto)}" alt="" class="comment-avatar" referrerpolicy="no-referrer" />`
          : `<span class="comment-avatar comment-avatar--fallback">${escapeHtml(getInitial(c.authorName))}</span>`;
        const actions = [];
        if (authState.isAdmin) {
          actions.push(
            `<button type="button" class="comment-inline-btn" data-hide-comment="${escapeHtml(c.id)}">隐藏</button>`
          );
        }
        if (isMine || authState.isAdmin) {
          actions.push(
            `<button type="button" class="comment-inline-btn comment-inline-btn--danger" data-del-comment="${escapeHtml(c.id)}">删除</button>`
          );
        }
        return `
          <article class="comment-card">
            <div class="comment-card-head">
              <div class="comment-author-wrap">
                ${avatarHtml}
                <span class="comment-author-name">${escapeHtml(c.authorName || '乐迷')}</span>
              </div>
              <span class="meta-mono">${escapeHtml(formatDateTime(c.createdAt))}</span>
            </div>
            <p class="comment-body-text">${escapeHtml(c.content || '')}</p>
            ${actions.length ? `<div class="comment-actions">${actions.join('')}</div>` : ''}
          </article>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-hide-comment]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.hideComment;
        if (!id || !authState.isAdmin) return;
        try {
          await updateDoc(doc(db, 'comments', id), {
            status: 'hidden',
            updatedAt: serverTimestamp(),
          });
          await loadDrawerCommentsList({ container, itemId, itemType, itemTitle });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `comments/${id}`);
        }
      });
    });

    listEl.querySelectorAll('[data-del-comment]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.delComment;
        if (!id || !confirm('确认删除这条评论吗？')) return;
        try {
          await deleteDoc(doc(db, 'comments', id));
          await loadDrawerCommentsList({ container, itemId, itemType, itemTitle });
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `comments/${id}`);
        }
      });
    });
  } catch (err) {
    if (countEl) countEl.textContent = '';
    listEl.innerHTML = `<p class="comment-status-note">${escapeHtml(formatUserFacingError(err, '评论加载失败'))}</p>`;
    handleFirestoreError(err, OperationType.LIST, 'comments');
  }
}

async function openAdminModal() {
  if (!authState.isAdmin) return;
  const overlay = document.getElementById('adminModalOverlay');
  const modal = document.getElementById('adminModal');
  if (!overlay || !modal) return;
  authState.adminError = '';
  authState.adminMessage = '';
  overlay.classList.add('is-open');
  overlay.setAttribute('aria-hidden', 'false');
  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
  modal.removeAttribute('inert');
  renderAdminModalBody();
  await loadAdminData();
}

function closeAdminModal() {
  const overlay = document.getElementById('adminModalOverlay');
  const modal = document.getElementById('adminModal');
  if (!overlay || !modal) return;
  overlay.classList.remove('is-open');
  overlay.setAttribute('aria-hidden', 'true');
  modal.classList.remove('is-open');
  modal.setAttribute('aria-hidden', 'true');
  modal.setAttribute('inert', '');
}

async function loadAdminData() {
  if (!authState.isAdmin || !db) return;
  try {
    const [commentsSnap, usersSnap, privSnap] = await Promise.all([
      getDocs(query(collection(db, 'comments'), orderBy('createdAt', 'desc'), limit(200))),
      getDocs(query(collection(db, 'users'), limit(200))),
      getDocs(query(collection(db, 'users_private'), limit(200))),
    ]);
    authState.adminComments = commentsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const emailMap = new Map();
    privSnap.docs.forEach((d) => emailMap.set(d.id, d.data()?.email || ''));
    const users = usersSnap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      email: emailMap.get(d.id) || '',
    }));
    users.sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
    authState.adminUsers = users;
    authState.adminLoaded = true;
    authState.adminError = '';
  } catch (err) {
    authState.adminError = formatUserFacingError(err, '加载后台数据失败');
    handleFirestoreError(err, OperationType.LIST, 'admin');
  }
  renderAdminModalBody();
}

let adminFilters = {
  channel: 'all',
  status: 'all',
  q: '',
};

function renderAdminModalBody() {
  const body = document.getElementById('adminModalBody');
  if (!body) return;

  const userTotal = authState.adminUsers.length;
  const mutedCount = authState.adminUsers.filter((u) => u.status === 'muted').length;
  const commentTotal = authState.adminComments.length;
  const hiddenCount = authState.adminComments.filter((c) => c.status === 'hidden').length;

  const alertHtml = [
    authState.adminError ? `<div class="modal-alert modal-alert--error">${escapeHtml(authState.adminError)}</div>` : '',
    authState.adminMessage ? `<div class="modal-alert modal-alert--ok">${escapeHtml(authState.adminMessage)}</div>` : '',
  ].join('');

  const statsHtml = `
    <div class="admin-stats-grid">
      <div class="admin-stat"><span class="admin-stat-num">${userTotal}</span><span class="admin-stat-label">注册用户</span></div>
      <div class="admin-stat"><span class="admin-stat-num">${mutedCount}</span><span class="admin-stat-label">已禁言</span></div>
      <div class="admin-stat"><span class="admin-stat-num">${commentTotal}</span><span class="admin-stat-label">总评论数</span></div>
      <div class="admin-stat"><span class="admin-stat-num">${hiddenCount}</span><span class="admin-stat-label">已隐藏</span></div>
    </div>
  `;

  const tabsHtml = `
    <div class="modal-tabs" role="tablist">
      <button type="button" class="modal-tab ${authState.adminTab === 'comments' ? 'is-active' : ''}" data-admin-tab="comments">评论管理</button>
      <button type="button" class="modal-tab ${authState.adminTab === 'users' ? 'is-active' : ''}" data-admin-tab="users">注册用户管理</button>
      <button type="button" id="adminRefreshBtn" class="icon-btn admin-refresh-btn">↻ 刷新</button>
    </div>
  `;

  let panelHtml = '';
  if (!authState.adminLoaded) {
    panelHtml = `<p class="modal-empty">正在加载后台数据…</p>`;
  } else if (authState.adminTab === 'comments') {
    const qLow = adminFilters.q.trim().toLowerCase();
    const filtered = authState.adminComments.filter((c) => {
      if (adminFilters.channel !== 'all' && c.itemType !== adminFilters.channel) return false;
      if (adminFilters.status !== 'all' && c.status !== adminFilters.status) return false;
      if (qLow) {
        const hay = `${c.authorName || ''} ${c.itemTitle || ''} ${c.content || ''}`.toLowerCase();
        if (!hay.includes(qLow)) return false;
      }
      return true;
    });

    panelHtml = `
      <div class="admin-filter-bar">
        <select id="adminChannelFilter" class="sort-select">
          <option value="all" ${adminFilters.channel === 'all' ? 'selected' : ''}>全部频道</option>
          <option value="news" ${adminFilters.channel === 'news' ? 'selected' : ''}>新闻</option>
          <option value="flash" ${adminFilters.channel === 'flash' ? 'selected' : ''}>实时X推</option>
          <option value="release" ${adminFilters.channel === 'release' ? 'selected' : ''}>音乐分享</option>
          <option value="review" ${adminFilters.channel === 'review' ? 'selected' : ''}>音乐评论</option>
        </select>
        <select id="adminStatusFilter" class="sort-select">
          <option value="all" ${adminFilters.status === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="visible" ${adminFilters.status === 'visible' ? 'selected' : ''}>显示中</option>
          <option value="hidden" ${adminFilters.status === 'hidden' ? 'selected' : ''}>已隐藏</option>
        </select>
        <input id="adminCommentSearch" type="text" class="admin-search-input" value="${escapeHtml(adminFilters.q)}" placeholder="搜索用户 / 标题 / 内容…" />
      </div>
      <div class="admin-list">
        ${
          filtered.length
            ? filtered
                .map(
                  (c) => `
                    <article class="modal-comment-row">
                      <div class="modal-comment-meta">
                        <span class="channel-chip">${escapeHtml(CHANNEL_LABELS[c.itemType] || '内容')}</span>
                        <span class="admin-user-name">${escapeHtml(c.authorName || '乐迷')}</span>
                        ${
                          c.status === 'hidden'
                            ? `<span class="status-pill status-pill--danger">已隐藏</span>`
                            : `<span class="status-pill status-pill--ok">显示中</span>`
                        }
                        <span class="meta-mono">${escapeHtml(formatDateTime(c.createdAt))}</span>
                      </div>
                      <div class="modal-comment-title">${escapeHtml(c.itemTitle || '')}</div>
                      <p class="modal-comment-text">${escapeHtml(c.content || '')}</p>
                      <div class="modal-comment-actions">
                        <button type="button" class="comment-inline-btn" data-toggle-comment="${escapeHtml(c.id)}" data-next-status="${c.status === 'hidden' ? 'visible' : 'hidden'}">
                          ${c.status === 'hidden' ? '恢复显示' : '隐藏'}
                        </button>
                        <button type="button" class="comment-inline-btn comment-inline-btn--danger" data-admin-del-comment="${escapeHtml(c.id)}">删除</button>
                      </div>
                    </article>
                  `
                )
                .join('')
            : `<p class="modal-empty">暂无符合条件的评论。</p>`
        }
      </div>
    `;
  } else {
    panelHtml = `
      <div class="admin-list">
        ${
          authState.adminUsers.length
            ? authState.adminUsers
                .map(
                  (u) => `
                    <article class="admin-user-row">
                      <div class="admin-user-info">
                        <div class="admin-user-head">
                          <span class="admin-user-name">${escapeHtml(u.displayName || '未命名')}</span>
                          ${
                            u.status === 'muted'
                              ? `<span class="status-pill status-pill--danger">已禁言</span>`
                              : `<span class="status-pill status-pill--ok">正常</span>`
                          }
                          ${u.email === ADMIN_EMAIL ? `<span class="status-pill status-pill--admin">管理员</span>` : ''}
                        </div>
                        <div class="admin-user-meta meta-mono">${escapeHtml(u.email || '未关联邮箱')} · 注册于 ${escapeHtml(formatDateTime(u.createdAt))}</div>
                        ${u.bio ? `<p class="admin-user-bio">${escapeHtml(u.bio)}</p>` : ''}
                      </div>
                      <div class="modal-comment-actions">
                        ${
                          u.email === ADMIN_EMAIL
                            ? ''
                            : `<button type="button" class="comment-inline-btn ${u.status === 'muted' ? '' : 'comment-inline-btn--danger'}" data-toggle-mute="${escapeHtml(u.id)}" data-next-status="${u.status === 'muted' ? 'active' : 'muted'}">
                                ${u.status === 'muted' ? '解除禁言' : '禁言'}
                              </button>`
                        }
                      </div>
                    </article>
                  `
                )
                .join('')
            : `<p class="modal-empty">暂无注册用户。</p>`
        }
      </div>
    `;
  }

  body.innerHTML = `${alertHtml}${statsHtml}${tabsHtml}${panelHtml}`;

  body.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      authState.adminTab = btn.dataset.adminTab;
      renderAdminModalBody();
    });
  });
  body.querySelector('#adminRefreshBtn')?.addEventListener('click', loadAdminData);
  body.querySelector('#adminChannelFilter')?.addEventListener('change', (e) => {
    adminFilters.channel = e.target.value;
    renderAdminModalBody();
  });
  body.querySelector('#adminStatusFilter')?.addEventListener('change', (e) => {
    adminFilters.status = e.target.value;
    renderAdminModalBody();
  });
  body.querySelector('#adminCommentSearch')?.addEventListener('input', (e) => {
    adminFilters.q = e.target.value;
    renderAdminModalBody();
    const inp = body.querySelector('#adminCommentSearch');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });

  body.querySelectorAll('[data-toggle-comment]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.toggleComment;
      const nextStatus = btn.dataset.nextStatus;
      if (!id || !nextStatus) return;
      try {
        await updateDoc(doc(db, 'comments', id), {
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });
        const row = authState.adminComments.find((c) => c.id === id);
        if (row) row.status = nextStatus;
        authState.adminMessage = nextStatus === 'hidden' ? '评论已隐藏' : '评论已恢复显示';
        if (authState.lastMount) mountDrawerComments(authState.lastMount);
      } catch (err) {
        authState.adminError = formatUserFacingError(err, '更新评论状态失败');
        handleFirestoreError(err, OperationType.UPDATE, `comments/${id}`);
      }
      renderAdminModalBody();
    });
  });

  body.querySelectorAll('[data-admin-del-comment]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.adminDelComment;
      if (!id || !confirm('确认永久删除该条评论？')) return;
      try {
        await deleteDoc(doc(db, 'comments', id));
        authState.adminComments = authState.adminComments.filter((c) => c.id !== id);
        authState.adminMessage = '评论已删除';
        if (authState.lastMount) mountDrawerComments(authState.lastMount);
      } catch (err) {
        authState.adminError = formatUserFacingError(err, '删除评论失败');
        handleFirestoreError(err, OperationType.DELETE, `comments/${id}`);
      }
      renderAdminModalBody();
    });
  });

  body.querySelectorAll('[data-toggle-mute]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.toggleMute;
      const nextStatus = btn.dataset.nextStatus;
      if (!uid || !nextStatus) return;
      try {
        await updateDoc(doc(db, 'users', uid), {
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });
        const row = authState.adminUsers.find((u) => u.id === uid);
        if (row) row.status = nextStatus;
        authState.adminMessage = nextStatus === 'muted' ? '用户已被禁言' : '已解除用户禁言';
      } catch (err) {
        authState.adminError = formatUserFacingError(err, '更新用户状态失败');
        handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
      }
      renderAdminModalBody();
    });
  });
}

function bindStaticDomEvents() {
  document.getElementById('authActionBtn')?.addEventListener('click', () => {
    if (!authState.user) {
      goToAuthPage();
      return;
    }
    if (!authState.user.emailVerified) {
      goToAuthPage('verify');
      return;
    }
    openAuthModal({ tab: 'profile' });
  });
  document.getElementById('adminPanelBtn')?.addEventListener('click', () => {
    window.location.href = './admin.html';
  });
  document.getElementById('closeAuthModal')?.addEventListener('click', closeAuthModal);
  document.getElementById('authModalOverlay')?.addEventListener('click', closeAuthModal);
  document.getElementById('closeAdminModal')?.addEventListener('click', closeAdminModal);
  document.getElementById('adminModalOverlay')?.addEventListener('click', closeAdminModal);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.getElementById('adminModal')?.classList.contains('is-open')) {
        closeAdminModal();
      } else if (document.getElementById('authModal')?.classList.contains('is-open')) {
        closeAuthModal();
      }
    }
  });
}

window.DopeAuth = {
  mountDrawerComments,
  openAuthModal,
  openAdminModal: () => {
    window.location.href = './admin.html';
  },
  loadPublishedCmsItems,
  getCachedCmsItems: () => cmsCache,
  getState: () => ({
    ready: authState.ready,
    signedIn: Boolean(authState.user),
    registered: Boolean(authState.profile),
    isAdmin: authState.isAdmin,
  }),
};

bindStaticDomEvents();
ensureInitialized();

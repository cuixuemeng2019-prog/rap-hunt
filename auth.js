import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
  doc,
  getDoc,
  getFirestore,
  serverTimestamp,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

let auth = null;
let db = null;
let initPromise = null;
let resendTimer = null;
let resendSeconds = 0;

if (localStorage.getItem('raphunt_theme') === 'dark') {
  document.documentElement.dataset.theme = 'dark';
} else {
  document.documentElement.dataset.theme = 'light';
}

function safeNextUrl() {
  const params = new URLSearchParams(window.location.search);
  const raw = String(params.get('next') || '').trim();
  if (!raw) return './index.html';
  if ((raw.startsWith('/') && !raw.startsWith('//')) || raw.startsWith('./')) {
    if (raw.includes('auth.html') || raw === '/auth' || raw === '/login') {
      return './index.html';
    }
    return raw;
  }
  return './index.html';
}

const SAFE_HTTPS_URL_RE = /^https:\/\/[A-Za-z0-9_-]+([.][A-Za-z0-9_-]+)*(:[0-9]{1,5})?([/?#][^\s"'<>]*)?$/;

function sanitizeOptionalUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 2048) return '';
  const normalized = /^https:\/\//i.test(s) ? `https://${s.slice(8)}` : s;
  return SAFE_HTTPS_URL_RE.test(normalized) ? normalized : '';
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

function validatePassword(pw) {
  const s = String(pw || '');
  return {
    len: s.length >= 8 && s.length <= 20,
    upper: /[A-Z]/.test(s),
    lower: /[a-z]/.test(s),
    ok: s.length >= 8 && s.length <= 20 && /[A-Z]/.test(s) && /[a-z]/.test(s),
  };
}

function mapAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return '邮箱或密码不正确，请核对后重试。';
    case 'auth/email-already-in-use':
      return '该邮箱已注册，请直接登录或使用「忘记密码？」重置密码。';
    case 'auth/invalid-email':
      return '请输入有效的邮箱地址。';
    case 'auth/weak-password':
      return '密码强度不足，请输入 8–20 位且同时包含大小写字母的密码。';
    case 'auth/too-many-requests':
      return '操作过于频繁，请稍等片刻后再试。';
    case 'auth/operation-not-allowed':
      return '邮箱密码登录尚未在 Firebase 控制台启用，请管理员开启「电子邮件/密码」登录后重试，或先使用 Google 登录。';
    case 'auth/popup-blocked':
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return '登录弹窗被拦截或已关闭，请重试或点击下方链接在新标签页打开。';
    case 'auth/unauthorized-domain':
      return '当前域名尚未完成授权，请稍后刷新或在新标签页打开部署域名。';
    case 'auth/network-request-failed':
      return '网络连接失败，请检查网络后重试。';
    default:
      return err?.message ? `操作失败：${err.message}` : '操作失败，请稍后重试。';
  }
}

function setNotice(message = '', type = 'error', fallbackUrl = '') {
  const box = document.getElementById('authNotice');
  const fallback = document.getElementById('authFallbackLink');
  if (box) {
    if (!message) {
      box.textContent = '';
      box.className = 'auth-alert is-hidden';
    } else {
      box.textContent = message;
      box.className = `auth-alert auth-alert--${type === 'ok' ? 'ok' : 'error'}`;
    }
  }
  if (fallback) {
    if (fallbackUrl) {
      fallback.href = fallbackUrl;
      fallback.classList.remove('is-hidden');
    } else {
      fallback.classList.add('is-hidden');
    }
  }
}

function showView(name) {
  const views = ['login', 'register', 'verify', 'forgot', 'complete'];
  views.forEach((v) => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.classList.toggle('is-hidden', v !== name);
  });
  setNotice('');
}

function updatePasswordChecklist(pw) {
  const res = validatePassword(pw);
  document.getElementById('ruleLen')?.classList.toggle('is-pass', res.len);
  document.getElementById('ruleUpper')?.classList.toggle('is-pass', res.upper);
  document.getElementById('ruleLower')?.classList.toggle('is-pass', res.lower);
}

function startResendCooldown(seconds = 60) {
  const btn = document.getElementById('resendVerifyBtn');
  if (!btn) return;
  if (resendTimer) clearInterval(resendTimer);
  resendSeconds = seconds;
  btn.disabled = true;
  btn.textContent = `重新发送验证邮件 (${resendSeconds}s)`;
  resendTimer = setInterval(() => {
    resendSeconds -= 1;
    if (resendSeconds <= 0) {
      clearInterval(resendTimer);
      resendTimer = null;
      btn.disabled = false;
      btn.textContent = '重新发送验证邮件';
    } else {
      btn.textContent = `重新发送验证邮件 (${resendSeconds}s)`;
    }
  }, 1000);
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

async function ensureInitialized() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const resp = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} loading firebase-applet-config.json`);
    const firebaseConfig = await resp.json();
    const app = initializeApp(firebaseConfig);
    db = firebaseConfig.firestoreDatabaseId
      ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
      : getFirestore(app);
    auth = getAuth(app);
  })();
  return initPromise;
}

async function ensureUserProfileDocs(user, preferredName, bio = '') {
  await user.getIdToken(true);
  const userRef = doc(db, 'users', user.uid);
  const snap = await getDoc(userRef);
  if (snap.exists()) return true;

  const cleanName = String(preferredName || user.displayName || user.email?.split('@')[0] || '乐迷')
    .trim()
    .slice(0, 50);
  const cleanBio = String(bio || '').trim().slice(0, 160);
  const photoURL = sanitizeOptionalUrl(user.photoURL || '');

  try {
    const batch = writeBatch(db);
    batch.set(userRef, {
      uid: user.uid,
      displayName: cleanName,
      bio: cleanBio,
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
    return true;
  } catch (err) {
    handleFirestoreError(err, 'write', `users/${user.uid},users_private/${user.uid}`);
  }
}

function redirectToNext() {
  window.location.href = safeNextUrl();
}

function openWechatModal() {
  document.getElementById('wechatModalOverlay')?.classList.add('is-open');
  document.getElementById('wechatModalOverlay')?.setAttribute('aria-hidden', 'false');
  const modal = document.getElementById('wechatQrModal');
  if (modal) {
    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    modal.removeAttribute('inert');
  }
}

function closeWechatModal() {
  document.getElementById('wechatModalOverlay')?.classList.remove('is-open');
  document.getElementById('wechatModalOverlay')?.setAttribute('aria-hidden', 'true');
  const modal = document.getElementById('wechatQrModal');
  if (modal) {
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
    modal.setAttribute('inert', '');
  }
}

async function handleGoogleLogin() {
  if (!normalizeLocalhostForAuth()) return;
  try {
    await ensureInitialized();
  } catch {
    setNotice('认证服务加载失败，请刷新页面后重试。', 'error');
    return;
  }
  const btn = document.getElementById('googleLoginBtn');
  if (btn) btn.disabled = true;
  setNotice('');

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const cred = await signInWithPopup(auth, provider);
    const snap = await getDoc(doc(db, 'users', cred.user.uid));
    if (snap.exists()) {
      redirectToNext();
      return;
    }
    const nameInput = document.getElementById('completeUsername');
    if (nameInput) nameInput.value = (cred.user.displayName || '').slice(0, 20);
    showView('complete');
    setNotice('Google 验证成功，请设置你的社区昵称完成注册。', 'ok');
  } catch (err) {
    const code = err?.code || '';
    const needFallback =
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain';
    setNotice(mapAuthError(err), 'error', needFallback ? window.location.href : '');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindEvents() {
  const closeBtn = document.getElementById('authCloseBtn');
  if (closeBtn) closeBtn.href = safeNextUrl();
  document.querySelector('.auth-mobile-brand')?.setAttribute('href', safeNextUrl());

  // Password eye toggles
  document.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.togglePw;
      const input = document.getElementById(targetId);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.classList.toggle('is-showing', show);
    });
  });

  // Live password strength checklist
  document.getElementById('regPassword')?.addEventListener('input', (e) => {
    updatePasswordChecklist(e.target.value);
  });

  // View switches
  document.getElementById('goRegisterBtn')?.addEventListener('click', () => showView('register'));
  document.getElementById('goForgotBtn')?.addEventListener('click', () => showView('forgot'));
  document.getElementById('goLoginFromRegBtn')?.addEventListener('click', () => showView('login'));
  document.getElementById('goLoginFromForgotBtn')?.addEventListener('click', () => showView('login'));

  // Social buttons
  document.getElementById('googleLoginBtn')?.addEventListener('click', handleGoogleLogin);
  document.getElementById('wechatLoginBtn')?.addEventListener('click', openWechatModal);
  document.getElementById('closeWechatModal')?.addEventListener('click', closeWechatModal);
  document.getElementById('wechatCancelBtn')?.addEventListener('click', closeWechatModal);
  document.getElementById('wechatModalOverlay')?.addEventListener('click', closeWechatModal);
  document.getElementById('wechatSwitchGoogleBtn')?.addEventListener('click', () => {
    closeWechatModal();
    handleGoogleLogin();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.getElementById('wechatQrModal')?.classList.contains('is-open')) {
      closeWechatModal();
    }
  });

  // Login submit
  document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const identifier = String(document.getElementById('loginIdentifier')?.value || '').trim();
    const password = String(document.getElementById('loginPassword')?.value || '');
    if (!identifier || !password) {
      setNotice('请输入邮箱地址和密码。', 'error');
      return;
    }
    if (!identifier.includes('@')) {
      setNotice('当前使用邮箱认证，请输入您的注册邮箱地址登录（用户名将作为社区昵称展示）。', 'error');
      return;
    }
    const submitBtn = document.getElementById('loginSubmitBtn');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '登录中…';
    }
    setNotice('');
    try {
      await ensureInitialized();
      const cred = await signInWithEmailAndPassword(auth, identifier, password);
      await cred.user.reload();
      if (!cred.user.emailVerified) {
        const display = document.getElementById('verifyEmailDisplay');
        if (display) display.textContent = cred.user.email || identifier;
        showView('verify');
        setNotice('该邮箱尚未完成验证，请点击邮件中的验证链接后再继续。', 'error');
        return;
      }
      await ensureUserProfileDocs(cred.user, cred.user.displayName || identifier.split('@')[0]);
      redirectToNext();
    } catch (err) {
      setNotice(mapAuthError(err), 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '登录';
      }
    }
  });

  // Register submit
  document.getElementById('registerForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = String(document.getElementById('regUsername')?.value || '').trim();
    const password = String(document.getElementById('regPassword')?.value || '');
    const confirmPassword = String(document.getElementById('regConfirmPassword')?.value || '');
    const email = String(document.getElementById('regEmail')?.value || '').trim();

    if (username.length < 2 || username.length > 20) {
      setNotice('用户名长度需在 2 到 20 位之间。', 'error');
      return;
    }
    const pwCheck = validatePassword(password);
    if (!pwCheck.ok) {
      updatePasswordChecklist(password);
      setNotice('密码长度须为 8–20 位，且必须同时包含大写字母和小写字母。', 'error');
      return;
    }
    if (password !== confirmPassword) {
      setNotice('两次输入的密码不一致，请重新确认。', 'error');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setNotice('请输入有效的邮箱地址。', 'error');
      return;
    }

    const submitBtn = document.getElementById('registerSubmitBtn');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '正在创建账号…';
    }
    setNotice('');
    try {
      await ensureInitialized();
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(cred.user, { displayName: username });
      const continueUrl = new URL(safeNextUrl(), window.location.origin).toString();
      await sendEmailVerification(cred.user, { url: continueUrl });
      const display = document.getElementById('verifyEmailDisplay');
      if (display) display.textContent = email;
      showView('verify');
      startResendCooldown(60);
      setNotice('账号已创建！请前往邮箱点击官方验证链接激活账号。', 'ok');
    } catch (err) {
      setNotice(mapAuthError(err), 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '注册并发送验证邮件';
      }
    }
  });

  // Verify email check
  document.getElementById('checkVerifiedBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('checkVerifiedBtn');
    if (btn) btn.disabled = true;
    setNotice('');
    try {
      await ensureInitialized();
      const user = auth.currentUser;
      if (!user) {
        showView('login');
        return;
      }
      await user.reload();
      await user.getIdToken(true);
      if (user.emailVerified) {
        await ensureUserProfileDocs(user, user.displayName || user.email?.split('@')[0]);
        redirectToNext();
        return;
      }
      setNotice('尚未检测到邮箱验证完成，请先点击收件箱中的验证链接后再试。', 'error');
    } catch (err) {
      setNotice(mapAuthError(err), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Resend verification email
  document.getElementById('resendVerifyBtn')?.addEventListener('click', async () => {
    try {
      await ensureInitialized();
      const user = auth.currentUser;
      if (!user) return;
      const continueUrl = new URL(safeNextUrl(), window.location.origin).toString();
      await sendEmailVerification(user, { url: continueUrl });
      startResendCooldown(60);
      setNotice('验证邮件已重新发送，请查收收件箱或垃圾邮件箱。', 'ok');
    } catch (err) {
      setNotice(mapAuthError(err), 'error');
    }
  });

  // Verify sign out
  document.getElementById('verifySignOutBtn')?.addEventListener('click', async () => {
    try {
      await ensureInitialized();
      await signOut(auth);
    } finally {
      showView('login');
    }
  });

  // Forgot password submit
  document.getElementById('forgotForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = String(document.getElementById('forgotEmail')?.value || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setNotice('请输入有效的注册邮箱地址。', 'error');
      return;
    }
    const submitBtn = document.getElementById('forgotSubmitBtn');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '发送中…';
    }
    setNotice('');
    try {
      await ensureInitialized();
      await sendPasswordResetEmail(auth, email);
      setNotice(`密码重置邮件已发送至 ${email}，请查收邮件并按指引设置新密码。`, 'ok');
    } catch (err) {
      setNotice(mapAuthError(err), 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '发送重置邮件';
      }
    }
  });

  // Google first-time profile completion
  document.getElementById('completeForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = String(document.getElementById('completeUsername')?.value || '').trim();
    const bio = String(document.getElementById('completeBio')?.value || '').trim();
    if (username.length < 2 || username.length > 20) {
      setNotice('用户名长度需在 2 到 20 位之间。', 'error');
      return;
    }
    if (bio.length > 160) {
      setNotice('个人简介最多 160 字。', 'error');
      return;
    }
    const btn = document.getElementById('completeSubmitBtn');
    if (btn) btn.disabled = true;
    try {
      await ensureInitialized();
      const user = auth.currentUser;
      if (!user) {
        showView('login');
        return;
      }
      await ensureUserProfileDocs(user, username, bio);
      redirectToNext();
    } catch (err) {
      setNotice(mapAuthError(err), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

async function boot() {
  bindEvents();
  const params = new URLSearchParams(window.location.search);
  const initialMode = params.get('mode');
  if (initialMode === 'register' || initialMode === 'forgot' || initialMode === 'verify') {
    showView(initialMode);
  }
  if (window.self !== window.top) {
    const fallback = document.getElementById('authFallbackLink');
    if (fallback) {
      fallback.href = window.location.href;
    }
  }
  try {
    await ensureInitialized();
    onAuthStateChanged(auth, async (user) => {
      if (!user) return;
      if (!user.emailVerified) {
        const display = document.getElementById('verifyEmailDisplay');
        if (display) display.textContent = user.email || '';
        showView('verify');
        return;
      }
      // Do not interrupt active Google completion view
      if (!document.getElementById('view-complete')?.classList.contains('is-hidden')) {
        return;
      }
      const snap = await getDoc(doc(db, 'users', user.uid));
      if (snap.exists()) {
        redirectToNext();
      } else {
        const nameInput = document.getElementById('completeUsername');
        if (nameInput && !nameInput.value) {
          nameInput.value = (user.displayName || user.email?.split('@')[0] || '').slice(0, 20);
        }
        showView('complete');
      }
    });
  } catch (err) {
    console.error('Auth page initialization failed:', err);
    setNotice('认证服务加载失败，请刷新页面后重试。', 'error');
  }
}

boot();

/* ==========================================
   DopeMusicCN · Featured Hip-Hop MV Subpage
   Bilibili Embed + Synced Bilingual Subtitles + Rap Annotations
   ========================================== */
(function initMvPage() {
  const MV_TAG = '__mv__';
  const DELETED_TAG = '__deleted__';
  const MV_META_RE = /^<!--cms-mv:(\{[^\n]+\})-->\s*/;
  const MV_LYRICS_RE = /\s*<!--cms-mv-lyrics:(\[[\s\S]*?\])-->\s*$/;

  const state = {
    rawMvs: [],
    cmsItems: [],
    mvs: [],
    activeId: null,
    filter: 'all',
    query: '',
    onlyNotes: false,
    isSyncing: false,
    syncTime: 0,
    syncOffset: 0,
    syncTimer: null,
    activeLineIdx: -1,
    bookmarks: loadBookmarks(),
    releasesPool: [],
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeHttpUrl(raw) {
    const u = String(raw || '').trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : '';
  }

  function proxifyImage(url, width = 640) {
    const clean = sanitizeHttpUrl(url);
    if (!clean) return '';
    return `/api/img?url=${encodeURIComponent(clean)}&w=${width}`;
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function showToast(msg) {
    const el = $('mvToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.remove('is-visible'), 2400);
  }

  function loadBookmarks() {
    try {
      const arr = JSON.parse(localStorage.getItem('raphunt_bookmarks') || '[]');
      return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : []);
    } catch {
      return new Set();
    }
  }

  function saveBookmarks() {
    try {
      localStorage.setItem('raphunt_bookmarks', JSON.stringify(Array.from(state.bookmarks)));
    } catch {
      // ignore
    }
  }

  function bookmarkKeyFor(mv) {
    return `https://www.bilibili.com/video/${mv.bvid}`;
  }

  function isBookmarked(mv) {
    return state.bookmarks.has(bookmarkKeyFor(mv)) || state.bookmarks.has(`mv://${mv.id}`);
  }

  function toggleBookmark(mv) {
    const key = bookmarkKeyFor(mv);
    if (isBookmarked(mv)) {
      state.bookmarks.delete(key);
      state.bookmarks.delete(`mv://${mv.id}`);
      saveBookmarks();
      showToast('已取消收藏');
      return false;
    }
    state.bookmarks.add(key);
    saveBookmarks();
    showToast('已加入收藏');
    return true;
  }

  function parseCmsMvBody(bodyText) {
    let text = String(bodyText || '');
    let meta = {};
    let lyrics = [];
    const metaMatch = text.match(MV_META_RE);
    if (metaMatch) {
      try {
        meta = JSON.parse(metaMatch[1]) || {};
      } catch {
        meta = {};
      }
      text = text.slice(metaMatch[0].length);
    }
    const lyrMatch = text.match(MV_LYRICS_RE);
    if (lyrMatch) {
      try {
        const parsed = JSON.parse(lyrMatch[1]);
        if (Array.isArray(parsed)) lyrics = parsed;
      } catch {
        lyrics = [];
      }
      text = text.slice(0, text.length - lyrMatch[0].length);
    }
    return { meta, editorial: text.trim(), lyrics };
  }

  function normalizeMvItem(raw) {
    const bvidMatch = String(raw.bvid || raw.sourceUrl || raw.url || '').match(/BV[0-9A-Za-z]{10}/);
    const bvid = bvidMatch ? bvidMatch[0] : '';
    const lyrics = Array.isArray(raw.lyrics)
      ? raw.lyrics
          .filter((l) => l && (l.en || l.zh))
          .map((l, idx) => ({
            t: Number.isFinite(Number(l.t)) ? Number(l.t) : idx * 10,
            en: String(l.en || '').trim(),
            zh: String(l.zh || '').trim(),
            note_title: String(l.note_title || l.noteTitle || '').trim(),
            note: String(l.note || '').trim(),
          }))
      : [];
    const duration = Number(raw.duration) || 240;
    return {
      id: String(raw.id || `mv-${bvid || Date.now()}`),
      bvid,
      cid: Number(raw.cid) || 0,
      artist: String(raw.artist || raw.source || 'Hip-Hop Artist').trim(),
      song: String(raw.song || raw.title || 'MV').trim(),
      title: String(raw.title || `${raw.artist || ''}《${raw.song || ''}》`).trim(),
      mode: raw.mode === 'subbed' ? 'subbed' : 'bilingual',
      era: raw.era === 'classic' ? 'classic' : 'new',
      region: String(raw.region || 'US').toUpperCase() === 'CN' ? 'CN' : 'US',
      year: String(raw.year || (raw.published_at || '').slice(0, 4) || '2026'),
      published_at: String(raw.published_at || new Date().toISOString()),
      duration,
      duration_label: String(raw.duration_label || fmtTime(duration)),
      director: String(raw.director || 'Official Visual').trim(),
      label: String(raw.label || '').trim(),
      image: String(raw.image || '').replace(/^http:\/\//i, 'https://'),
      editorial: String(raw.editorial || raw.summary || '').trim(),
      linked_album: String(raw.linked_album || '').trim(),
      lyrics,
      _pinned: Boolean(raw._pinned || raw.pinned),
    };
  }

  function mergeMvsWithCms() {
    const deletedBvids = new Set();
    const overrideByBvid = new Map();
    const customMvs = [];

    for (const docItem of state.cmsItems) {
      if (!docItem || typeof docItem !== 'object') continue;
      const tags = Array.isArray(docItem.tags) ? docItem.tags : [];
      if (!tags.includes(MV_TAG)) continue;

      const parsed = parseCmsMvBody(docItem.bodyText || '');
      const bvidMatch = String(parsed.meta.bvid || docItem.sourceUrl || '').match(/BV[0-9A-Za-z]{10}/);
      const bvid = bvidMatch ? bvidMatch[0] : '';

      if (docItem.hidden || tags.includes(DELETED_TAG)) {
        if (bvid) deletedBvids.add(bvid);
        continue;
      }

      const item = normalizeMvItem({
        id: docItem.id || `cms-mv-${bvid}`,
        bvid,
        cid: parsed.meta.cid || 0,
        artist: parsed.meta.artist || docItem.source || '',
        song: parsed.meta.song || '',
        title: docItem.title || '',
        mode: parsed.meta.mode || (tags.includes('subbed') ? 'subbed' : 'bilingual'),
        era: parsed.meta.era || (tags.includes('classic') ? 'classic' : 'new'),
        region: parsed.meta.region || (tags.includes('CN') ? 'CN' : 'US'),
        year: parsed.meta.year || '',
        published_at: docItem.publishedAt || docItem.updatedAt || new Date().toISOString(),
        duration: parsed.meta.duration || 240,
        duration_label: parsed.meta.duration_label || '',
        director: parsed.meta.director || '',
        label: parsed.meta.label || '',
        image: docItem.image || parsed.meta.image || '',
        editorial: parsed.editorial || docItem.summary || '',
        linked_album: parsed.meta.linked_album || '',
        lyrics: parsed.lyrics,
        pinned: Boolean(docItem.pinned),
      });

      if (docItem.mode === 'override' && bvid) {
        overrideByBvid.set(bvid, item);
      } else if (item.bvid) {
        customMvs.push(item);
      }
    }

    const baseList = [];
    const seen = new Set();

    for (const cm of customMvs) {
      if (cm.bvid && !seen.has(cm.bvid)) {
        seen.add(cm.bvid);
        baseList.push(cm);
      }
    }

    for (const raw of state.rawMvs) {
      const norm = normalizeMvItem(raw);
      if (!norm.bvid || deletedBvids.has(norm.bvid) || seen.has(norm.bvid)) continue;
      seen.add(norm.bvid);
      if (overrideByBvid.has(norm.bvid)) {
        const ov = overrideByBvid.get(norm.bvid);
        baseList.push({
          ...norm,
          ...ov,
          lyrics: ov.lyrics.length ? ov.lyrics : norm.lyrics,
          image: ov.image || norm.image,
          editorial: ov.editorial || norm.editorial,
        });
      } else {
        baseList.push(norm);
      }
    }

    baseList.sort((a, b) => {
      if (a._pinned !== b._pinned) return a._pinned ? -1 : 1;
      return String(b.published_at || '').localeCompare(String(a.published_at || ''));
    });

    state.mvs = baseList;
    const countEl = $('mvHeroCount');
    if (countEl) countEl.textContent = String(state.mvs.length);
  }

  function getActiveMv() {
    return state.mvs.find((m) => m.id === state.activeId || m.bvid === state.activeId) || state.mvs[0] || null;
  }

  function buildBiliEmbedUrl(mv, startSec = 0, autoplay = false) {
    const params = new URLSearchParams({
      bvid: mv.bvid,
      page: '1',
      high_quality: '1',
      danmaku: '0',
      autoplay: autoplay ? '1' : '0',
    });
    if (mv.cid) params.set('cid', String(mv.cid));
    if (startSec > 0) params.set('t', String(Math.floor(startSec)));
    return `https://player.bilibili.com/player.html?${params.toString()}`;
  }

  function stopSync() {
    state.isSyncing = false;
    clearInterval(state.syncTimer);
    state.syncTimer = null;
    updateSyncUi();
  }

  function startSync() {
    const mv = getActiveMv();
    if (!mv) return;
    if (state.syncTime >= mv.duration) state.syncTime = 0;
    state.isSyncing = true;
    clearInterval(state.syncTimer);
    state.syncTimer = setInterval(() => {
      state.syncTime += 0.5;
      if (state.syncTime >= mv.duration) {
        state.syncTime = mv.duration;
        stopSync();
      }
      syncLyricsHighlight(true);
    }, 500);
    updateSyncUi();
    syncLyricsHighlight(false);
  }

  function toggleSync() {
    if (state.isSyncing) stopSync();
    else startSync();
  }

  function updateSyncUi() {
    const toggleBtn = $('mvSyncToggleBtn');
    if (toggleBtn) {
      toggleBtn.textContent = state.isSyncing ? '⏸ 暂停同步' : '▶ 开始同步';
      toggleBtn.classList.toggle('is-running', state.isSyncing);
    }
    const clock = $('mvSyncClock');
    if (clock) clock.textContent = fmtTime(state.syncTime);
    const offsetEl = $('mvOffsetDisplay');
    if (offsetEl) {
      offsetEl.textContent = `${state.syncOffset >= 0 ? '+' : ''}${state.syncOffset.toFixed(1)}s`;
    }
  }

  function openAnnotation(line) {
    const box = $('mvAnnotationSpotlight');
    if (!box || !line || !line.note) return;
    $('mvAnnoTitle').textContent = line.note_title || '歌词典故拆解';
    $('mvAnnoBody').textContent = line.note;
    box.classList.remove('is-hidden');
  }

  function syncLyricsHighlight(autoScroll = false) {
    const mv = getActiveMv();
    if (!mv || !mv.lyrics.length) return;
    updateSyncUi();

    const effective = Math.max(0, state.syncTime + state.syncOffset);
    let idx = 0;
    for (let i = 0; i < mv.lyrics.length; i += 1) {
      if (effective >= mv.lyrics[i].t) idx = i;
    }

    const line = mv.lyrics[idx];
    const bar = $('mvActiveSubBar');
    if (bar && mv.mode === 'bilingual' && line) {
      bar.classList.remove('is-hidden');
      $('mvActiveSubEn').textContent = line.en || '';
      $('mvActiveSubZh').textContent = line.zh || '';
    }

    if (idx !== state.activeLineIdx && state.isSyncing && line && line.note) {
      openAnnotation(line);
    }
    state.activeLineIdx = idx;

    document.querySelectorAll('#mvLyricsList .mv-lyric-row').forEach((row) => {
      const isAct = Number(row.dataset.lineIdx) === idx;
      row.classList.toggle('is-active', isAct);
      if (isAct && autoScroll) {
        row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  function loadPlayerFrame(mv, startSec = 0, autoplay = false) {
    const wrap = $('mvPlayerWrap');
    if (!wrap || !mv) return;
    const src = buildBiliEmbedUrl(mv, startSec, autoplay);
    wrap.innerHTML = `
      <iframe
        src="${escapeHtml(src)}"
        class="mv-player-iframe"
        scrolling="no"
        border="0"
        frameborder="no"
        framespacing="0"
        allowfullscreen="true"
        allow="autoplay; fullscreen; encrypted-media"
        sandbox="allow-top-navigation-by-user-activation allow-same-origin allow-forms allow-scripts allow-popups"
        referrerpolicy="no-referrer"
        title="${escapeHtml(mv.artist)} - ${escapeHtml(mv.song)}"
      ></iframe>
    `;
  }

  function renderCrossLinks(mv) {
    const wrap = $('mvCrossLinks');
    if (!wrap) return;
    const chips = [];
    if (mv.linked_album) {
      chips.push(`<a href="./index.html#releases" class="mv-cross-chip">💿 站内专辑：${escapeHtml(mv.linked_album)} ↗</a>`);
    }
    // Find matching release from releasesPool if available
    const normArtist = mv.artist.toLowerCase().split(/[&,x×]/)[0].trim();
    if (normArtist && state.releasesPool.length) {
      const matchRel = state.releasesPool.find((r) => String(r.artist || '').toLowerCase().includes(normArtist));
      if (matchRel && matchRel.title && (!mv.linked_album || !matchRel.title.toLowerCase().includes(mv.linked_album.toLowerCase()))) {
        chips.push(`<a href="./index.html#releases" class="mv-cross-chip">🎵 相关发行：${escapeHtml(matchRel.title)} ↗</a>`);
      }
    }
    chips.push(`<a href="./index.html#reviews" class="mv-cross-chip">📝 浏览站内深度乐评 ↗</a>`);
    wrap.innerHTML = chips.join('');
    wrap.classList.remove('is-hidden');
  }

  function renderLyricsList(mv) {
    const list = $('mvLyricsList');
    if (!list) return;
    const rows = (mv.lyrics || [])
      .map((l, idx) => ({ ...l, idx }))
      .filter((l) => !state.onlyNotes || Boolean(l.note));

    if (!rows.length) {
      list.innerHTML = `<div class="mv-lyrics-empty">${state.onlyNotes ? '该 MV 暂无单独标注典故' : '暂未录入双语字幕轨'}</div>`;
      return;
    }

    list.innerHTML = rows
      .map(
        (line) => `
        <div class="mv-lyric-row" data-line-idx="${line.idx}" role="button" tabindex="0">
          <span class="mv-lyric-time">${escapeHtml(fmtTime(line.t))}</span>
          <div class="mv-lyric-content">
            ${line.en ? `<p class="mv-lyric-en">${escapeHtml(line.en)}</p>` : ''}
            ${line.zh ? `<p class="mv-lyric-zh">${escapeHtml(line.zh)}</p>` : ''}
          </div>
          ${line.note ? `<button type="button" class="mv-lyric-note-btn" data-note-idx="${line.idx}">💡 典故</button>` : ''}
        </div>
      `
      )
      .join('');

    list.querySelectorAll('.mv-lyric-row').forEach((row) => {
      const triggerJump = (e) => {
        const noteBtn = e && e.target && e.target.closest ? e.target.closest('.mv-lyric-note-btn') : null;
        const idx = Number(row.dataset.lineIdx);
        const line = mv.lyrics[idx];
        if (!line) return;
        if (noteBtn && line.note) {
          e.stopPropagation();
          openAnnotation(line);
          return;
        }
        state.syncTime = line.t;
        loadPlayerFrame(mv, line.t, true);
        if (mv.mode === 'bilingual') {
          startSync();
        } else {
          syncLyricsHighlight(false);
        }
        if (line.note) openAnnotation(line);
        showToast(`已跳转至 ${fmtTime(line.t)}`);
      };
      row.addEventListener('click', triggerJump);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          triggerJump(e);
        }
      });
    });
  }

  function renderTheater(mv, { reloadPlayer = true } = {}) {
    if (!mv) return;
    stopSync();
    state.syncTime = 0;
    state.syncOffset = 0;
    state.activeLineIdx = -1;

    const isBilingual = mv.mode === 'bilingual';
    const modeBadge = $('mvModeBadge');
    if (modeBadge) {
      modeBadge.textContent = isBilingual ? '双语同步' : '中字版';
      modeBadge.className = `mv-badge ${isBilingual ? 'mv-badge--bilingual' : 'mv-badge--subbed'}`;
    }

    const eraBadge = $('mvEraBadge');
    if (eraBadge) {
      eraBadge.textContent = mv.era === 'classic' ? `经典殿堂 · ${mv.year}` : `最新热播 · ${mv.year}`;
      eraBadge.className = `mv-badge ${mv.era === 'classic' ? 'mv-badge--classic' : 'mv-badge--new'}`;
    }

    const bvidBadge = $('mvBvidBadge');
    if (bvidBadge) bvidBadge.textContent = mv.bvid;

    const openLink = $('mvOpenBiliLink');
    if (openLink) openLink.href = `https://www.bilibili.com/video/${mv.bvid}`;

    const bmBtn = $('mvBookmarkBtn');
    if (bmBtn) {
      const saved = isBookmarked(mv);
      bmBtn.textContent = saved ? '★ 已收藏' : '☆ 收藏';
      bmBtn.classList.toggle('is-saved', saved);
    }

    if (reloadPlayer) loadPlayerFrame(mv, 0, false);

    $('mvDetailTitle').textContent = mv.title;
    const metaParts = [
      mv.artist,
      mv.director ? `导演：${mv.director}` : '',
      mv.duration_label ? `时长：${mv.duration_label}` : '',
      mv.region === 'CN' ? '中文说唱' : '欧美说唱',
      mv.label || '',
    ].filter(Boolean);
    $('mvDetailMeta').textContent = metaParts.join(' · ');
    $('mvDetailEditorial').textContent = mv.editorial || '暂无导语。';

    $('mvLyricsTitle').textContent = isBilingual ? '同步双语歌词 & 典故拆解' : '精华歌词 & 典故拆解';
    $('mvLyricsSub').textContent = isBilingual
      ? '点击任意一句空降对应秒数 · 点「典故」看解析'
      : '视频已内嵌中文字幕 · 下方精选关键词句与背景';

    $('mvSyncControls').classList.toggle('is-hidden', !isBilingual);
    $('mvSyncHintBar').classList.toggle('is-hidden', !isBilingual);
    $('mvActiveSubBar').classList.toggle('is-hidden', !(isBilingual && mv.lyrics.length));
    $('mvAnnotationSpotlight').classList.add('is-hidden');

    renderCrossLinks(mv);
    renderLyricsList(mv);
    syncLyricsHighlight(false);
    renderCatalog();

    // Update URL query cleanly without reload
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('id', mv.id);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore
    }
  }

  function renderCatalog() {
    const grid = $('mvCatalogGrid');
    if (!grid) return;
    const q = state.query.trim().toLowerCase();

    const filtered = state.mvs.filter((mv) => {
      if (state.filter === 'new' && mv.era !== 'new') return false;
      if (state.filter === 'classic' && mv.era !== 'classic') return false;
      if (state.filter === 'bilingual' && mv.mode !== 'bilingual') return false;
      if (state.filter === 'subbed' && mv.mode !== 'subbed') return false;
      if (state.filter === 'CN' && mv.region !== 'CN') return false;
      if (q) {
        const hay = `${mv.artist} ${mv.song} ${mv.title} ${mv.director} ${mv.bvid}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      grid.innerHTML = `<div class="mv-empty-state">没有找到匹配的 MV，试试切换筛选或搜索其他关键词。</div>`;
      return;
    }

    const active = getActiveMv();
    grid.innerHTML = filtered
      .map((mv) => {
        const isCurrent = active && mv.id === active.id;
        const noteCount = (mv.lyrics || []).filter((l) => l.note).length;
        const coverSrc = proxifyImage(mv.image, 640);
        return `
          <article class="mv-card ${isCurrent ? 'is-current' : ''}" data-mv-id="${escapeHtml(mv.id)}" role="button" tabindex="0">
            <div class="mv-card-cover">
              ${
                coverSrc
                  ? `<img src="${escapeHtml(coverSrc)}" alt="${escapeHtml(mv.artist)} - ${escapeHtml(mv.song)}" loading="lazy" referrerpolicy="no-referrer" />`
                  : `<div class="mv-card-cover-fallback"><span>${escapeHtml(mv.artist)}</span></div>`
              }
              <span class="mv-card-mode-tag">${mv.mode === 'subbed' ? '中字版' : '双语同步'}</span>
              <span class="mv-card-dur-tag">${escapeHtml(mv.duration_label)}</span>
              <span class="mv-card-play-fab" aria-hidden="true">▶</span>
            </div>
            <div class="mv-card-body">
              <div class="mv-card-meta-row">
                <span class="mv-card-year">${escapeHtml(mv.year)} · ${mv.era === 'classic' ? '经典' : '新发'}</span>
                <span class="mv-card-region">${mv.region === 'CN' ? '中文说唱' : '欧美说唱'}</span>
              </div>
              <h4 class="mv-card-title" title="${escapeHtml(mv.title)}">${escapeHtml(mv.title)}</h4>
              <div class="mv-card-foot">
                <span class="mv-card-artist">${escapeHtml(mv.artist)}</span>
                ${noteCount ? `<span class="mv-card-notes">💡 ${noteCount} 条典故</span>` : ''}
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('.mv-card').forEach((card) => {
      const openCard = () => {
        state.activeId = card.dataset.mvId;
        const nextMv = getActiveMv();
        if (nextMv) {
          renderTheater(nextMv, { reloadPlayer: true });
          const target = $('mvTheaterCard');
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      };
      card.addEventListener('click', openCard);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openCard();
        }
      });
    });
  }

  function initHeaderChrome() {
    // Theme toggle (keep sync with html.dark and data-theme)
    const savedTheme = localStorage.getItem('raphunt_theme');
    if (savedTheme === 'dark') {
      document.documentElement.classList.add('dark');
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.setAttribute('data-theme', 'light');
    }
    const themeBtn = $('themeToggle');
    if (themeBtn) {
      if (savedTheme === 'dark') themeBtn.textContent = '☀';
      themeBtn.addEventListener('click', () => {
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        if (isDark) {
          document.documentElement.classList.remove('dark');
          document.documentElement.setAttribute('data-theme', 'light');
          localStorage.setItem('raphunt_theme', 'light');
          themeBtn.textContent = '◐';
        } else {
          document.documentElement.classList.add('dark');
          document.documentElement.setAttribute('data-theme', 'dark');
          localStorage.setItem('raphunt_theme', 'dark');
          themeBtn.textContent = '☀';
        }
      });
    }

    // Releases dropdown toggle
    document.querySelectorAll('[data-nav-dropdown="releases"]').forEach((dd) => {
      const trigger = dd.querySelector('.nav-dropdown-trigger');
      if (!trigger) return;
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = dd.classList.toggle('is-open');
        trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    });
    document.addEventListener('click', () => {
      document.querySelectorAll('[data-nav-dropdown].is-open').forEach((dd) => {
        dd.classList.remove('is-open');
        const tr = dd.querySelector('.nav-dropdown-trigger');
        if (tr) tr.setAttribute('aria-expanded', 'false');
      });
    });
  }

  function bindControls() {
    $('mvSyncToggleBtn')?.addEventListener('click', toggleSync);
    $('mvSyncResetBtn')?.addEventListener('click', () => {
      state.syncTime = 0;
      state.syncOffset = 0;
      syncLyricsHighlight(false);
      showToast('时间轴已重置到 00:00');
    });
    $('mvOffsetMinus')?.addEventListener('click', () => {
      state.syncOffset = Math.max(-10, Math.round((state.syncOffset - 0.5) * 10) / 10);
      syncLyricsHighlight(false);
    });
    $('mvOffsetPlus')?.addEventListener('click', () => {
      state.syncOffset = Math.min(10, Math.round((state.syncOffset + 0.5) * 10) / 10);
      syncLyricsHighlight(false);
    });
    $('mvCloseAnnoBtn')?.addEventListener('click', () => {
      $('mvAnnotationSpotlight')?.classList.add('is-hidden');
    });

    $('mvBookmarkBtn')?.addEventListener('click', () => {
      const mv = getActiveMv();
      if (!mv) return;
      const saved = toggleBookmark(mv);
      const bmBtn = $('mvBookmarkBtn');
      if (bmBtn) {
        bmBtn.textContent = saved ? '★ 已收藏' : '☆ 收藏';
        bmBtn.classList.toggle('is-saved', saved);
      }
    });

    $('mvTabAll')?.addEventListener('click', () => {
      state.onlyNotes = false;
      $('mvTabAll')?.classList.add('is-active');
      $('mvTabNotes')?.classList.remove('is-active');
      const mv = getActiveMv();
      if (mv) {
        renderLyricsList(mv);
        syncLyricsHighlight(false);
      }
    });

    $('mvTabNotes')?.addEventListener('click', () => {
      state.onlyNotes = true;
      $('mvTabNotes')?.classList.add('is-active');
      $('mvTabAll')?.classList.remove('is-active');
      const mv = getActiveMv();
      if (mv) {
        renderLyricsList(mv);
        syncLyricsHighlight(false);
      }
    });

    $('mvFilterPills')?.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter = btn.dataset.filter || 'all';
        $('mvFilterPills').querySelectorAll('[data-filter]').forEach((b) => {
          const act = b === btn;
          b.classList.toggle('is-active', act);
          b.setAttribute('aria-selected', act ? 'true' : 'false');
        });
        renderCatalog();
      });
    });

    $('mvSearchInput')?.addEventListener('input', (e) => {
      state.query = e.target.value || '';
      renderCatalog();
    });
  }

  function applyCmsDocs(docs) {
    if (!Array.isArray(docs)) return;
    state.cmsItems = docs;
    const prevActiveId = state.activeId;
    mergeMvsWithCms();
    if (!state.mvs.some((m) => m.id === prevActiveId || m.bvid === prevActiveId) && state.mvs.length) {
      state.activeId = state.mvs[0].id;
      renderTheater(getActiveMv(), { reloadPlayer: true });
    } else {
      renderCatalog();
    }
  }

  async function loadInitialData() {
    try {
      const [mvRes, relRes] = await Promise.all([
        fetch('./data/mvs.json', { cache: 'no-cache' }),
        fetch('/api/releases?limit=60', { cache: 'no-cache' }).catch(() => null),
      ]);
      if (mvRes && mvRes.ok) {
        const list = await mvRes.json();
        state.rawMvs = Array.isArray(list) ? list : [];
      }
      if (relRes && relRes.ok) {
        const relData = await relRes.json();
        state.releasesPool = Array.isArray(relData?.items) ? relData.items : [];
      }
    } catch {
      state.rawMvs = [];
    }

    if (window.DopeAuth && typeof window.DopeAuth.getCachedCmsItems === 'function') {
      const cachedCms = window.DopeAuth.getCachedCmsItems();
      if (Array.isArray(cachedCms)) state.cmsItems = cachedCms;
    }

    const params = new URLSearchParams(window.location.search);
    const reqId = params.get('id') || params.get('bvid') || '';
    mergeMvsWithCms();
    if (reqId && state.mvs.some((m) => m.id === reqId || m.bvid === reqId)) {
      state.activeId = reqId;
    } else if (state.mvs.length) {
      state.activeId = state.mvs[0].id;
    }
    const active = getActiveMv();
    if (active) renderTheater(active, { reloadPlayer: true });
    else renderCatalog();

    window.addEventListener('dopecms:ready', (e) => {
      const items = e?.detail?.items;
      if (Array.isArray(items)) applyCmsDocs(items);
    });
  }

  initHeaderChrome();
  bindControls();
  loadInitialData();
})();

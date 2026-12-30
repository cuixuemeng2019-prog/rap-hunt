/* ==========================================
   DopeMusicCN · Concerts & Tours Subpage
   ========================================== */
(function initConcertsApp() {
  const CONCERT_TAG = '__concert__';
  const DELETED_TAG = '__deleted__';
  const CONCERT_META_RE = /^<!--cms-concert:(\{[^\n]{2,1400}\})-->\s*/;
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const REGION_LABELS = {
    CN: '中国',
    US: '北美',
    UK: '英国',
    EU: '欧洲大陆',
    ASIA: '亚太 / 其他',
  };

  const state = {
    rawConcerts: [],
    concerts: [],
    updatedAt: '',
    cmsItems: [],
    relatedPool: [], // news + reviews + flash items for artist cross-linking
    region: 'all',
    timeRange: 'all',
    type: 'all',
    query: '',
    artistFilter: '',
    cityFilter: '',
    onlySaved: false,
    activeId: null,
    bookmarks: loadBookmarks(),
  };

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

  function proxifyImage(url, width = 480) {
    const clean = sanitizeHttpUrl(url);
    if (!clean) return '';
    return `/api/img?url=${encodeURIComponent(clean)}&w=${width}`;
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
      // ignore storage quota errors
    }
  }

  function bookmarkKeyFor(concert) {
    return concert.url && !concert.url.startsWith('#') ? concert.url : `concert://${concert.id}`;
  }

  function isSavedConcert(concert) {
    return state.bookmarks.has(bookmarkKeyFor(concert)) || state.bookmarks.has(`concert://${concert.id}`);
  }

  function toggleSavedConcert(concert) {
    const key = bookmarkKeyFor(concert);
    if (isSavedConcert(concert)) {
      state.bookmarks.delete(key);
      state.bookmarks.delete(`concert://${concert.id}`);
      saveBookmarks();
      showToast('已移出「想看」列表');
      return false;
    }
    state.bookmarks.add(key);
    saveBookmarks();
    showToast('已加入「想看」（已同步至我的收藏）');
    return true;
  }

  function showToast(msg) {
    const el = document.getElementById('concertToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.remove('is-visible'), 2200);
  }

  function parseDateParts(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) {
      return {
        year: '',
        month: '',
        day: '',
        monthZh: '待定',
        dayZh: '—',
        shortZh: '待定',
        fullZh: '时间待定',
        weekday: '',
      };
    }
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return {
      year: y,
      month: m,
      day: d,
      monthZh: `${m}月`,
      dayZh: `${d}日`,
      shortZh: `${m}月${d}日`,
      fullZh: `${y}年${m}月${d}日`,
      weekday: WEEKDAYS[dt.getDay()] || '',
    };
  }

  function formatDateRangeZh(c) {
    const start = parseDateParts(c?.date);
    if (!start.year) return '时间待定';
    if (c?.end_date && c.end_date !== c.date) {
      const end = parseDateParts(c.end_date);
      if (end.year) {
        return end.year === start.year
          ? `${start.fullZh} – ${end.shortZh}`
          : `${start.fullZh} – ${end.fullZh}`;
      }
    }
    return start.fullZh;
  }

  function initThemeAndChrome() {
    const saved = localStorage.getItem('raphunt_theme');
    if (saved === 'dark' || saved === 'light') {
      document.documentElement.dataset.theme = saved;
    }
    const toggleBtn = document.getElementById('themeToggle');
    if (toggleBtn) {
      toggleBtn.textContent = document.documentElement.dataset.theme === 'dark' ? '☀' : '◐';
      toggleBtn.addEventListener('click', () => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        localStorage.setItem('raphunt_theme', next);
        toggleBtn.textContent = next === 'dark' ? '☀' : '◐';
      });
    }

    // Nav dropdown toggle for 音乐分享
    document.querySelectorAll('[data-nav-dropdown]').forEach((wrap) => {
      const trigger = wrap.querySelector('.nav-dropdown-trigger');
      trigger?.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = !wrap.classList.contains('is-open');
        document.querySelectorAll('[data-nav-dropdown].is-open').forEach((other) => {
          if (other !== wrap) {
            other.classList.remove('is-open');
            other.querySelector('.nav-dropdown-trigger')?.setAttribute('aria-expanded', 'false');
          }
        });
        wrap.classList.toggle('is-open', open);
        trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    });
    document.addEventListener('click', () => {
      document.querySelectorAll('[data-nav-dropdown].is-open').forEach((w) => {
        w.classList.remove('is-open');
        w.querySelector('.nav-dropdown-trigger')?.setAttribute('aria-expanded', 'false');
      });
    });

    const activeMobileTab = document.querySelector('.nav-tabs--mobile .nav-link.is-active');
    if (activeMobileTab && typeof activeMobileTab.scrollIntoView === 'function') {
      activeMobileTab.scrollIntoView({ inline: 'end', block: 'nearest' });
    }
  }

  function parseCmsConcertMeta(bodyText) {
    const s = String(bodyText || '');
    const m = s.match(CONCERT_META_RE);
    if (!m) return { meta: {}, notes: s.trim() };
    let parsed = {};
    try {
      const obj = JSON.parse(m[1]);
      if (obj && typeof obj === 'object') parsed = obj;
    } catch {
      parsed = {};
    }
    return { meta: parsed, notes: s.slice(m[0].length).replace(/^<!--cms-style:\{[^\n]{2,300}\}-->\s*/, '').trim() };
  }

  function normalizeConcertItem(raw) {
    const region = ['CN', 'US', 'UK', 'EU', 'ASIA'].includes(raw.region) ? raw.region : 'US';
    const type = ['tour', 'festival', 'club'].includes(raw.type) ? raw.type : 'tour';
    const status = ['onsale', 'low', 'presale', 'soldout'].includes(raw.status) ? raw.status : 'onsale';
    return {
      id: String(raw.id || ''),
      artist: String(raw.artist || '').trim() || '待公布艺人',
      title: String(raw.title || '').trim() || '未命名演出',
      title_en: String(raw.title_en || '').trim(),
      subtitle: String(raw.subtitle || '').trim(),
      notes: String(raw.notes || '').trim(),
      date: String(raw.date || '').trim().slice(0, 10),
      end_date: String(raw.end_date || '').trim().slice(0, 10),
      time: String(raw.time || '').trim().slice(0, 5),
      beijing_time: String(raw.beijing_time || '').trim(),
      city: String(raw.city || '').trim() || '待公布城市',
      city_en: String(raw.city_en || '').trim(),
      country: String(raw.country || '').trim(),
      region,
      country_label: String(raw.country_label || REGION_LABELS[region] || '').trim(),
      venue: String(raw.venue || '').trim() || '待公布场馆',
      address: String(raw.address || '').trim(),
      type,
      type_label:
        String(raw.type_label || '').trim() ||
        { tour: '巡演 / 专场', festival: '大型音乐节', club: 'Livehouse / Club' }[type],
      status,
      status_label:
        String(raw.status_label || '').trim() ||
        { onsale: '在售', low: '余票紧张', presale: '即将开票', soldout: '已售罄' }[status],
      price_range: String(raw.price_range || '以票务页为准').trim(),
      support: String(raw.support || '').trim(),
      image: sanitizeHttpUrl(raw.image || ''),
      image_kind: raw.image_kind === 'artist' ? 'artist' : 'poster',
      tour_poster: sanitizeHttpUrl(raw.tour_poster || ''),
      detail_blocks: Array.isArray(raw.detail_blocks) ? raw.detail_blocks : [],
      url: sanitizeHttpUrl(raw.url || ''),
      source: String(raw.source || 'DopeMusicCN 编辑部').trim(),
      popularity: Number(raw.popularity) || 75,
      featured: Boolean(raw.featured),
      _pinned: Boolean(raw._pinned),
      _cmsCustom: Boolean(raw._cmsCustom),
      _cmsEdited: Boolean(raw._cmsEdited),
    };
  }

  function applyCmsConcertOverlay() {
    const cmsList = Array.isArray(state.cmsItems) ? state.cmsItems : [];
    const overrideMap = new Map();
    const customConcerts = [];

    for (const docItem of cmsList) {
      if (!docItem || docItem.published !== true) continue;
      const tags = Array.isArray(docItem.tags) ? docItem.tags : [];
      if (!tags.includes(CONCERT_TAG)) continue;
      const isDeleted = tags.includes(DELETED_TAG);

      if (docItem.mode === 'override' && docItem.sourceUrl) {
        overrideMap.set(docItem.sourceUrl, docItem);
      } else if (docItem.mode === 'custom' && !docItem.hidden && !isDeleted) {
        const { meta, notes } = parseCmsConcertMeta(docItem.bodyText);
        const dateFromPub = String(docItem.publishedAt || '').slice(0, 10);
        const dateVal = /^\d{4}-\d{2}-\d{2}$/.test(meta.date || '') ? meta.date : dateFromPub;
        customConcerts.push(
          normalizeConcertItem({
            id: `cms_${docItem.id}`,
            artist: meta.artist || docItem.title?.split(/[·—\-\s]/)[0] || '编辑部推荐',
            title: docItem.title || '演出专场',
            subtitle: docItem.summary || '',
            notes,
            date: dateVal,
            end_date: meta.end_date || '',
            time: meta.time || '19:30',
            beijing_time: meta.beijing_time || '',
            city: meta.city || '中国',
            city_en: meta.city_en || '',
            country: meta.country || meta.region || 'CN',
            region: meta.region || 'CN',
            country_label: meta.country_label || REGION_LABELS[meta.region || 'CN'] || '中国',
            venue: meta.venue || '详见正文',
            address: meta.address || '',
            type: meta.type || 'tour',
            status: meta.status || 'onsale',
            price_range: meta.price_range || '以官方票务为准',
            support: meta.support || '',
            image: docItem.image || '',
            tour_poster: meta.tour_poster || '',
            url: docItem.sourceUrl || '',
            source: docItem.source || 'DopeMusicCN 编辑部',
            popularity: docItem.pinned ? 100 : 90,
            featured: Boolean(docItem.pinned),
            _pinned: Boolean(docItem.pinned),
            _cmsCustom: true,
          })
        );
      }
    }

    const merged = [];
    for (const raw of state.rawConcerts) {
      const ov = raw.url ? overrideMap.get(raw.url) : null;
      if (!ov) {
        merged.push(normalizeConcertItem(raw));
        continue;
      }
      const tags = Array.isArray(ov.tags) ? ov.tags : [];
      if (ov.hidden === true || tags.includes(DELETED_TAG)) continue;
      const { meta, notes } = parseCmsConcertMeta(ov.bodyText);
      merged.push(
        normalizeConcertItem({
          ...raw,
          ...meta,
          title: (ov.title || '').trim() || raw.title,
          subtitle: (ov.summary || '').trim() || raw.subtitle,
          source: (ov.source || '').trim() || raw.source,
          image: (ov.image || '').trim() || raw.image,
          notes: notes || raw.notes || '',
          _pinned: Boolean(ov.pinned),
          featured: Boolean(ov.pinned || raw.featured),
          _cmsEdited: true,
        })
      );
    }

    const now = new Date();
    const all = [...customConcerts, ...merged].filter((c) => !isPastConcert(c, now));
    all.sort((a, b) => {
      if (a._pinned !== b._pinned) return a._pinned ? -1 : 1;
      const d = (a.date || '9999-12-31').localeCompare(b.date || '9999-12-31');
      if (d !== 0) return d;
      return b.popularity - a.popularity;
    });
    state.concerts = all;
  }

  function getLocalIsoDate(dt = new Date()) {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function isPastConcert(concert, now = new Date()) {
    const effDate = String(concert?.end_date || concert?.date || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effDate)) return false;

    const todayIso = getLocalIsoDate(now);
    if (effDate < todayIso) return true;

    if (effDate === todayIso && !concert?.end_date) {
      const bj = String(concert?.beijing_time || '').match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2})/);
      if (bj) {
        const startMs = Date.parse(`${bj[1]}T${bj[2]}:${bj[3]}:00+08:00`);
        if (Number.isFinite(startMs) && now.getTime() > startMs + 3 * 3600 * 1000) {
          return true;
        }
      } else if (/^\d{2}:\d{2}$/.test(concert?.time || '')) {
        const [y, m, d] = effDate.split('-').map(Number);
        const [hh, mm] = concert.time.split(':').map(Number);
        const startMs = new Date(y, m - 1, d, hh, mm, 0).getTime();
        if (Number.isFinite(startMs) && now.getTime() > startMs + 3 * 3600 * 1000) {
          return true;
        }
      }
    }
    return false;
  }

  function statusClass(status) {
    if (status === 'low') return 'concert-badge concert-badge--low';
    if (status === 'presale') return 'concert-badge concert-badge--presale';
    if (status === 'soldout') return 'concert-badge concert-badge--soldout';
    return 'concert-badge concert-badge--onsale';
  }

  function getFilteredConcerts() {
    const q = state.query.trim().toLowerCase();
    const today = new Date();
    const d30 = getLocalIsoDate(new Date(today.getTime() + 30 * 86400000));
    const d90 = getLocalIsoDate(new Date(today.getTime() + 90 * 86400000));

    return state.concerts.filter((c) => {
      if (isPastConcert(c, today)) return false;
      if (state.onlySaved && !isSavedConcert(c)) return false;
      if (state.region !== 'all' && c.region !== state.region) return false;
      if (state.type !== 'all' && c.type !== state.type) return false;
      if (state.artistFilter && c.artist !== state.artistFilter) return false;
      if (state.cityFilter && c.city !== state.cityFilter) return false;
      if (state.timeRange === '30d' && c.date && c.date > d30) return false;
      if (state.timeRange === '90d' && c.date && c.date > d90) return false;
      if (state.timeRange === 'later' && c.date && c.date <= d90) return false;
      if (q) {
        const hay = `${c.artist} ${c.title} ${c.title_en} ${c.subtitle} ${c.city} ${c.city_en} ${c.country_label} ${c.venue} ${c.support}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function updateSavedCount() {
    const savedCountEl = document.getElementById('concertSavedCount');
    const savedBtn = document.getElementById('concertSavedToggle');

    const savedCnt = state.concerts.filter((c) => isSavedConcert(c)).length;
    if (savedCountEl) savedCountEl.textContent = String(savedCnt);
    if (savedBtn) {
      savedBtn.classList.toggle('is-active', state.onlySaved);
      savedBtn.setAttribute('aria-pressed', state.onlySaved ? 'true' : 'false');
    }
  }

  function renderSpotlight() {
    const wrap = document.getElementById('concertsSpotlight');
    if (!wrap) return;
    if (state.concerts.length < 3) {
      wrap.classList.add('is-hidden');
      return;
    }

    // Pick 3 diverse featured concerts: prefer pinned/featured across festival + UK/US + CN
    const sorted = [...state.concerts].sort((a, b) => {
      if (a._pinned !== b._pinned) return a._pinned ? -1 : 1;
      if (a.featured !== b.featured) return a.featured ? -1 : 1;
      return b.popularity - a.popularity;
    });

    const picks = [];
    const usedIds = new Set();
    const pickFirst = (pred) => {
      const hit = sorted.find((c) => !usedIds.has(c.id) && pred(c));
      if (hit) {
        picks.push(hit);
        usedIds.add(hit.id);
      }
    };

    pickFirst((c) => c._pinned || c.type === 'festival');
    pickFirst((c) => c.region === 'UK' || c.region === 'US' || c.region === 'EU');
    pickFirst((c) => c.region === 'CN');
    while (picks.length < 3) {
      const next = sorted.find((c) => !usedIds.has(c.id));
      if (!next) break;
      picks.push(next);
      usedIds.add(next.id);
    }

    const [main, sec1, sec2] = picks;
    const renderPosterBg = (c, w) =>
      c.image
        ? `<img src="${escapeHtml(proxifyImage(c.image, w))}" alt="" class="concert-spot-bg" referrerpolicy="no-referrer" loading="lazy" onerror="this.remove()" />`
        : '';

    wrap.classList.remove('is-hidden');
    wrap.innerHTML = `
      <article class="concert-spot-card concert-spot-card--lead" data-open-concert="${escapeHtml(main.id)}" tabindex="0">
        ${renderPosterBg(main, 720)}
        <div class="concert-spot-scrim"></div>
        <div class="concert-spot-content">
          <div class="concert-spot-top">
            <span class="concert-spot-tag">${main._pinned ? '置顶推荐' : escapeHtml(main.type_label)}</span>
            <span class="concert-spot-date">${escapeHtml(formatDateRangeZh(main))}</span>
          </div>
          <div class="concert-spot-bottom">
            <div class="concert-spot-loc">${escapeHtml(main.country_label)} · ${escapeHtml(main.city)} · ${escapeHtml(main.venue)}</div>
            <h3 class="concert-spot-title">${escapeHtml(main.title)}</h3>
            <p class="concert-spot-desc">${escapeHtml(main.subtitle)}</p>
          </div>
        </div>
      </article>
      <div class="concert-spot-side">
        ${[sec1, sec2]
          .filter(Boolean)
          .map((c, idx) => {
            const isPortraitPoster = c.region === 'CN' && c.image_kind === 'poster' && Boolean(c.image);
            return `
          <article class="concert-spot-card concert-spot-card--sub ${idx === 1 ? 'concert-spot-card--alt' : ''} ${isPortraitPoster ? 'concert-spot-card--portrait' : ''}" data-open-concert="${escapeHtml(c.id)}" tabindex="0">
            ${renderPosterBg(c, isPortraitPoster ? 180 : 480)}
            <div class="concert-spot-scrim"></div>
            <div class="concert-spot-content">
              <div class="concert-spot-top">
                <span class="concert-spot-tag concert-spot-tag--subtle">${c.region === 'CN' ? '中国说唱焦点' : '欧美巡演精选'}</span>
                <span class="concert-spot-date">${escapeHtml(formatDateRangeZh(c))}</span>
              </div>
              <div class="concert-spot-bottom ${isPortraitPoster ? 'concert-spot-bottom--with-thumb' : ''}">
                <div class="concert-spot-text">
                  <h3 class="concert-spot-title concert-spot-title--sm">${escapeHtml(c.title)}</h3>
                  <div class="concert-spot-loc">${escapeHtml(c.country_label)} · ${escapeHtml(c.city)} · ${escapeHtml(c.venue)}</div>
                </div>
                ${
                  isPortraitPoster
                    ? `<img src="${escapeHtml(proxifyImage(c.image, 240))}" alt="" class="concert-spot-mini-poster" referrerpolicy="no-referrer" loading="lazy" onerror="this.remove()" />`
                    : ''
                }
              </div>
            </div>
          </article>`;
          })
          .join('')}
      </div>
    `;

    wrap.querySelectorAll('[data-open-concert]').forEach((card) => {
      card.addEventListener('click', () => openConcertDrawer(card.dataset.openConcert));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openConcertDrawer(card.dataset.openConcert);
        }
      });
    });
  }

  function renderActiveChipBar() {
    const bar = document.getElementById('concertActiveChipBar');
    if (!bar) return;
    const parts = [];
    if (state.onlySaved) parts.push('仅看「想看」');
    if (state.artistFilter) parts.push(`艺人：${state.artistFilter}`);
    if (state.cityFilter) parts.push(`城市：${state.cityFilter}`);
    if (!parts.length) {
      bar.classList.add('is-hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('is-hidden');
    bar.innerHTML = `
      <span>当前筛选：<strong>${escapeHtml(parts.join(' · '))}</strong></span>
      <button type="button" id="concertChipClearBtn" class="concerts-reset-link">清除 ×</button>
    `;
    document.getElementById('concertChipClearBtn')?.addEventListener('click', () => {
      state.artistFilter = '';
      state.cityFilter = '';
      state.onlySaved = false;
      renderAll();
    });
  }

  function renderConcertsList() {
    const root = document.getElementById('concertsListRoot');
    const countEl = document.getElementById('concertResultCount');
    const resetBtn = document.getElementById('concertResetBtn');
    if (!root) return;

    const items = getFilteredConcerts();
    const hasFilter =
      state.region !== 'all' ||
      state.timeRange !== 'all' ||
      state.type !== 'all' ||
      Boolean(state.query.trim()) ||
      Boolean(state.artistFilter) ||
      Boolean(state.cityFilter) ||
      state.onlySaved;

    if (countEl) countEl.textContent = `共 ${items.length} 场演出`;
    if (resetBtn) resetBtn.classList.toggle('is-hidden', !hasFilter);
    renderActiveChipBar();

    if (!items.length) {
      root.innerHTML = `
        <div class="panel-card concerts-empty">
          <h3>暂无匹配的演出场次</h3>
          <p>可以尝试切换地区（中国说唱 / 北美 / 英国 / 欧洲大陆）、放宽时间范围或清空搜索关键词。</p>
          <button type="button" id="concertsEmptyReset" class="primary-link-btn">查看全部演出</button>
        </div>`;
      document.getElementById('concertsEmptyReset')?.addEventListener('click', resetAllFilters);
      return;
    }

    // Group chronologically by YYYY-MM (pinned shows grouped cleanly at top if any)
    const groups = new Map();
    items.forEach((c) => {
      const key = c._pinned ? 'PINNED' : (c.date || 'TBA').slice(0, 7);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    });

    let html = '';
    groups.forEach((groupItems, key) => {
      let heading = '待定时间';
      if (key === 'PINNED') {
        heading = '编辑部置顶推荐';
      } else if (/^\d{4}-\d{2}$/.test(key)) {
        const [y, m] = key.split('-').map(Number);
        heading = `${y} 年 ${m} 月`;
      }
      html += `
        <div class="concert-month-group">
          <div class="concert-month-head">
            <span class="concert-month-title">${escapeHtml(heading)}</span>
            <span class="concert-month-line"></span>
            <span class="concert-month-count">${groupItems.length} 场</span>
          </div>
          <div class="panel-card concert-rows-card">
            ${groupItems
              .map((c) => {
                const dp = parseDateParts(c.date);
                const endDp = c.end_date && c.end_date !== c.date ? parseDateParts(c.end_date) : null;
                const saved = isSavedConcert(c);
                const dateSub = endDp ? `至 ${endDp.shortZh}` : `${dp.weekday} ${c.time}`;
                const monogram = escapeHtml((c.artist || 'LIVE').slice(0, 2).toUpperCase());
                const thumb = c.image
                  ? `<div class="concert-row-thumb-wrap"><img src="${escapeHtml(proxifyImage(c.image, 240))}" alt="${escapeHtml(c.artist)}" class="concert-row-thumb" referrerpolicy="no-referrer" loading="lazy" onerror="this.remove()" /><span class="concert-row-thumb-fallback" aria-hidden="true">${monogram}</span></div>`
                  : `<div class="concert-row-thumb-wrap"><span class="concert-row-thumb-fallback" aria-hidden="true">${monogram}</span></div>`;
                return `
                  <article class="concert-row" data-open-concert="${escapeHtml(c.id)}">
                    <div class="concert-date-box">
                      <span class="concert-date-mon">${escapeHtml(dp.monthZh)}</span>
                      <strong class="concert-date-day">${escapeHtml(dp.dayZh)}</strong>
                      <span class="concert-date-sub">${escapeHtml(dateSub.trim())}</span>
                    </div>
                    ${thumb}
                    <div class="concert-row-main">
                      <div class="concert-row-title-line">
                        <h3 class="concert-row-title">${escapeHtml(c.title)}</h3>
                        <span class="${statusClass(c.status)}">${escapeHtml(c.status_label)}</span>
                        ${c._pinned ? '<span class="concert-badge concert-badge--pin">置顶</span>' : ''}
                      </div>
                      ${c.subtitle ? `<p class="concert-row-sub">${escapeHtml(c.subtitle)}</p>` : ''}
                      <div class="concert-row-meta">
                        <span class="concert-row-city">${escapeHtml(c.country_label)} · ${escapeHtml(c.city)}</span>
                        <span>📍 ${escapeHtml(c.venue)}</span>
                        <span class="concert-price">${escapeHtml(c.price_range)}</span>
                        <span class="concert-source-tag">${escapeHtml(c.source)}</span>
                      </div>
                    </div>
                    <div class="concert-row-actions">
                      <button type="button" class="icon-btn concert-save-mini ${saved ? 'is-saved' : ''}" data-save-concert="${escapeHtml(c.id)}">
                        ${saved ? '★ 已想看' : '☆ 想看'}
                      </button>
                      <button type="button" class="primary-link-btn concert-detail-btn" data-open-concert="${escapeHtml(c.id)}">
                        详情 / 购票
                      </button>
                    </div>
                  </article>`;
              })
              .join('')}
          </div>
        </div>`;
    });
    root.innerHTML = html;

    root.querySelectorAll('[data-save-concert]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const c = state.concerts.find((x) => x.id === btn.dataset.saveConcert);
        if (!c) return;
        toggleSavedConcert(c);
        updateSavedCount();
        renderConcertsList();
      });
    });

    root.querySelectorAll('article[data-open-concert], button[data-open-concert]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-save-concert]')) return;
        openConcertDrawer(el.dataset.openConcert);
      });
    });
  }

  function renderSidebar() {
    const artistRoot = document.getElementById('concertArtistRank');
    const cityRoot = document.getElementById('concertCityHubs');

    if (artistRoot) {
      const map = new Map();
      state.concerts.forEach((c) => {
        const prev = map.get(c.artist) || { count: 0, pop: 0, label: c.country_label };
        map.set(c.artist, {
          count: prev.count + 1,
          pop: Math.max(prev.pop, c.popularity + (c._pinned ? 20 : 0)),
          label: prev.label,
        });
      });
      const ranked = Array.from(map.entries())
        .sort((a, b) => b[1].pop - a[1].pop)
        .slice(0, 10);

      artistRoot.innerHTML = ranked
        .map(([artist, info], idx) => {
          const active = state.artistFilter === artist;
          return `
            <button type="button" class="concert-rank-item ${active ? 'is-active' : ''}" data-artist-filter="${escapeHtml(artist)}">
              <span class="concert-rank-left">
                <span class="concert-rank-num">${String(idx + 1).padStart(2, '0')}</span>
                <span class="concert-rank-name">${escapeHtml(artist)}</span>
              </span>
              <span class="concert-rank-meta">${info.count} 场 · ${escapeHtml(info.label)}</span>
            </button>`;
        })
        .join('');

      artistRoot.querySelectorAll('[data-artist-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.artistFilter;
          state.artistFilter = state.artistFilter === val ? '' : val;
          renderAll();
        });
      });
    }

    if (cityRoot) {
      const cmap = new Map();
      state.concerts.forEach((c) => {
        if (!c.city) return;
        cmap.set(c.city, (cmap.get(c.city) || 0) + 1);
      });
      const cities = Array.from(cmap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 16);

      cityRoot.innerHTML = cities
        .map(([city, cnt]) => {
          const active = state.cityFilter === city;
          return `
            <button type="button" class="filter-pill ${active ? 'is-active' : ''}" data-city-filter="${escapeHtml(city)}">
              ${escapeHtml(city)} <span class="concert-city-cnt">${cnt}</span>
            </button>`;
        })
        .join('');

      cityRoot.querySelectorAll('[data-city-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cityFilter;
          state.cityFilter = state.cityFilter === val ? '' : val;
          renderAll();
        });
      });
    }
  }

  function findRelatedSiteArticles(concert) {
    if (!state.relatedPool.length) return [];
    const tokens = [];
    const rawArtist = (concert.artist || '').trim();
    if (rawArtist.length >= 2) tokens.push(rawArtist.toLowerCase());
    rawArtist
      .split(/[（(）)/、,&×x]+/i)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3)
      .forEach((t) => tokens.push(t.toLowerCase()));
    const uniqTokens = Array.from(new Set(tokens));
    if (!uniqTokens.length) return [];

    const matches = [];
    for (const art of state.relatedPool) {
      const hay = `${art.title || ''} ${art.summary || ''} ${(art.tags || []).join(' ')}`.toLowerCase();
      if (uniqTokens.some((tok) => hay.includes(tok))) {
        matches.push(art);
      }
      if (matches.length >= 4) break;
    }
    return matches;
  }

  function downloadConcertIcs(c) {
    if (!c || !/^\d{4}-\d{2}-\d{2}$/.test(c.date || '')) {
      showToast('该场次暂未公布具体日期');
      return;
    }
    const cleanDate = c.date.replace(/-/g, '');
    const hhmm = (c.time || '19:30').replace(':', '').padEnd(4, '0');
    const startStamp = `${cleanDate}T${hhmm}00`;
    const endH = String(Math.min(23, Number(hhmm.slice(0, 2)) + 3)).padStart(2, '0');
    const endStamp = `${cleanDate}T${endH}${hhmm.slice(2, 4)}00`;
    const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//DopeMusicCN//Concerts//ZH',
      'BEGIN:VEVENT',
      `UID:${c.id}@dopemusiccn.cloud.run`,
      `DTSTART:${startStamp}`,
      `DTEND:${endStamp}`,
      `SUMMARY:${esc(c.title)}`,
      `LOCATION:${esc(`${c.venue}, ${c.city} ${c.address}`.trim())}`,
      `DESCRIPTION:${esc(`${c.subtitle}\n官方票务：${c.url || 'https://dopemusiccn.cloud.run/concerts.html'}`)}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(c.artist || 'concert').replace(/[^A-Za-z0-9\u4e00-\u9fff]+/g, '_')}_${c.date}.ics`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 300);
    showToast('已下载日历提醒文件 (.ics)');
  }

  function renderCmsNotesHtml(rawNotes) {
    const clean = String(rawNotes || '').trim();
    if (!clean) return '';
    return clean
      .split(/\n\s*\n/)
      .map((chunk) => chunk.trim())
      .filter(Boolean)
      .map((chunk) => {
        const imgM = chunk.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
        if (imgM) {
          const cap = imgM[1].split('|')[0].trim();
          const url = imgM[2].trim();
          const isData = /^data:image\/(?:webp|jpeg|png|gif);base64,/i.test(url);
          const safeSrc = isData ? url : proxifyImage(url, 720);
          if (!safeSrc) return '';
          return `<figure class="concert-detail-figure"><img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(cap)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.remove()" />${cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : ''}</figure>`;
        }
        return `<p class="concert-detail-text">${escapeHtml(chunk).replace(/\n/g, '<br/>')}</p>`;
      })
      .filter(Boolean)
      .join('');
  }

  function renderConcertDetailHtml(c) {
    const parts = [];
    const shownUrls = new Set();

    if (c.notes) {
      const notesHtml = renderCmsNotesHtml(c.notes);
      if (notesHtml) {
        parts.push(notesHtml);
        Array.from(String(c.notes).matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)).forEach((m) => shownUrls.add(m[1]));
      }
    }

    if (c.tour_poster && !shownUrls.has(c.tour_poster)) {
      const caption = c.type === 'festival' ? '官方音乐节宣传海报' : '官方巡演宣传海报';
      parts.push(
        `<figure class="concert-detail-figure concert-detail-figure--tour">
          <img src="${escapeHtml(proxifyImage(c.tour_poster, 1200))}" alt="${escapeHtml(`${c.artist} ${caption}`)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.remove()" />
          <figcaption>${caption}</figcaption>
        </figure>`
      );
      shownUrls.add(c.tour_poster);
    }

    if (!(c._cmsEdited && c.notes) && Array.isArray(c.detail_blocks) && c.detail_blocks.length) {
      c.detail_blocks.forEach((b) => {
        if (!b || typeof b !== 'object') return;
        if (b.type === 'text' && String(b.content || '').trim()) {
          parts.push(`<p class="concert-detail-text">${escapeHtml(b.content).replace(/\n/g, '<br/>')}</p>`);
        } else if (b.type === 'image' && b.url) {
          const cleanUrl = sanitizeHttpUrl(b.url);
          if (!cleanUrl || shownUrls.has(cleanUrl)) return;
          shownUrls.add(cleanUrl);
          const cap = String(b.caption || '').trim();
          parts.push(
            `<figure class="concert-detail-figure">
              <img src="${escapeHtml(proxifyImage(cleanUrl, 720))}" alt="${escapeHtml(cap || c.title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.remove()" />
              ${cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : ''}
            </figure>`
          );
        }
      });
    }

    if (!parts.length) {
      parts.push(`<p class="concert-detail-text">${escapeHtml(c.subtitle || '点击下方「官方购票」查看完整场次安排与入场须知。')}</p>`);
    }
    return parts.join('');
  }

  function openConcertDrawer(id) {
    const c = state.concerts.find((x) => x.id === id);
    if (!c) return;
    state.activeId = id;
    const dp = parseDateParts(c.date);
    const saved = isSavedConcert(c);
    const otherStops = state.concerts.filter((x) => x.artist === c.artist && x.id !== c.id).slice(0, 6);
    const relatedArticles = findRelatedSiteArticles(c);

    const metaEl = document.getElementById('concertDrawerMeta');
    const bodyEl = document.getElementById('concertDrawerBody');
    const bmBtn = document.getElementById('concertDrawerBookmark');
    const icsBtn = document.getElementById('concertDrawerIcs');
    const ticketLink = document.getElementById('concertDrawerTicketLink');

    if (metaEl) metaEl.textContent = `${c.country_label} · ${c.city} · ${c.source}`;
    if (bmBtn) {
      bmBtn.textContent = saved ? '★ 已想看' : '☆ 想看';
      bmBtn.classList.toggle('is-saved', saved);
      bmBtn.onclick = () => {
        toggleSavedConcert(c);
        updateSavedCount();
        renderConcertsList();
        openConcertDrawer(c.id);
      };
    }
    if (icsBtn) {
      icsBtn.onclick = () => downloadConcertIcs(c);
    }
    if (ticketLink) {
      if (c.url) {
        ticketLink.href = c.url;
        ticketLink.classList.remove('is-hidden');
      } else {
        ticketLink.classList.add('is-hidden');
      }
    }

    const detailHtml = renderConcertDetailHtml(c);
    const dateLine = `${formatDateRangeZh(c)}${dp.weekday ? ` · ${dp.weekday}` : ''}${c.time ? ` ${c.time}` : ''}`;

    if (bodyEl) {
      bodyEl.innerHTML = `
        <article class="drawer-article concert-drawer-article">
          ${
            c.image
              ? `<div class="concert-drawer-poster-wrap">
                  <img src="${escapeHtml(proxifyImage(c.image, 120))}" alt="" aria-hidden="true" class="concert-drawer-poster-bg" referrerpolicy="no-referrer" onerror="this.remove()" />
                  <img src="${escapeHtml(proxifyImage(c.image, 720))}" alt="${escapeHtml(c.title)}" class="concert-drawer-poster" referrerpolicy="no-referrer" onerror="this.parentElement.remove()" />
                </div>`
              : ''
          }
          <div class="concert-drawer-kicker">
            <span class="${statusClass(c.status)}">${escapeHtml(c.status_label)}</span>
            <span class="concert-type-pill">${escapeHtml(c.type_label)}</span>
            ${c._pinned ? '<span class="concert-badge concert-badge--pin">编辑部置顶</span>' : ''}
          </div>
          <h2 class="drawer-title">${escapeHtml(c.title)}</h2>
          ${c.title_en && c.title_en !== c.title ? `<p class="concert-drawer-en">${escapeHtml(c.title_en)}</p>` : ''}
          ${c.subtitle ? `<p class="concert-drawer-lead">${escapeHtml(c.subtitle)}</p>` : ''}

          <div class="concert-info-grid">
            <div class="concert-info-cell">
              <span class="concert-info-label">当地时间</span>
              <strong class="concert-info-val">${escapeHtml(dateLine)}</strong>
              ${c.beijing_time ? `<span class="concert-info-sub">${escapeHtml(c.beijing_time)}</span>` : ''}
            </div>
            <div class="concert-info-cell">
              <span class="concert-info-label">票价参考 / 票务来源</span>
              <strong class="concert-info-val">${escapeHtml(c.price_range)}</strong>
              <span class="concert-info-sub">${escapeHtml(c.source)}</span>
            </div>
            <div class="concert-info-cell concert-info-cell--full">
              <span class="concert-info-label">演出场馆与地点</span>
              <strong class="concert-info-val">${escapeHtml(c.venue)}</strong>
              <span class="concert-info-sub">
                ${escapeHtml(c.country_label)} · ${escapeHtml(c.city)}${c.address ? `（${escapeHtml(c.address)}）` : ''}
              </span>
            </div>
            ${
              c.support
                ? `<div class="concert-info-cell concert-info-cell--full">
                    <span class="concert-info-label">特邀嘉宾 / 同场阵容</span>
                    <strong class="concert-info-val">${escapeHtml(c.support)}</strong>
                  </div>`
                : ''
            }
          </div>

          <section class="concert-drawer-section concert-detail-section">
            <h3 class="concert-drawer-section-title">演出详情</h3>
            <div class="concert-detail-body">${detailHtml}</div>
          </section>

          ${
            otherStops.length
              ? `<section class="concert-drawer-section">
                  <h3 class="concert-drawer-section-title">${escapeHtml(c.artist)} 其他巡演场次</h3>
                  <div class="concert-stops-list">
                    ${otherStops
                      .map((s) => {
                        const sdp = parseDateParts(s.date);
                        return `
                      <button type="button" class="concert-stop-btn" data-switch-concert="${escapeHtml(s.id)}">
                        <span><strong>${escapeHtml(sdp.fullZh)}</strong> · ${escapeHtml(s.country_label)} ${escapeHtml(s.city)} · ${escapeHtml(s.venue)}</span>
                        <span class="concert-stop-go">查看 →</span>
                      </button>`;
                      })
                      .join('')}
                  </div>
                </section>`
              : ''
          }

          ${
            relatedArticles.length
              ? `<section class="concert-drawer-section">
                  <h3 class="concert-drawer-section-title">站内相关资讯与乐评</h3>
                  <div class="concert-related-list">
                    ${relatedArticles
                      .map((a) => {
                        const chLabel = a._ch === 'reviews' ? '乐评解析' : a._ch === 'flash' ? '实时X' : '官方资讯';
                        const href = a._ch === 'flash' ? './flash.html' : a._ch === 'reviews' ? './index.html#reviews' : './index.html';
                        return `
                          <a href="${href}" class="concert-related-item">
                            <span class="concert-related-tag">${chLabel}</span>
                            <span class="concert-related-title">${escapeHtml(a.title)}</span>
                          </a>`;
                      })
                      .join('')}
                  </div>
                </section>`
              : ''
          }
        </article>
      `;

      bodyEl.querySelectorAll('[data-switch-concert]').forEach((btn) => {
        btn.addEventListener('click', () => openConcertDrawer(btn.dataset.switchConcert));
      });
      bodyEl.scrollTop = 0;
    }

    const overlay = document.getElementById('concertDrawerOverlay');
    const drawer = document.getElementById('concertDetailDrawer');
    overlay?.classList.add('is-open');
    overlay?.setAttribute('aria-hidden', 'false');
    drawer?.classList.add('is-open');
    drawer?.setAttribute('aria-hidden', 'false');
    drawer?.removeAttribute('inert');
    document.body.classList.add('is-drawer-open');
    document.body.style.overflow = 'hidden';
  }

  function closeConcertDrawer() {
    const overlay = document.getElementById('concertDrawerOverlay');
    const drawer = document.getElementById('concertDetailDrawer');
    overlay?.classList.remove('is-open');
    overlay?.setAttribute('aria-hidden', 'true');
    drawer?.classList.remove('is-open');
    drawer?.setAttribute('aria-hidden', 'true');
    drawer?.setAttribute('inert', '');
    document.body.classList.remove('is-drawer-open');
    document.body.style.overflow = '';
    state.activeId = null;
  }

  function resetAllFilters() {
    state.region = 'all';
    state.timeRange = 'all';
    state.type = 'all';
    state.query = '';
    state.artistFilter = '';
    state.cityFilter = '';
    state.onlySaved = false;
    const sEl = document.getElementById('concertSearchInput');
    const tEl = document.getElementById('concertTimeFilter');
    const tyEl = document.getElementById('concertTypeFilter');
    if (sEl) sEl.value = '';
    if (tEl) tEl.value = 'all';
    if (tyEl) tyEl.value = 'all';
    document.querySelectorAll('#concertRegionTabs [data-region]').forEach((btn) => {
      const active = btn.dataset.region === 'all';
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    renderAll();
  }

  function renderAll() {
    updateSavedCount();
    renderSpotlight();
    renderConcertsList();
    renderSidebar();
  }

  function bindEvents() {
    document.getElementById('concertSearchInput')?.addEventListener('input', (e) => {
      state.query = e.target.value;
      renderConcertsList();
    });
    document.getElementById('concertTimeFilter')?.addEventListener('change', (e) => {
      state.timeRange = e.target.value;
      renderConcertsList();
    });
    document.getElementById('concertTypeFilter')?.addEventListener('change', (e) => {
      state.type = e.target.value;
      renderConcertsList();
    });
    document.querySelectorAll('#concertRegionTabs [data-region]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.region = btn.dataset.region;
        document.querySelectorAll('#concertRegionTabs [data-region]').forEach((other) => {
          const active = other === btn;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderConcertsList();
      });
    });
    document.getElementById('concertSavedToggle')?.addEventListener('click', () => {
      state.onlySaved = !state.onlySaved;
      updateSavedCount();
      renderConcertsList();
    });
    document.getElementById('concertResetBtn')?.addEventListener('click', resetAllFilters);

    document.getElementById('closeConcertDrawer')?.addEventListener('click', closeConcertDrawer);
    document.getElementById('concertDrawerOverlay')?.addEventListener('click', closeConcertDrawer);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.activeId) closeConcertDrawer();
    });

    window.addEventListener('dopecms:ready', (e) => {
      const items = e?.detail?.items;
      if (Array.isArray(items)) {
        state.cmsItems = items;
        applyCmsConcertOverlay();
        renderAll();
      }
    });
  }

  async function loadRelatedSiteContent() {
    const files = [
      ['news', './data/news.json'],
      ['reviews', './data/reviews.json'],
      ['flash', './data/flash.json'],
    ];
    const pool = [];
    await Promise.all(
      files.map(async ([ch, url]) => {
        try {
          const resp = await fetch(url);
          if (!resp.ok) return;
          const data = await resp.json();
          const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
          list.slice(0, 80).forEach((item) => {
            if (item && item.title) pool.push({ ...item, _ch: ch });
          });
        } catch {
          // ignore
        }
      })
    );
    state.relatedPool = pool;
  }

  async function boot() {
    initThemeAndChrome();
    bindEvents();

    // Load concerts JSON
    try {
      const resp = await fetch('./data/concerts.json');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = await resp.json();
      state.updatedAt = payload?.updated_at || '';
      state.rawConcerts = Array.isArray(payload?.items) ? payload.items : Array.isArray(payload) ? payload : [];
    } catch (err) {
      console.warn('Failed to load concerts.json:', err);
      state.rawConcerts = [];
    }

    if (window.DopeAuth?.getCachedCmsItems) {
      const cached = window.DopeAuth.getCachedCmsItems();
      if (Array.isArray(cached) && cached.length) state.cmsItems = cached;
    }

    applyCmsConcertOverlay();
    renderAll();

    // Check URL hash for direct concert link (#concert=<id>)
    const hashMatch = window.location.hash.match(/concert=([^&]+)/);
    if (hashMatch) {
      const targetId = decodeURIComponent(hashMatch[1]);
      if (state.concerts.some((c) => c.id === targetId)) {
        openConcertDrawer(targetId);
      }
    }

    // Load CMS overrides & site articles asynchronously
    window.DopeAuth?.loadPublishedCmsItems?.().catch(() => {});
    loadRelatedSiteContent();
  }

  boot();
})();

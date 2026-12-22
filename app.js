const PAGE_SIZE = 20;

const SECTION_META = {
  news: { label: '音乐资讯', subtitle: 'HIP-HOP NEWS' },
  releases: { label: '新音乐发行', subtitle: 'FRESH DROPS' },
  reviews: { label: '音乐评论', subtitle: 'ALBUM REVIEWS' },
};

const state = {
  tab: 'news',
  source: '全部',
  tag: '全部',
  sort: 'latest',
  search: '',
  onlyBookmarked: false,
  visibleCount: PAGE_SIZE,
  data: { news: [], releases: [], reviews: [] },
  bookmarks: JSON.parse(localStorage.getItem('raphunt_bookmarks') || '[]'),
  langMode: localStorage.getItem('raphunt_lang') || 'zh', // 'zh' | 'bi' | 'en'
  largeFont: localStorage.getItem('raphunt_font_lg') === '1',
  currentList: [],
  currentIndex: -1,
};

const escapeHtml = (s = '') =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function formatRelative(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffM = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffM >= 0 && diffM < 1) return '刚刚';
  if (diffM >= 1 && diffM < 60) return `${diffM}m 前`;
  const diffH = Math.floor(diffM / 60);
  if (diffH >= 1 && diffH < 24) return `${diffH}h 前`;
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

function hasTranslation(item) {
  if (item.title_en || item.summary_en) return true;
  return (item.content_blocks || []).some((b) => b && b.content_en);
}

function getInitials(title = '') {
  const cleaned = title.replace(/[^A-Za-z0-9\u4e00-\u9fff\s]/g, '').trim();
  if (!cleaned) return 'RH';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

async function loadJsonSafe(path) {
  try {
    const res = await fetch(`${path}?t=${Date.now()}`);
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json) ? json : [];
  } catch {
    return [];
  }
}

async function loadAllData() {
  document.getElementById('statusText').textContent = '正在同步 data/*.json ...';
  const [news, reviews, releases] = await Promise.all([
    loadJsonSafe('./data/news.json'),
    loadJsonSafe('./data/reviews.json'),
    loadJsonSafe('./data/releases.json'),
  ]);
  state.data = { news, reviews, releases };
  render();
}

function getFilteredItems() {
  let list = [...(state.data[state.tab] || [])];
  if (state.onlyBookmarked) {
    list = list.filter((i) => state.bookmarks.includes(i.url));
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
      const ra = a.rating != null && a.rating !== '' ? Number(a.rating) : -1;
      const rb = b.rating != null && b.rating !== '' ? Number(b.rating) : -1;
      if (rb !== ra) return rb - ra;
      return String(b.published_at || '').localeCompare(String(a.published_at || ''));
    });
  } else {
    list.sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || '')));
  }
  return list;
}

function renderEditionHeader() {
  const meta = SECTION_META[state.tab];
  document.getElementById('editionSectionName').textContent = meta.label;
  const now = new Date();
  const dateStr = now.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });
  document.getElementById('editionDate').textContent = `${meta.subtitle} · ${dateStr}`;

  const sortSelect = document.getElementById('sortSelect');
  const ratingOpt = sortSelect.querySelector('option[value="rating"]');
  if (state.tab === 'reviews') {
    ratingOpt.hidden = false;
  } else {
    ratingOpt.hidden = true;
    if (state.sort === 'rating') {
      state.sort = 'latest';
      sortSelect.value = 'latest';
    }
  }
}

function renderTabs() {
  const counts = {
    news: state.data.news.length,
    releases: state.data.releases.length,
    reviews: state.data.reviews.length,
  };
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const key = btn.dataset.tab;
    const active = key === state.tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    const countEl = btn.querySelector('.tab-count');
    if (countEl) countEl.textContent = counts[key];
  });
}

function renderSourceAndTags() {
  const list = state.data[state.tab] || [];
  const sources = ['全部', ...new Set(list.map((i) => i.source).filter(Boolean))];
  if (!sources.includes(state.source)) state.source = '全部';

  const sf = document.getElementById('sourceFilters');
  sf.innerHTML = sources
    .map(
      (s) => `
      <button type="button" data-source="${escapeHtml(s)}" class="pill-btn ${
        s === state.source ? 'is-active' : ''
      }">${escapeHtml(s)}</button>`
    )
    .join('');

  sf.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.source = btn.dataset.source;
      state.visibleCount = PAGE_SIZE;
      render();
    });
  });

  const allTags = [...new Set(list.flatMap((i) => (Array.isArray(i.tags) ? i.tags : [])).filter(Boolean))];
  const tf = document.getElementById('tagFilters');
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

function renderLeadFeature(item, idx) {
  const readMins = estimateReadMinutes(item);
  const hasImg = Boolean(item.image);
  const tagsHtml = (Array.isArray(item.tags) ? item.tags.slice(0, 3) : [])
    .map((t) => `<span class="row-tag">#${escapeHtml(t)}</span>`)
    .join('');

  return `
    <article data-idx="${idx}" class="lead-feature feed-row-trigger ${hasImg ? '' : 'no-media'}">
      ${
        hasImg
          ? `<div class="lead-media">
               <img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.title)}" loading="eager"
                    onerror="this.closest('.lead-feature').classList.add('no-media'); this.parentElement.remove();" />
             </div>`
          : ''
      }
      <div class="lead-body">
        <div class="space-stack">
          <div class="lead-kicker">
            <span>头版推荐</span>
            <span>·</span>
            <span>${escapeHtml(item.source || '')}</span>
            ${item.rating != null && item.rating !== '' ? `<span>· ${escapeHtml(item.rating)} / 10</span>` : ''}
          </div>
          <h2 class="lead-title">${escapeHtml(item.title)}</h2>
          ${item.summary ? `<p class="lead-summary">${escapeHtml(item.summary)}</p>` : ''}
        </div>
        <div class="row-meta">
          <span>${formatRelative(item.published_at)}</span>
          ${readMins ? `<span>·</span><span>约 ${readMins} 分钟阅读</span>` : ''}
          ${tagsHtml}
        </div>
      </div>
    </article>
  `;
}

function renderRow(item, globalIdx) {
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
      ${readMins ? `<span>·</span><span class="row-fulltext-dot">全文 ${readMins}m</span>` : ''}
      ${saved ? '<span class="row-bookmark-star" title="已收藏">★</span>' : ''}
      ${tagsHtml}
    </div>
  `;

  if (state.tab === 'releases') {
    const fallbackHtml = `<div class="vinyl-monogram"><span class="vinyl-initials">${escapeHtml(
      getInitials(item.artist || item.title)
    )}</span><span class="vinyl-type">${escapeHtml((item.release_type || 'NEW').slice(0, 6))}</span></div>`;

    const cover = item.image
      ? `<img src="${escapeHtml(item.image)}" loading="lazy" alt="${escapeHtml(item.title)}" onerror="this.parentElement.innerHTML='${fallbackHtml.replace(/"/g, '&quot;')}'" />`
      : fallbackHtml;

    return `
      <article data-idx="${globalIdx}" class="feed-row feed-row--release feed-row-trigger">
        <div class="release-cover">${cover}</div>
        <div class="row-body">
          <h3 class="row-title">${escapeHtml(item.title)}</h3>
          ${item.summary ? `<p class="row-summary">${escapeHtml(item.summary)}</p>` : ''}
          ${metaLine}
        </div>
        <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="release-open-link" onclick="event.stopPropagation()">
          试听 ↗
        </a>
      </article>
    `;
  }

  if (state.tab === 'reviews') {
    const hasRating = item.rating !== null && item.rating !== undefined && item.rating !== '';
    const isHigh = hasRating && Number(item.rating) >= 8.0;
    const ratingBlock = hasRating
      ? `<div class="rating-seal ${isHigh ? 'is-high' : ''}">
           <span class="rating-value">${escapeHtml(item.rating)}</span>
           <span class="rating-scale">/ 10</span>
         </div>`
      : `<div class="rating-seal rating-seal--unrated">
           <span class="rating-scale" style="margin-top:0;opacity:0.9">REVIEW</span>
         </div>`;

    return `
      <article data-idx="${globalIdx}" class="feed-row feed-row-trigger">
        <div class="row-body">
          <h3 class="row-title">${escapeHtml(item.title)}</h3>
          ${item.title_en ? `<p class="row-subtitle-en">${escapeHtml(item.title_en)}</p>` : ''}
          ${item.summary ? `<p class="row-summary">${escapeHtml(item.summary)}</p>` : ''}
          ${metaLine}
        </div>
        ${ratingBlock}
      </article>
    `;
  }

  const thumb = item.image
    ? `<div class="news-thumb">
         <img src="${escapeHtml(item.image)}" loading="lazy" alt="${escapeHtml(item.title)}" onerror="this.parentElement.style.display='none'" />
       </div>`
    : '';

  return `
    <article data-idx="${globalIdx}" class="feed-row feed-row-trigger">
      <div class="row-body">
        <h3 class="row-title">${escapeHtml(item.title)}</h3>
        ${item.title_en ? `<p class="row-subtitle-en">${escapeHtml(item.title_en)}</p>` : ''}
        ${item.summary ? `<p class="row-summary">${escapeHtml(item.summary)}</p>` : ''}
        ${metaLine}
      </div>
      ${thumb}
    </article>
  `;
}

function renderFeed() {
  const items = getFilteredItems();
  state.currentList = items;
  const visibleItems = items.slice(0, state.visibleCount);
  const container = document.getElementById('feedContainer');

  document.getElementById('bookmarkCount').textContent = state.bookmarks.length;
  const bmBtn = document.getElementById('bookmarkFilterBtn');
  bmBtn.classList.toggle('is-active', state.onlyBookmarked);
  bmBtn.setAttribute('aria-pressed', state.onlyBookmarked ? 'true' : 'false');

  const isFiltered =
    state.source !== '全部' ||
    state.tag !== '全部' ||
    state.onlyBookmarked ||
    state.search.trim() !== '';

  document.getElementById('resetFiltersBtn').classList.toggle('is-hidden', !isFiltered);
  document.getElementById('searchClear').classList.toggle('is-hidden', !state.search);

  document.getElementById('statusText').textContent = `显示 ${items.length} 条${
    state.onlyBookmarked ? '收藏' : ''
  } · 资讯 ${state.data.news.length} / 新音乐 ${state.data.releases.length} / 评论 ${state.data.reviews.length}`;

  const latestIso = items[0]?.published_at;
  document.getElementById('lastUpdated').textContent = latestIso ? `最新同步: ${formatRelative(latestIso)}` : '';

  if (!visibleItems.length) {
    container.innerHTML = `<div class="empty-state">没有匹配的说唱内容，试试切换来源或清空筛选条件。</div>`;
    document.getElementById('loadMoreWrap').classList.add('is-hidden');
    return;
  }

  let html = '';
  let listStartIdx = 0;

  // 默认未筛选的资讯/乐评页首条以头版编辑卡片展示
  if (!isFiltered && state.tab !== 'releases' && visibleItems.length >= 2) {
    html += renderLeadFeature(visibleItems[0], 0);
    listStartIdx = 1;
  }

  const groups = new Map();
  for (let idx = listStartIdx; idx < visibleItems.length; idx += 1) {
    const item = visibleItems[idx];
    const key = getDayKey(item.published_at);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ item, idx });
  }

  for (const [dayKey, entries] of groups.entries()) {
    html += `
      <section class="day-group">
        <div class="day-header">
          <span>${formatDayLabel(dayKey)}</span>
          <span>${entries.length} 条</span>
        </div>
        <div class="day-list">
          ${entries.map((e) => renderRow(e.item, e.idx)).join('')}
        </div>
      </section>
    `;
  }

  container.innerHTML = html;
  container.querySelectorAll('.feed-row-trigger').forEach((el) => {
    el.addEventListener('click', () => openDrawerByIndex(Number(el.dataset.idx)));
  });

  const loadMoreWrap = document.getElementById('loadMoreWrap');
  const remaining = items.length - visibleItems.length;
  if (remaining > 0) {
    loadMoreWrap.classList.remove('is-hidden');
    document.getElementById('loadMoreBtn').textContent = `加载更多（剩余 ${remaining} 条）`;
  } else {
    loadMoreWrap.classList.add('is-hidden');
  }
}

function renderContentBlocks(item) {
  const blocks = Array.isArray(item.content_blocks) ? item.content_blocks : [];
  if (!blocks.length) return '';

  const mode = hasTranslation(item) ? state.langMode : 'en';
  const heroUrl = item.image || '';
  let skippedHeroDup = false;

  const htmlParts = blocks.map((b) => {
    if (!b || !b.type) return '';
    if (b.type === 'image') {
      if (!b.url) return '';
      if (!skippedHeroDup && heroUrl && b.url === heroUrl) {
        skippedHeroDup = true;
        return '';
      }
      return `
        <figure class="article-figure">
          <img src="${escapeHtml(b.url)}" loading="lazy" alt="${escapeHtml(b.alt || '')}" onerror="this.parentElement.style.display='none'" />
          ${b.alt ? `<figcaption>${escapeHtml(b.alt)}</figcaption>` : ''}
        </figure>
      `;
    }

    const zhText = b.content || '';
    const enText = b.content_en || '';
    const isHeading = b.type === 'heading';
    const tag = isHeading ? 'h4' : 'p';
    const cls = isHeading ? 'article-heading' : 'article-paragraph';

    if (mode === 'en' && enText) {
      return `<${tag} class="${cls}">${escapeHtml(enText)}</${tag}>`;
    }
    if (mode === 'bi' && enText && enText !== zhText) {
      return `
        <div>
          <${tag} class="${cls}">${escapeHtml(zhText)}</${tag}>
          <p class="article-paragraph-en">${escapeHtml(enText)}</p>
        </div>
      `;
    }
    return `<${tag} class="${cls}">${escapeHtml(zhText)}</${tag}>`;
  });

  const content = htmlParts.filter(Boolean).join('');
  return content ? `<div class="article-content">${content}</div>` : '';
}

function renderDrawerContent() {
  const item = state.currentList[state.currentIndex];
  if (!item) return;

  const translated = hasTranslation(item);
  const mode = translated ? state.langMode : 'en';
  const readMins = estimateReadMinutes(item);

  document.getElementById('drawerMeta').textContent = `${item.source || ''} · ${getDayKey(item.published_at)}`;
  document.getElementById('drawerLink').href = item.url;

  const langSwitch = document.getElementById('langSwitch');
  langSwitch.classList.toggle('is-hidden', !translated);
  langSwitch.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.lang === state.langMode);
  });

  const primaryTitle = mode === 'en' && item.title_en ? item.title_en : item.title;
  const secondaryTitle =
    mode === 'bi' && item.title_en
      ? item.title_en
      : mode === 'zh' && item.title_en
      ? item.title_en
      : '';

  const primarySummary = mode === 'en' && item.summary_en ? item.summary_en : item.summary;
  const secondarySummary = mode === 'bi' && item.summary_en ? item.summary_en : '';

  const badges = [];
  if (item.rating !== null && item.rating !== undefined && item.rating !== '') {
    badges.push(`<span class="drawer-rating-pill">评分 ${escapeHtml(item.rating)} / 10</span>`);
  }
  if (item.artist) {
    badges.push(`<span class="drawer-info-pill">${escapeHtml(item.artist)}</span>`);
  }
  if (item.release_type) {
    badges.push(`<span class="drawer-info-pill">${escapeHtml(item.release_type)}</span>`);
  }
  if (readMins) {
    badges.push(`<span class="drawer-info-pill">约 ${readMins} 分钟阅读</span>`);
  }
  if (!translated) {
    badges.push(`<span class="drawer-info-pill">英文原文</span>`);
  }
  if (Array.isArray(item.tags)) {
    item.tags.forEach((t) => badges.push(`<span class="drawer-info-pill">#${escapeHtml(t)}</span>`));
  }

  const blocksHtml = renderContentBlocks(item);
  const summarySection = primarySummary
    ? `<div class="drawer-summary-box">
         <div class="drawer-box-label">内容摘要</div>
         <div>${escapeHtml(primarySummary)}</div>
         ${secondarySummary ? `<div class="drawer-summary-en">${escapeHtml(secondarySummary)}</div>` : ''}
       </div>`
    : !blocksHtml
    ? `<div class="drawer-summary-box">暂无全文摘要，可点击下方按钮前往原站阅读或试听。</div>`
    : '';

  const heroSection = item.image
    ? `<figure class="article-figure" style="margin:0">
         <img src="${escapeHtml(item.image)}" alt="${escapeHtml(primaryTitle)}" onerror="this.parentElement.style.display='none'" class="drawer-hero-img" />
         ${item.image_type === 'artist_photo' ? `<figcaption>配图说明：原条目无官方封面/新闻图，已自动匹配音乐人真实照片</figcaption>` : ''}
       </figure>`
    : '';

  const drawerBody = document.getElementById('drawerBody');
  drawerBody.innerHTML = `
    <div class="drawer-article ${state.largeFont ? 'font-lg' : ''}">
      ${heroSection}
      <div>
        <h2 class="drawer-title">${escapeHtml(primaryTitle)}</h2>
        ${secondaryTitle ? `<p class="drawer-title-en">${escapeHtml(secondaryTitle)}</p>` : ''}
      </div>
      ${badges.length ? `<div class="drawer-badges">${badges.join('')}</div>` : ''}
      ${summarySection}
      ${blocksHtml}
      <div class="drawer-source-url">
        <div class="drawer-box-label">信息来源 · ${escapeHtml(item.source || '原站')}</div>
        <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="drawer-source-link">${escapeHtml(item.url)}</a>
      </div>
    </div>
  `;
  drawerBody.scrollTop = 0;
  document.getElementById('drawerProgressBar').style.width = '0%';

  updateBookmarkBtn();
  document.getElementById('prevArticleBtn').disabled = state.currentIndex <= 0;
  document.getElementById('nextArticleBtn').disabled = state.currentIndex >= state.currentList.length - 1;
}

function openDrawerByIndex(idx) {
  if (idx < 0 || idx >= state.currentList.length) return;
  state.currentIndex = idx;
  renderDrawerContent();
  document.getElementById('drawerOverlay').classList.add('is-open');
  document.getElementById('detailDrawer').classList.add('is-open');
  document.body.style.overflow = 'hidden';
}

function closeDrawer() {
  document.getElementById('drawerOverlay').classList.remove('is-open');
  document.getElementById('detailDrawer').classList.remove('is-open');
  document.body.style.overflow = '';
}

function updateBookmarkBtn() {
  const item = state.currentList[state.currentIndex];
  if (!item) return;
  const saved = state.bookmarks.includes(item.url);
  const btn = document.getElementById('drawerBookmark');
  btn.textContent = saved ? '★ 已收藏' : '☆ 收藏';
  btn.classList.toggle('is-active', saved);
}

function resetFilters() {
  state.source = '全部';
  state.tag = '全部';
  state.onlyBookmarked = false;
  state.search = '';
  state.visibleCount = PAGE_SIZE;
  document.getElementById('searchInput').value = '';
  render();
}

function render() {
  renderEditionHeader();
  renderTabs();
  renderSourceAndTags();
  renderFeed();
}

// Event Bindings
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.tab = btn.dataset.tab;
    state.source = '全部';
    state.tag = '全部';
    state.visibleCount = PAGE_SIZE;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});

document.getElementById('brandReset').addEventListener('click', (e) => {
  e.preventDefault();
  resetFilters();
});

document.getElementById('resetFiltersBtn').addEventListener('click', resetFilters);

document.getElementById('searchInput').addEventListener('input', (e) => {
  state.search = e.target.value;
  state.visibleCount = PAGE_SIZE;
  renderFeed();
});

document.getElementById('searchClear').addEventListener('click', () => {
  state.search = '';
  document.getElementById('searchInput').value = '';
  state.visibleCount = PAGE_SIZE;
  renderFeed();
  document.getElementById('searchInput').focus();
});

document.getElementById('sortSelect').addEventListener('change', (e) => {
  state.sort = e.target.value;
  state.visibleCount = PAGE_SIZE;
  renderFeed();
});

document.getElementById('loadMoreBtn').addEventListener('click', () => {
  state.visibleCount += PAGE_SIZE;
  renderFeed();
});

document.getElementById('bookmarkFilterBtn').addEventListener('click', () => {
  state.onlyBookmarked = !state.onlyBookmarked;
  state.visibleCount = PAGE_SIZE;
  renderFeed();
});

document.getElementById('reloadBtn').addEventListener('click', loadAllData);
document.getElementById('closeDrawer').addEventListener('click', closeDrawer);
document.getElementById('drawerOverlay').addEventListener('click', closeDrawer);

document.getElementById('drawerBody').addEventListener('scroll', (e) => {
  const el = e.currentTarget;
  const max = el.scrollHeight - el.clientHeight;
  const pct = max > 0 ? Math.min(100, Math.round((el.scrollTop / max) * 100)) : 0;
  document.getElementById('drawerProgressBar').style.width = `${pct}%`;
});

document.querySelectorAll('#langSwitch .lang-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.langMode = btn.dataset.lang;
    localStorage.setItem('raphunt_lang', state.langMode);
    renderDrawerContent();
  });
});

document.getElementById('fontSizeToggle').addEventListener('click', () => {
  state.largeFont = !state.largeFont;
  localStorage.setItem('raphunt_font_lg', state.largeFont ? '1' : '0');
  document.getElementById('fontSizeToggle').classList.toggle('is-active', state.largeFont);
  renderDrawerContent();
});

document.getElementById('prevArticleBtn').addEventListener('click', () => {
  if (state.currentIndex > 0) openDrawerByIndex(state.currentIndex - 1);
});

document.getElementById('nextArticleBtn').addEventListener('click', () => {
  if (state.currentIndex < state.currentList.length - 1) openDrawerByIndex(state.currentIndex + 1);
});

document.getElementById('drawerBookmark').addEventListener('click', () => {
  const item = state.currentList[state.currentIndex];
  if (!item) return;
  const u = item.url;
  state.bookmarks = state.bookmarks.includes(u)
    ? state.bookmarks.filter((x) => x !== u)
    : [...state.bookmarks, u];
  localStorage.setItem('raphunt_bookmarks', JSON.stringify(state.bookmarks));
  updateBookmarkBtn();
  renderFeed();
});

document.getElementById('copyLinkBtn').addEventListener('click', async () => {
  const item = state.currentList[state.currentIndex];
  if (!item) return;
  const btn = document.getElementById('copyLinkBtn');
  try {
    await navigator.clipboard.writeText(item.url);
    btn.textContent = '已复制';
  } catch {
    btn.textContent = '复制失败';
  }
  setTimeout(() => {
    btn.textContent = '复制链接';
  }, 1500);
});

document.getElementById('themeToggle').addEventListener('click', () => {
  const isDark = document.documentElement.classList.toggle('dark');
  localStorage.setItem('raphunt_theme', isDark ? 'dark' : 'light');
  document.getElementById('themeToggle').textContent = isDark ? '☀' : '◐';
});

document.addEventListener('keydown', (e) => {
  const drawerOpen = document.getElementById('detailDrawer').classList.contains('is-open');
  if (e.key === 'Escape' && drawerOpen) {
    closeDrawer();
    return;
  }
  if (drawerOpen && e.key === 'ArrowLeft' && state.currentIndex > 0) {
    openDrawerByIndex(state.currentIndex - 1);
    return;
  }
  if (drawerOpen && e.key === 'ArrowRight' && state.currentIndex < state.currentList.length - 1) {
    openDrawerByIndex(state.currentIndex + 1);
    return;
  }
  if (e.key === '/' && !drawerOpen && document.activeElement.tagName !== 'INPUT') {
    e.preventDefault();
    document.getElementById('searchInput').focus();
  }
});

// Init saved theme & font preference
if (localStorage.getItem('raphunt_theme') === 'dark') {
  document.documentElement.classList.add('dark');
  document.getElementById('themeToggle').textContent = '☀';
}
if (state.largeFont) {
  document.getElementById('fontSizeToggle').classList.add('is-active');
}

loadAllData();

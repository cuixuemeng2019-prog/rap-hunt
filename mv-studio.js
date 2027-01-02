/* ==========================================
   DopeMusicCN Admin · Featured MV Studio (ES Module)
   Bilibili Auto-Fetch + Gemini Bilingual Subtitle & Annotation Packager
   ========================================== */

const MV_TAG = '__mv__';
const DELETED_TAG = '__deleted__';
const MV_META_RE = /^<!--cms-mv:(\{[^\n]+\})-->\s*/;
const MV_LYRICS_RE = /\s*<!--cms-mv-lyrics:(\[[\s\S]*?\])-->\s*$/;
const GEMINI_KEY_STORAGE = 'dopemusiccn_admin_gemini_key_v1';

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function extractBvid(raw) {
  const m = String(raw || '').trim().match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : '';
}

export function createMvStudioState() {
  let savedKey = '';
  try {
    savedKey = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  } catch {
    savedKey = '';
  }
  return {
    editingDocId: null,
    editingMode: 'custom', // 'custom' | 'override'
    bvidInput: '',
    bvid: '',
    cid: 0,
    duration: 240,
    durationLabel: '04:00',
    image: '',
    artist: '',
    song: '',
    mode: 'bilingual', // 'bilingual' | 'subbed'
    era: 'new',        // 'new' | 'classic'
    region: 'US',      // 'US' | 'CN'
    year: String(new Date().getFullYear()),
    director: '',
    label: '',
    linkedAlbum: '',
    pinned: false,
    rawLyrics: '',
    headline: '',
    editorial: '',
    lyrics: [],
    geminiKey: savedKey,
    showKeyInput: false,
    fetchingBili: false,
    generatingAi: false,
    saving: false,
    statusText: '',
  };
}

export function parseCmsMvBody(bodyText) {
  let text = String(bodyText || '');
  let meta = {};
  let lyrics = [];
  const mm = text.match(MV_META_RE);
  if (mm) {
    try {
      meta = JSON.parse(mm[1]) || {};
    } catch {
      meta = {};
    }
    text = text.slice(mm[0].length);
  }
  const lm = text.match(MV_LYRICS_RE);
  if (lm) {
    try {
      const parsed = JSON.parse(lm[1]);
      if (Array.isArray(parsed)) lyrics = parsed;
    } catch {
      lyrics = [];
    }
    text = text.slice(0, text.length - lm[0].length);
  }
  return { meta, editorial: text.trim(), lyrics };
}

export function buildCmsMvBody({ meta, editorial, lyrics }) {
  const safeMeta = {
    bvid: String(meta.bvid || '').trim(),
    cid: Number(meta.cid) || 0,
    artist: String(meta.artist || '').trim(),
    song: String(meta.song || '').trim(),
    mode: meta.mode === 'subbed' ? 'subbed' : 'bilingual',
    era: meta.era === 'classic' ? 'classic' : 'new',
    region: meta.region === 'CN' ? 'CN' : 'US',
    year: String(meta.year || '').trim(),
    duration: Number(meta.duration) || 240,
    duration_label: String(meta.duration_label || fmtTime(meta.duration || 240)),
    director: String(meta.director || '').trim(),
    label: String(meta.label || '').trim(),
    linked_album: String(meta.linked_album || '').trim(),
  };
  const safeLyrics = Array.isArray(lyrics)
    ? lyrics
        .filter((l) => l && (l.en || l.zh))
        .slice(0, 120)
        .map((l, idx) => {
          const obj = {
            t: Number.isFinite(Number(l.t)) ? Math.round(Number(l.t) * 10) / 10 : idx * 8,
            en: String(l.en || '').trim().slice(0, 260),
            zh: String(l.zh || '').trim().slice(0, 260),
          };
          if (l.note && String(l.note).trim()) {
            obj.note_title = String(l.note_title || l.noteTitle || '典故拆解').trim().slice(0, 48);
            obj.note = String(l.note).trim().slice(0, 240);
          }
          return obj;
        })
    : [];

  const metaLine = `<!--cms-mv:${JSON.stringify(safeMeta)}-->`;
  const cleanEditorial = String(editorial || '').trim().slice(0, 3000);
  const lyricsBlock = safeLyrics.length ? `\n<!--cms-mv-lyrics:${JSON.stringify(safeLyrics)}-->` : '';
  const full = `${metaLine}\n${cleanEditorial}${lyricsBlock}`;
  // Ensure under Firestore 30000-char limit
  if (full.length <= 29500) return full;
  const trimmedLyrics = safeLyrics.slice(0, 45);
  return `${metaLine}\n${cleanEditorial}\n<!--cms-mv-lyrics:${JSON.stringify(trimmedLyrics)}-->`.slice(0, 29500);
}

function mergeAdminMvs(scrapedMvs, cmsItems) {
  const deletedBvids = new Set();
  const overrideMap = new Map();
  const customList = [];

  for (const docItem of Array.isArray(cmsItems) ? cmsItems : []) {
    if (!docItem) continue;
    const tags = Array.isArray(docItem.tags) ? docItem.tags : [];
    if (!tags.includes(MV_TAG)) continue;
    const parsed = parseCmsMvBody(docItem.bodyText || '');
    const bvid = extractBvid(parsed.meta.bvid || docItem.sourceUrl || '');
    if (docItem.hidden || tags.includes(DELETED_TAG)) {
      if (bvid) deletedBvids.add(bvid);
      continue;
    }
    const row = {
      id: docItem.id,
      docId: docItem.id,
      isCustom: docItem.mode !== 'override',
      bvid,
      cid: Number(parsed.meta.cid) || 0,
      artist: parsed.meta.artist || docItem.source || '',
      song: parsed.meta.song || '',
      title: docItem.title || '',
      mode: parsed.meta.mode === 'subbed' ? 'subbed' : 'bilingual',
      era: parsed.meta.era === 'classic' ? 'classic' : 'new',
      region: parsed.meta.region === 'CN' ? 'CN' : 'US',
      year: parsed.meta.year || '',
      duration: Number(parsed.meta.duration) || 240,
      duration_label: parsed.meta.duration_label || fmtTime(parsed.meta.duration || 240),
      director: parsed.meta.director || '',
      label: parsed.meta.label || '',
      linked_album: parsed.meta.linked_album || '',
      image: docItem.image || '',
      editorial: parsed.editorial || docItem.summary || '',
      lyrics: parsed.lyrics || [],
      pinned: Boolean(docItem.pinned),
      cmsDoc: docItem,
    };
    if (docItem.mode === 'override' && bvid) overrideMap.set(bvid, row);
    else if (bvid) customList.push(row);
  }

  const out = [];
  const seen = new Set();
  for (const c of customList) {
    if (!seen.has(c.bvid)) {
      seen.add(c.bvid);
      out.push(c);
    }
  }
  for (const raw of Array.isArray(scrapedMvs) ? scrapedMvs : []) {
    const bvid = extractBvid(raw?.bvid || '');
    if (!bvid || deletedBvids.has(bvid) || seen.has(bvid)) continue;
    seen.add(bvid);
    const ov = overrideMap.get(bvid);
    if (ov) {
      out.push({
        ...raw,
        ...ov,
        lyrics: ov.lyrics.length ? ov.lyrics : raw.lyrics || [],
        image: ov.image || raw.image || '',
        editorial: ov.editorial || raw.editorial || '',
      });
    } else {
      out.push({
        ...raw,
        docId: null,
        isCustom: false,
        pinned: Boolean(raw._pinned),
      });
    }
  }
  return out;
}

function parseSimpleLyricsFallback(raw) {
  const rows = String(raw || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  let sec = 0;
  for (const row of rows) {
    const m = row.match(/^\[(\d{1,2}):(\d{2}(?:\.\d+)?)\]\s*(.*)$/);
    if (m) {
      const t = Number(m[1]) * 60 + Number(m[2]);
      const rest = m[3].trim();
      const [en, zh] = rest.split(/\s*\|\|\s*/);
      out.push({ t: Math.round(t * 10) / 10, en: en || '', zh: zh || '' });
      sec = t + 6;
    } else {
      const [en, zh] = row.split(/\s*\|\|\s*/);
      out.push({ t: sec, en: en || '', zh: zh || '' });
      sec += 8;
    }
  }
  return out.slice(0, 120);
}

export function renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner }) {
  const st = studioState;
  const allMvs = mergeAdminMvs(scrapedMvs, cmsItems);

  const lyricsPreviewHtml = st.lyrics.length
    ? st.lyrics
        .map(
          (l, idx) => `
          <div class="mv-admin-lyric-item">
            <div class="mv-admin-lyric-top">
              <span class="meta-mono">${escapeHtml(fmtTime(l.t))}</span>
              ${l.note ? `<span class="mv-admin-note-chip">💡 ${escapeHtml(l.note_title || '典故')}</span>` : ''}
              <button type="button" class="admin-btn admin-btn--sm" data-mv-rm-line="${idx}">删除</button>
            </div>
            <div class="mv-admin-lyric-en">${escapeHtml(l.en)}</div>
            <input type="text" class="editor-input mv-admin-zh-input" data-mv-zh-idx="${idx}" value="${escapeHtml(l.zh)}" placeholder="中文歌词翻译" />
            ${l.note ? `<div class="mv-admin-lyric-note">注：${escapeHtml(l.note)}</div>` : ''}
          </div>
        `
        )
        .join('')
    : `<div class="empty-box" style="padding:18px">粘贴英文 LRC / SRT 歌词后，点击「✨ 一键调用 Gemini 翻译 & 生成典故包装」自动生成双语时间轴（也可用 <code>[00:12] 英文 || 中文</code> 手动解析）。</div>`;

  const mvRowsHtml = allMvs.length
    ? allMvs
        .map(
          (mv) => `
          <div class="mv-admin-list-row">
            <div class="mv-admin-list-thumb">
              ${
                mv.image
                  ? `<img src="/api/img?url=${encodeURIComponent(mv.image)}&w=240" alt="" loading="lazy" referrerpolicy="no-referrer" />`
                  : `<span class="meta-mono">${escapeHtml(mv.bvid)}</span>`
              }
            </div>
            <div class="mv-admin-list-info">
              <div class="mv-admin-list-head">
                <span class="badge ${mv.mode === 'subbed' ? 'badge--warn' : 'badge--ok'}">${mv.mode === 'subbed' ? '中字版' : '双语同步'}</span>
                <span class="badge">${mv.era === 'classic' ? '经典殿堂' : '最新热播'}</span>
                ${mv.pinned ? '<span class="badge badge--pin">置顶</span>' : ''}
                <span class="meta-mono">${escapeHtml(mv.bvid)}</span>
              </div>
              <div class="mv-admin-list-title">${escapeHtml(mv.title || `${mv.artist}《${mv.song}》`)}</div>
              <div class="mv-admin-list-sub">${escapeHtml(mv.artist)} · 导演：${escapeHtml(mv.director || '—')} · ${escapeHtml(mv.duration_label || '')} · ${(mv.lyrics || []).length} 句歌词</div>
            </div>
            <div class="mv-admin-list-actions">
              <a href="./mv.html?id=${encodeURIComponent(mv.id || mv.bvid)}" target="_blank" rel="noopener noreferrer" class="admin-btn admin-btn--sm">预览 ↗</a>
              <button type="button" class="admin-btn admin-btn--sm" data-mv-edit="${escapeHtml(mv.bvid)}">编辑</button>
              <button type="button" class="admin-btn admin-btn--sm" data-mv-xhs="${escapeHtml(mv.bvid)}">小红书</button>
              <button type="button" class="admin-btn admin-btn--sm admin-btn--danger" data-mv-del="${escapeHtml(mv.bvid)}">删除</button>
            </div>
          </div>
        `
        )
        .join('')
    : `<div class="empty-box">暂无精选 MV</div>`;

  root.innerHTML = `
    <div class="admin-section-head">
      <div>
        <h2 class="admin-section-title">精选 MV 发布与 AI 双语包装台</h2>
        <p class="admin-section-sub">贴入 B站 BV 号自动抓封面与时长，支持 Gemini 一键生成说唱双语歌词与典故，发布后同步更新「精选 MV 专页」与「首页精选 MV 区块」。</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a href="./mv.html" target="_blank" rel="noopener noreferrer" class="admin-btn">打开精选 MV 专页 ↗</a>
        ${st.editingDocId || st.bvid ? `<button type="button" id="mvResetFormBtn" class="admin-btn">＋ 新建 MV</button>` : ''}
      </div>
    </div>

    <div class="mv-admin-grid">
      <!-- Left: Bilibili Source + Lyrics Input -->
      <section class="admin-card mv-admin-panel">
        <div class="mv-admin-panel-title">1. B站视频与基础信息</div>

        <div class="mv-admin-field">
          <label>B站视频链接或 BV 号（必填）</label>
          <div class="mv-admin-inline">
            <input id="mvBvidInput" type="text" class="editor-input" value="${escapeHtml(st.bvidInput || st.bvid)}" placeholder="如 https://www.bilibili.com/video/BV1eJ4m1M7ga 或 BV1eJ4m1M7ga" />
            <button type="button" id="mvFetchBiliBtn" class="admin-primary-btn" ${st.fetchingBili ? 'disabled' : ''}>${st.fetchingBili ? '拉取中…' : '自动抓取 B站信息'}</button>
          </div>
          ${st.bvid ? `<div class="field-hint">已识别：<code>${escapeHtml(st.bvid)}</code>${st.cid ? ` · cid: ${st.cid}` : ''} · 时长 ${escapeHtml(st.durationLabel)}</div>` : ''}
        </div>

        ${
          st.image
            ? `<div class="mv-admin-cover-preview">
                 <img src="/api/img?url=${encodeURIComponent(st.image)}&w=480" alt="封面预览" referrerpolicy="no-referrer" />
                 <div class="mv-admin-cover-meta">
                   <div class="meta-mono">${escapeHtml(st.bvid)}</div>
                   <input id="mvImageInput" type="url" class="editor-input" value="${escapeHtml(st.image)}" placeholder="封面图 HTTPS 链接" />
                 </div>
               </div>`
            : `<div class="mv-admin-field">
                 <label>封面图 URL（拉取 B站信息会自动回填）</label>
                 <input id="mvImageInput" type="url" class="editor-input" value="${escapeHtml(st.image)}" placeholder="https://i0.hdslb.com/..." />
               </div>`
        }

        <div class="mv-admin-two-col">
          <div class="mv-admin-field">
            <label>艺人名（必填）</label>
            <input id="mvArtistInput" type="text" class="editor-input" value="${escapeHtml(st.artist)}" placeholder="如 Kendrick Lamar" />
          </div>
          <div class="mv-admin-field">
            <label>曲名 / MV 名称（必填）</label>
            <input id="mvSongInput" type="text" class="editor-input" value="${escapeHtml(st.song)}" placeholder="如 Not Like Us" />
          </div>
        </div>

        <div class="mv-admin-four-col">
          <div class="mv-admin-field">
            <label>呈现模式</label>
            <select id="mvModeSelect" class="editor-input">
              <option value="bilingual" ${st.mode === 'bilingual' ? 'selected' : ''}>双语同步（站内时间轴）</option>
              <option value="subbed" ${st.mode === 'subbed' ? 'selected' : ''}>中字版（成片直放）</option>
            </select>
          </div>
          <div class="mv-admin-field">
            <label>分类</label>
            <select id="mvEraSelect" class="editor-input">
              <option value="new" ${st.era === 'new' ? 'selected' : ''}>最新热播</option>
              <option value="classic" ${st.era === 'classic' ? 'selected' : ''}>经典殿堂</option>
            </select>
          </div>
          <div class="mv-admin-field">
            <label>地区</label>
            <select id="mvRegionSelect" class="editor-input">
              <option value="US" ${st.region !== 'CN' ? 'selected' : ''}>欧美说唱</option>
              <option value="CN" ${st.region === 'CN' ? 'selected' : ''}>中文说唱</option>
            </select>
          </div>
          <div class="mv-admin-field">
            <label>发行年份</label>
            <input id="mvYearInput" type="text" class="editor-input" value="${escapeHtml(st.year)}" placeholder="2026" />
          </div>
        </div>

        <div class="mv-admin-three-col">
          <div class="mv-admin-field">
            <label>导演</label>
            <input id="mvDirectorInput" type="text" class="editor-input" value="${escapeHtml(st.director)}" placeholder="如 Dave Free" />
          </div>
          <div class="mv-admin-field">
            <label>厂牌</label>
            <input id="mvLabelInput" type="text" class="editor-input" value="${escapeHtml(st.label)}" placeholder="如 pgLang" />
          </div>
          <div class="mv-admin-field">
            <label>关联专辑名（选填）</label>
            <input id="mvLinkedAlbumInput" type="text" class="editor-input" value="${escapeHtml(st.linkedAlbum)}" placeholder="如 GNX" />
          </div>
        </div>

        <div class="mv-admin-field">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <label>2. 粘贴英文歌词 / LRC / SRT 字幕</label>
            <button type="button" id="mvToggleKeyBtn" class="admin-btn admin-btn--sm">${st.geminiKey ? '🔑 已配置 Gemini Key' : '🔑 配置 Gemini Key'}</button>
          </div>
          ${
            st.showKeyInput
              ? `<div class="mv-admin-key-box">
                   <input id="mvGeminiKeyInput" type="password" class="editor-input" value="${escapeHtml(st.geminiKey)}" placeholder="填入你的 Gemini API Key（仅保存在当前浏览器 localStorage）" />
                   <button type="button" id="mvSaveKeyBtn" class="admin-btn admin-btn--sm">保存 Key</button>
                 </div>`
              : ''
          }
          <textarea id="mvRawLyricsInput" rows="6" class="editor-input editor-textarea" placeholder="[00:08] 粘贴带时间戳的 LRC/SRT 或纯英文歌词...">${escapeHtml(st.rawLyrics)}</textarea>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
          <button type="button" id="mvAiPackageBtn" class="admin-primary-btn" ${st.generatingAi ? 'disabled' : ''}>
            ${st.generatingAi ? '✨ Gemini 翻译包装中…' : '✨ 一键调用 Gemini 翻译 & 生成典故包装'}
          </button>
          <button type="button" id="mvParseLocalBtn" class="admin-btn">手动解析时间轴（不调 AI）</button>
          ${st.statusText ? `<span class="field-hint">${escapeHtml(st.statusText)}</span>` : ''}
        </div>
      </section>

      <!-- Right: Generated Packaging & Publish -->
      <section class="admin-card mv-admin-panel">
        <div class="mv-admin-panel-title">3. 包装成果与发布（可自由微调）</div>

        <div class="mv-admin-field">
          <label>中文展示标题（必填）</label>
          <input id="mvHeadlineInput" type="text" maxlength="200" class="editor-input" value="${escapeHtml(st.headline)}" placeholder="艺人《曲名》：一句话核心亮点" />
        </div>

        <div class="mv-admin-field">
          <label>编辑部导语 &amp; 视觉拆解</label>
          <textarea id="mvEditorialInput" rows="4" class="editor-input editor-textarea" placeholder="介绍导演视觉风格、采样背景与看点…">${escapeHtml(st.editorial)}</textarea>
        </div>

        <div class="mv-admin-field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
            <input id="mvPinnedCheck" type="checkbox" ${st.pinned ? 'checked' : ''} />
            <span>置顶该 MV（将优先作为首页「精选 MV」头图推荐位展示）</span>
          </label>
        </div>

        <div class="mv-admin-field">
          <label>双语时间轴预览（共 ${st.lyrics.length} 句，支持逐句修改中文翻译）</label>
          <div class="mv-admin-lyrics-preview">${lyricsPreviewHtml}</div>
        </div>

        <div style="margin-top:auto;padding-top:12px;border-top:1px solid var(--admin-border);display:flex;gap:10px;flex-wrap:wrap">
          <button type="button" id="mvPublishBtn" class="admin-primary-btn" style="flex:1" ${st.saving ? 'disabled' : ''}>
            ${st.saving ? '正在发布…' : st.editingDocId ? '保存修改并同步上线' : '发布至「精选 MV」与首页推荐区块'}
          </button>
        </div>
      </section>
    </div>

    <!-- Published MV Library -->
    <section class="admin-card" style="margin-top:18px;padding:18px">
      <div class="mv-admin-panel-title" style="margin-bottom:12px">已上线精选 MV 列表（共 ${allMvs.length} 支）</div>
      <div class="mv-admin-list">${mvRowsHtml}</div>
    </section>
  `;

  // Sync form inputs to state
  const bindVal = (id, key) => {
    const el = root.querySelector(`#${id}`);
    if (!el) return;
    el.addEventListener('input', () => {
      st[key] = el.value;
    });
    el.addEventListener('change', () => {
      st[key] = el.value;
    });
  };
  bindVal('mvBvidInput', 'bvidInput');
  bindVal('mvImageInput', 'image');
  bindVal('mvArtistInput', 'artist');
  bindVal('mvSongInput', 'song');
  bindVal('mvModeSelect', 'mode');
  bindVal('mvEraSelect', 'era');
  bindVal('mvRegionSelect', 'region');
  bindVal('mvYearInput', 'year');
  bindVal('mvDirectorInput', 'director');
  bindVal('mvLabelInput', 'label');
  bindVal('mvLinkedAlbumInput', 'linkedAlbum');
  bindVal('mvRawLyricsInput', 'rawLyrics');
  bindVal('mvHeadlineInput', 'headline');
  bindVal('mvEditorialInput', 'editorial');

  root.querySelector('#mvPinnedCheck')?.addEventListener('change', (e) => {
    st.pinned = Boolean(e.target.checked);
  });

  root.querySelector('#mvToggleKeyBtn')?.addEventListener('click', () => {
    st.showKeyInput = !st.showKeyInput;
    renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
  });

  root.querySelector('#mvSaveKeyBtn')?.addEventListener('click', () => {
    const v = String(root.querySelector('#mvGeminiKeyInput')?.value || '').trim();
    st.geminiKey = v;
    st.showKeyInput = false;
    try {
      if (v) localStorage.setItem(GEMINI_KEY_STORAGE, v);
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
    } catch {
      // ignore
    }
    setBanner(v ? 'Gemini API Key 已保存在本地浏览器' : '已清除本地 Gemini API Key', 'ok');
    renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
  });

  root.querySelector('#mvResetFormBtn')?.addEventListener('click', () => {
    const fresh = createMvStudioState();
    Object.assign(st, fresh);
    renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
  });

  // 1) Fetch Bilibili metadata via /api/mv/bili-info
  root.querySelector('#mvFetchBiliBtn')?.addEventListener('click', async () => {
    const raw = String(root.querySelector('#mvBvidInput')?.value || st.bvidInput || '').trim();
    const bvid = extractBvid(raw);
    if (!bvid) {
      setBanner('请先输入有效的 B站链接或 BV 号（如 BV1eJ4m1M7ga）', 'error');
      return;
    }
    st.fetchingBili = true;
    st.statusText = `正在拉取 ${bvid} 信息…`;
    renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });

    try {
      const resp = await fetch(`/api/mv/bili-info?bvid=${encodeURIComponent(bvid)}`);
      const data = await resp.json();
      if (!data.ok) throw new Error(data.error || '拉取失败');
      st.bvid = data.bvid;
      st.bvidInput = data.bvid;
      st.cid = data.cid || 0;
      st.duration = data.duration || 240;
      st.durationLabel = data.duration_label || fmtTime(st.duration);
      st.image = data.pic || st.image;
      if (!st.headline && data.title) st.headline = data.title;
      // Try inferring artist - song from Bilibili title if blank
      if (!st.artist && !st.song && data.title) {
        const cleaned = data.title.replace(/【[^】]*】|\[[^\]]*\]/g, '').trim();
        const parts = cleaned.split(/\s*[-–—]\s*/);
        if (parts.length >= 2) {
          st.artist = parts[0].trim();
          st.song = parts.slice(1).join(' - ').trim();
        }
      }
      st.statusText = `✓ 已拉取 B站封面与时长（${st.durationLabel}）`;
      setBanner(`已拉取 B站视频信息：${data.title || bvid}`, 'ok');
    } catch (err) {
      st.statusText = '';
      setBanner(`拉取 B站信息失败：${err.message || err}`, 'error');
    } finally {
      st.fetchingBili = false;
      renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
    }
  });

  // 2) Manual local LRC parse
  root.querySelector('#mvParseLocalBtn')?.addEventListener('click', () => {
    const raw = String(root.querySelector('#mvRawLyricsInput')?.value || st.rawLyrics || '').trim();
    if (!raw) {
      setBanner('请先粘贴歌词或 LRC 时间轴文本', 'error');
      return;
    }
    st.lyrics = parseSimpleLyricsFallback(raw);
    st.statusText = `已解析 ${st.lyrics.length} 句时间轴`;
    setBanner(`已本地解析 ${st.lyrics.length} 句歌词时间轴`, 'ok');
    renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
  });

  // 3) Gemini AI Bilingual Translation & Annotation Packager
  root.querySelector('#mvAiPackageBtn')?.addEventListener('click', async () => {
    st.artist = String(root.querySelector('#mvArtistInput')?.value || st.artist).trim();
    st.song = String(root.querySelector('#mvSongInput')?.value || st.song).trim();
    st.rawLyrics = String(root.querySelector('#mvRawLyricsInput')?.value || st.rawLyrics).trim();
    if (!st.artist && !st.song && !st.rawLyrics) {
      setBanner('请至少填写艺人/曲名或粘贴英文歌词后再调用 AI 包装', 'error');
      return;
    }

    st.generatingAi = true;
    st.statusText = 'Gemini 正在生成中文标题、导语、双语字幕与典故…';
    renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (st.geminiKey) headers['X-Gemini-Key'] = st.geminiKey;
      const resp = await fetch('/api/mv/ai-package', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          artist: st.artist,
          song: st.song,
          director: st.director,
          year: st.year,
          rawLyrics: st.rawLyrics,
        }),
      });
      const data = await resp.json();
      if (data.needs_key) {
        st.showKeyInput = true;
        if (Array.isArray(data.parsed_lines) && data.parsed_lines.length && !st.lyrics.length) {
          st.lyrics = data.parsed_lines.map((l) => ({ t: l.t, en: l.en, zh: '' }));
        }
        setBanner(data.error || '请填入 Gemini API Key 后重试', 'error');
        return;
      }
      if (!data.ok) throw new Error(data.error || 'AI 生成失败');
      if (data.headline) st.headline = data.headline;
      if (data.editorial) st.editorial = data.editorial;
      if (Array.isArray(data.lyrics) && data.lyrics.length) st.lyrics = data.lyrics;
      st.statusText = `✓ Gemini (${data.model || 'flash'}) 已生成 ${st.lyrics.length} 句双语字幕与典故`;
      setBanner('Gemini 双语翻译与典故包装已生成，可微调后发布', 'ok');
    } catch (err) {
      st.statusText = '';
      setBanner(`AI 包装失败：${err.message || err}`, 'error');
    } finally {
      st.generatingAi = false;
      renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
    }
  });

  // Inline edit zh translation & delete line
  root.querySelectorAll('[data-mv-zh-idx]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const idx = Number(inp.dataset.mvZhIdx);
      if (st.lyrics[idx]) st.lyrics[idx].zh = inp.value;
    });
  });
  root.querySelectorAll('[data-mv-rm-line]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.mvRmLine);
      st.lyrics.splice(idx, 1);
      renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
    });
  });

  // 4) Publish MV to Firestore CMS
  root.querySelector('#mvPublishBtn')?.addEventListener('click', async () => {
    const bvid = extractBvid(st.bvid || st.bvidInput);
    if (!bvid) {
      setBanner('请先填写有效的 B站 BV 号并点击拉取信息', 'error');
      return;
    }
    const artist = String(st.artist || '').trim();
    const song = String(st.song || '').trim();
    const headline = String(st.headline || (artist && song ? `${artist}《${song}》` : '')).trim();
    if (!headline) {
      setBanner('请填写中文展示标题或艺人/曲名', 'error');
      return;
    }
    st.saving = true;
    renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });

    try {
      const bodyText = buildCmsMvBody({
        meta: {
          bvid,
          cid: st.cid,
          artist: artist || 'Hip-Hop Artist',
          song: song || headline,
          mode: st.mode,
          era: st.era,
          region: st.region,
          year: st.year,
          duration: st.duration,
          duration_label: st.durationLabel,
          director: st.director,
          label: st.label,
          linked_album: st.linkedAlbum,
        },
        editorial: st.editorial,
        lyrics: st.lyrics,
      });

      await saveMvToCms({
        docId: st.editingDocId,
        docMode: st.editingMode,
        bvid,
        title: headline.slice(0, 220),
        summary: String(st.editorial || headline).slice(0, 580),
        source: (artist || 'DopeMusicCN 编辑部').slice(0, 80),
        image: String(st.image || '').replace(/^http:\/\//i, 'https://').trim(),
        tags: [MV_TAG, st.era, st.mode, st.region],
        bodyText,
        pinned: Boolean(st.pinned),
      });

      const fresh = createMvStudioState();
      Object.assign(st, fresh);
      setBanner('精选 MV 已发布上线，专页与首页推荐区块已实时同步！', 'ok');
    } catch (err) {
      setBanner(`发布失败：${err.message || err}`, 'error');
    } finally {
      st.saving = false;
      renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
    }
  });

  // 5) List actions: Edit, XHS, Delete
  root.querySelectorAll('[data-mv-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mv = allMvs.find((x) => x.bvid === btn.dataset.mvEdit);
      if (!mv) return;
      st.editingDocId = mv.docId || `ovr_mv_${mv.bvid}`;
      st.editingMode = mv.isCustom ? 'custom' : 'override';
      st.bvid = mv.bvid;
      st.bvidInput = mv.bvid;
      st.cid = mv.cid || 0;
      st.duration = mv.duration || 240;
      st.durationLabel = mv.duration_label || fmtTime(st.duration);
      st.image = mv.image || '';
      st.artist = mv.artist || '';
      st.song = mv.song || '';
      st.mode = mv.mode || 'bilingual';
      st.era = mv.era || 'new';
      st.region = mv.region || 'US';
      st.year = mv.year || '';
      st.director = mv.director || '';
      st.label = mv.label || '';
      st.linkedAlbum = mv.linked_album || '';
      st.pinned = Boolean(mv.pinned);
      st.headline = mv.title || '';
      st.editorial = mv.editorial || '';
      st.lyrics = Array.isArray(mv.lyrics) ? mv.lyrics.map((l) => ({ ...l })) : [];
      st.rawLyrics = st.lyrics.map((l) => `[${fmtTime(l.t)}] ${l.en}`).join('\n');
      st.statusText = `正在编辑：${mv.bvid}`;
      renderMvStudioView(root, { studioState, scrapedMvs, cmsItems, saveMvToCms, deleteMvFromCms, openInXhs, setBanner });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  root.querySelectorAll('[data-mv-xhs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mv = allMvs.find((x) => x.bvid === btn.dataset.mvXhs);
      if (!mv || typeof openInXhs !== 'function') return;
      openInXhs(mv);
    });
  });

  root.querySelectorAll('[data-mv-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mv = allMvs.find((x) => x.bvid === btn.dataset.mvDel);
      if (!mv) return;
      if (!window.confirm(`确定要从前台移除《${mv.artist} - ${mv.song || mv.title}》吗？`)) return;
      try {
        await deleteMvFromCms(mv);
        setBanner('已从精选 MV 列表移除', 'ok');
      } catch (err) {
        setBanner(`删除失败：${err.message || err}`, 'error');
      }
    });
  });
}

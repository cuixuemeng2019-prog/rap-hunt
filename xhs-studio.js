/* ==========================================
   DopeMusicCN · 小红书笔记工坊 (3:4 HD 图文 + 合规文案生成器)
   - 导出 1080×1440 (3:4) 封面图 + 详情干货卡 PNG（零跨域污染）
   - 3 套 Hip-Hop 风格模板：黑胶杂志 / 极简白墙 / 街头海报
   - 自动生成 ≤20 字标题、分段正文、话题标签 + 小红书导流词实时体检
   ========================================== */

const CARD_W = 1080;
const CARD_H = 1440;

const CHANNEL_META = {
  news: { label: '官方资讯', kicker: 'HIP-HOP NEWS · 每日速递', emoji: '💥', prefix: '说唱头条' },
  flash: { label: '实时X', kicker: 'LIVE X · 街头快讯', emoji: '⚡', prefix: '实时快讯' },
  releases: { label: '音乐分享', kicker: 'NEW DROP · 新专速递', emoji: '🔥', prefix: '新专速递' },
  reviews: { label: '乐评解析', kicker: 'ALBUM REVIEW · 深度乐评', emoji: '💿', prefix: '乐评解析' },
  concerts: { label: '演出信息', kicker: 'LIVE TOUR · 演出日历', emoji: '🎤', prefix: '演出情报' },
};

const TEMPLATES = [
  { id: 'vinyl', label: '黑胶杂志', desc: '深色唱片质感 · 强对比' },
  { id: 'gallery', label: '极简白墙', desc: '纯白画廊风 · 高收藏感' },
  { id: 'poster', label: '街头海报', desc: '满幅大图封面 · 强冲击' },
];

const RISK_PATTERNS = [
  { re: /https?:\/\/\S+/gi, label: '外部网址 (http/https)' },
  { re: /\b[a-z0-9-]+\.(?:com|cn|net|org|io|run|app|xyz)\b/gi, label: '域名后缀' },
  { re: /微信|加\s*v|vx|v信|wx号|公众号/gi, label: '站外联系方式词' },
  { re: /二维码|扫码|戳链接|点链接|复制链接|外链|主页链接/gi, label: '站外导流引导词' },
  { re: /私信领|私信发|私信获取|踢我发/gi, label: '私信导流高危词' },
];

const imageCache = new Map();
let brandLogoPromise = null;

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
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve(img);
      else resolve(null);
    };
    img.onerror = () => resolve(null);
    // Use same-origin /api/img proxy for full-res CORS-clean canvas export
    if (/^https?:\/\//i.test(url)) {
      img.src = `/api/img?url=${encodeURIComponent(url)}`;
    } else {
      img.src = url;
    }
  });
  imageCache.set(url, p);
  return p;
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

function buildXhsDraftFromItem(item, channel) {
  const meta = CHANNEL_META[channel] || CHANNEL_META.news;
  const rawTitle = stripUrlsAndRiskText(item.title || '');
  const rawSummary = stripUrlsAndRiskText(item.summary || item.subtitle || '');
  const paragraphs = extractBodyParagraphs(item);
  const artist = String(item.artist || '').trim();
  const source = String(item.source || '').trim();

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
  } else {
    detailHeading = channel === 'reviews' ? '乐评核心观点' : channel === 'flash' ? '快讯详情' : '事件核心要点';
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
    const rd = item.release_details || {};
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
    coverUrl: item.image || item.tour_poster || '',
    sourceLabel: source || 'DopeMusicCN',
    xhsTitle,
    xhsBody: bodyParts.join('\n\n'),
    xhsTags: tagsLine,
    slideIndex: 0, // 0 = Cover, 1 = Detail Card
    template: 'vinyl',
  };
}

/* ==========================================
   CANVAS DRAWING HELPERS (1080×1440 HD)
   ========================================== */
function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawCoverImageCropped(ctx, img, x, y, w, h, radius = 0, focusY = 0.28) {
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

function tokenizeForWrap(str) {
  // Keep ASCII/Latin words (including internal apostrophes/hyphens/dots) intact so English never breaks mid-word
  return str.match(/[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*|[ \t]+|./gu) || [];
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
        // If a single long token still exceeds maxWidth on an empty line, split it cleanly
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

function drawBrandHeader(ctx, logoImg, { dark = true, kicker = '', slideBadge = '' } = {}) {
  const padX = 76;
  const topY = 66;
  const fg = dark ? '#f6f4fa' : '#141219';
  const muted = dark ? 'rgba(246,244,250,0.68)' : '#5c5868';

  if (logoImg) {
    ctx.drawImage(logoImg, padX, topY, 64, 52);
  }
  const textX = logoImg ? padX + 80 : padX;
  ctx.fillStyle = fg;
  ctx.font = '800 32px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('DopeMusicCN', textX, topY + 28);

  ctx.fillStyle = muted;
  ctx.font = '500 20px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(kicker.toUpperCase(), textX, topY + 54);

  if (slideBadge) {
    ctx.save();
    ctx.font = '600 22px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(slideBadge).width;
    const bw = tw + 36;
    const bh = 44;
    const bx = CARD_W - padX - bw;
    const by = topY + 6;
    roundRectPath(ctx, bx, by, bw, bh, 22);
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(20,18,25,0.07)';
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.fillText(slideBadge, bx + 18, by + 30);
    ctx.restore();
  }
}

function drawBrandFooter(ctx, { dark = true, leftText = '', rightText = '搜 DopeMusicCN 看完整内容' } = {}) {
  const padX = 76;
  const yLine = CARD_H - 116;
  ctx.save();
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.14)' : 'rgba(20,18,25,0.10)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padX, yLine);
  ctx.lineTo(CARD_W - padX, yLine);
  ctx.stroke();

  ctx.fillStyle = dark ? 'rgba(246,244,250,0.68)' : '#5c5868';
  ctx.font = '500 24px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(leftText || 'DopeMusicCN · 追踪街头最新声音', padX, CARD_H - 64);

  ctx.fillStyle = dark ? '#ff8a1e' : '#d9254f';
  ctx.font = '600 24px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
  const rw = ctx.measureText(rightText).width;
  ctx.fillText(rightText, CARD_W - padX - rw, CARD_H - 64);
  ctx.restore();
}

function drawFallbackBackdrop(ctx, x, y, w, h, radius, dark = true) {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  if (dark) {
    grad.addColorStop(0, '#271744');
    grad.addColorStop(0.55, '#681c4c');
    grad.addColorStop(1, '#1d1828');
  } else {
    grad.addColorStop(0, '#f3eef8');
    grad.addColorStop(0.55, '#fbe8ef');
    grad.addColorStop(1, '#fef2e7');
  }
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

async function renderXhsCanvas(canvas, draft, slideIndex = 0) {
  const ctx = canvas.getContext('2d');
  canvas.width = CARD_W;
  canvas.height = CARD_H;

  const [coverImg, logoImg] = await Promise.all([
    loadCoverImage(draft.coverUrl),
    loadLocalLogo(),
  ]);

  const tpl = draft.template || 'vinyl';
  const isGallery = tpl === 'gallery';
  const isPoster = tpl === 'poster';
  const padX = 76;
  const contentW = CARD_W - padX * 2;

  ctx.clearRect(0, 0, CARD_W, CARD_H);

  // ==========================
  // SLIDE 0: COVER CARD (3:4)
  // ==========================
  if (slideIndex === 0) {
    if (isPoster) {
      // Full-bleed street poster template
      if (coverImg) {
        drawCoverImageCropped(ctx, coverImg, 0, 0, CARD_W, CARD_H, 0, 0.22);
      } else {
        drawFallbackBackdrop(ctx, 0, 0, CARD_W, CARD_H, 0, true);
      }
      // Top & bottom rich editorial gradients
      const topScrim = ctx.createLinearGradient(0, 0, 0, 340);
      topScrim.addColorStop(0, 'rgba(10, 9, 14, 0.78)');
      topScrim.addColorStop(1, 'rgba(10, 9, 14, 0)');
      ctx.fillStyle = topScrim;
      ctx.fillRect(0, 0, CARD_W, 340);

      const botScrim = ctx.createLinearGradient(0, 520, 0, CARD_H);
      botScrim.addColorStop(0, 'rgba(10, 9, 14, 0)');
      botScrim.addColorStop(0.42, 'rgba(10, 9, 14, 0.76)');
      botScrim.addColorStop(1, 'rgba(10, 9, 14, 0.96)');
      ctx.fillStyle = botScrim;
      ctx.fillRect(0, 520, CARD_W, CARD_H - 520);

      drawBrandHeader(ctx, logoImg, { dark: true, kicker: draft.kicker, slideBadge: '01 / 02' });

      // Accent gradient pill bar
      const barGrad = ctx.createLinearGradient(padX, 0, padX + 180, 0);
      barGrad.addColorStop(0, '#742bf0');
      barGrad.addColorStop(0.5, '#df1d78');
      barGrad.addColorStop(1, '#ff8a1e');
      roundRectPath(ctx, padX, 828, 124, 10, 5);
      ctx.fillStyle = barGrad;
      ctx.fill();

      // Big punchy headline
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 62px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
      const titleLines = wrapLines(ctx, draft.cardHeadline, contentW, 4);
      let curY = 918;
      for (const line of titleLines) {
        ctx.fillText(line, padX, curY);
        curY += 80;
      }

      // Subtitle
      ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
      ctx.font = '400 32px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
      const subLines = wrapLines(ctx, draft.cardSub, contentW, 2);
      curY += 12;
      for (const line of subLines) {
        ctx.fillText(line, padX, curY);
        curY += 48;
      }

      drawBrandFooter(ctx, { dark: true, leftText: `${draft.sourceLabel} · 中文速递`, rightText: '右滑看详情 →' });
      return;
    }

    // Vinyl Dark OR Minimal Gallery White
    ctx.fillStyle = isGallery ? '#ffffff' : '#111016';
    ctx.fillRect(0, 0, CARD_W, CARD_H);

    // Subtle radial ambient glow for dark vinyl template
    if (!isGallery) {
      const glow = ctx.createRadialGradient(840, 220, 40, 840, 220, 560);
      glow.addColorStop(0, 'rgba(223, 29, 120, 0.22)');
      glow.addColorStop(0.5, 'rgba(116, 43, 240, 0.12)');
      glow.addColorStop(1, 'rgba(17, 16, 22, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, CARD_W, CARD_H);
    }

    drawBrandHeader(ctx, logoImg, { dark: !isGallery, kicker: draft.kicker, slideBadge: '01 / 02' });

    // Cover visual frame
    const imgY = 166;
    const isSquareCover = draft.channel === 'releases';
    const imgH = isSquareCover ? 660 : 580;
    const imgW = isSquareCover ? 660 : contentW;
    const imgX = isSquareCover ? Math.round((CARD_W - imgW) / 2) : padX;

    if (isGallery) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.10)';
      ctx.shadowBlur = 44;
      ctx.shadowOffsetY = 18;
      roundRectPath(ctx, imgX, imgY, imgW, imgH, 28);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }

    if (coverImg) {
      drawCoverImageCropped(ctx, coverImg, imgX, imgY, imgW, imgH, 28, isSquareCover ? 0.5 : 0.24);
    } else {
      drawFallbackBackdrop(ctx, imgX, imgY, imgW, imgH, 28, !isGallery);
      ctx.fillStyle = isGallery ? '#16141a' : '#ffffff';
      ctx.font = '800 54px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.fillText('DOPEMUSICCN', imgX + 48, imgY + imgH - 64);
    }

    // Accent bar above headline
    const textTopY = imgY + imgH + 54;
    const accentGrad = ctx.createLinearGradient(padX, 0, padX + 140, 0);
    if (isGallery) {
      accentGrad.addColorStop(0, '#4d49fc');
      accentGrad.addColorStop(1, '#d9254f');
    } else {
      accentGrad.addColorStop(0, '#742bf0');
      accentGrad.addColorStop(0.5, '#df1d78');
      accentGrad.addColorStop(1, '#ff8a1e');
    }
    roundRectPath(ctx, padX, textTopY, 96, 8, 4);
    ctx.fillStyle = accentGrad;
    ctx.fill();

    // Headline
    ctx.fillStyle = isGallery ? '#000000' : '#ffffff';
    ctx.font = `${isGallery ? '700' : '800'} 54px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
    const hLines = wrapLines(ctx, draft.cardHeadline, contentW, 3);
    let cy = textTopY + 78;
    for (const line of hLines) {
      ctx.fillText(line, padX, cy);
      cy += 72;
    }

    // Subtitle / excerpt
    ctx.fillStyle = isGallery ? '#595959' : 'rgba(246, 244, 250, 0.76)';
    ctx.font = '400 30px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    const sLines = wrapLines(ctx, draft.cardSub, contentW, 3);
    cy += 10;
    for (const line of sLines) {
      if (cy > CARD_H - 148) break;
      ctx.fillText(line, padX, cy);
      cy += 46;
    }

    drawBrandFooter(ctx, { dark: !isGallery, leftText: `${draft.sourceLabel} · 精选`, rightText: '右滑看详情 →' });
    return;
  }

  // ==========================
  // SLIDE 1: DETAIL INFO CARD (3:4)
  // ==========================
  const dark = !isGallery;
  ctx.fillStyle = dark ? '#111016' : '#ffffff';
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  if (dark) {
    const glow = ctx.createRadialGradient(200, 1240, 40, 200, 1240, 560);
    glow.addColorStop(0, 'rgba(116, 43, 240, 0.20)');
    glow.addColorStop(0.55, 'rgba(223, 29, 120, 0.10)');
    glow.addColorStop(1, 'rgba(17, 16, 22, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, CARD_W, CARD_H);
  }

  drawBrandHeader(ctx, logoImg, { dark, kicker: draft.kicker, slideBadge: '02 / 02' });

  // Compact header card with mini thumbnail + title
  const topCardY = 166;
  const topCardH = 190;
  roundRectPath(ctx, padX, topCardY, contentW, topCardH, 24);
  ctx.fillStyle = dark ? 'rgba(255,255,255,0.06)' : '#f5f4f8';
  ctx.fill();

  const thumbSize = 142;
  if (coverImg) {
    drawCoverImageCropped(ctx, coverImg, padX + 24, topCardY + 24, thumbSize, thumbSize, 16, 0.35);
  } else {
    drawFallbackBackdrop(ctx, padX + 24, topCardY + 24, thumbSize, thumbSize, 16, dark);
  }

  const miniTextX = padX + 24 + thumbSize + 28;
  const miniTextW = contentW - thumbSize - 76;
  ctx.fillStyle = dark ? '#ff8a1e' : '#4d49fc';
  ctx.font = '700 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(draft.detailHeading, miniTextX, topCardY + 54);

  ctx.fillStyle = dark ? '#ffffff' : '#000000';
  ctx.font = '700 32px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
  const miniTitleLines = wrapLines(ctx, draft.cardHeadline, miniTextW, 2);
  let my = topCardY + 104;
  for (const line of miniTitleLines) {
    ctx.fillText(line, miniTextX, my);
    my += 44;
  }

  // Main detail rows (tracks / key points / concert schedule)
  let rowY = topCardY + topCardH + 56;
  const maxY = CARD_H - 165;
  const linesList = Array.isArray(draft.detailLines) && draft.detailLines.length
    ? draft.detailLines
    : [draft.cardSub || draft.cardHeadline];

  if (draft.channel === 'releases' && linesList.length >= 4) {
    // Crisp tracklist rows
    ctx.fillStyle = dark ? 'rgba(246,244,250,0.65)' : '#595959';
    ctx.font = '600 24px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('TRACKLIST · 曲目速览', padX, rowY);
    rowY += 42;

    for (let i = 0; i < linesList.length; i += 1) {
      if (rowY + 64 > maxY) break;
      roundRectPath(ctx, padX, rowY, contentW, 68, 14);
      ctx.fillStyle = dark ? 'rgba(255,255,255,0.05)' : '#f7f7f9';
      ctx.fill();

      ctx.fillStyle = dark ? '#f4f2f7' : '#141219';
      ctx.font = '500 28px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
      const tl = wrapLines(ctx, linesList[i], contentW - 48, 1)[0] || '';
      ctx.fillText(tl, padX + 26, rowY + 44);
      rowY += 82;
    }
  } else {
    // Editorial bullet cards
    for (let i = 0; i < linesList.length; i += 1) {
      if (rowY + 90 > maxY) break;
      ctx.font = '400 31px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
      const wrapped = wrapLines(ctx, linesList[i], contentW - 72, 4);
      const boxH = Math.max(92, wrapped.length * 48 + 44);
      if (rowY + boxH > maxY) break;

      roundRectPath(ctx, padX, rowY, contentW, boxH, 20);
      ctx.fillStyle = dark ? 'rgba(255,255,255,0.055)' : '#f7f6fa';
      ctx.fill();

      // Left accent bar
      roundRectPath(ctx, padX + 22, rowY + 24, 6, boxH - 48, 3);
      ctx.fillStyle = dark ? '#df1d78' : '#4d49fc';
      ctx.fill();

      ctx.fillStyle = dark ? 'rgba(255,255,255,0.92)' : '#1a1820';
      let ly = rowY + 54;
      for (const l of wrapped) {
        ctx.fillText(l, padX + 48, ly);
        ly += 48;
      }
      rowY += boxH + 22;
    }
  }

  drawBrandFooter(ctx, { dark, leftText: 'DopeMusicCN · 每日说唱情报站', rightText: '搜 DopeMusicCN 看更多' });
}

function downloadCanvasPng(canvas, filename) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/* ==========================================
   MAIN STUDIO VIEW RENDERER
   ========================================== */
export function createXhsStudioState() {
  return {
    channel: 'news',
    q: '',
    selectedKey: '',
    draft: null,
  };
}

export function openItemInXhsStudio(studioState, item, channel) {
  studioState.channel = CHANNEL_META[channel] ? channel : 'news';
  studioState.selectedKey = item.url || item.id || item.title || '';
  studioState.draft = buildXhsDraftFromItem(item, studioState.channel);
}

export function renderXhsStudioView(root, { studioState, getChannelItems, setBanner }) {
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
  const allCopyText = `${draft.xhsTitle}\n\n${draft.xhsBody}\n\n${draft.xhsTags}`;
  const risks = detectComplianceRisks(allCopyText);
  const titleLen = Array.from(draft.xhsTitle || '').length;

  root.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">小红书笔记工坊</h1>
          <p class="view-subtitle">从站内任意内容一键生成 3:4（1080×1440）小红书高清封面、详情干货卡与合规文案，自动过滤站外导流敏感词。</p>
        </div>
        <div class="xhs-head-actions">
          <button type="button" id="xhsDownloadBothBtn" class="admin-primary-btn">↓ 一键下载全套（封面 + 详情卡）</button>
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

        <!-- Center Column: Live 3:4 Canvas Preview & Template Controls -->
        <div class="panel xhs-preview-panel">
          <div class="xhs-preview-toolbar">
            <div class="xhs-slide-tabs" role="group" aria-label="切换卡片页">
              <button type="button" class="admin-btn admin-btn--sm ${draft.slideIndex === 0 ? 'admin-btn--accent' : ''}" data-xhs-slide="0">封面图 (01/02)</button>
              <button type="button" class="admin-btn admin-btn--sm ${draft.slideIndex === 1 ? 'admin-btn--accent' : ''}" data-xhs-slide="1">详情干货卡 (02/02)</button>
            </div>
            <div class="xhs-tpl-tabs" role="group" aria-label="选择视觉风格">
              ${TEMPLATES.map(
                (t) => `<button type="button" class="admin-btn admin-btn--sm ${draft.template === t.id ? 'admin-btn--accent' : ''}" data-xhs-tpl="${t.id}" title="${t.desc}">${t.label}</button>`
              ).join('')}
            </div>
          </div>

          <div class="xhs-canvas-stage">
            <canvas id="xhsPreviewCanvas" class="xhs-canvas" width="${CARD_W}" height="${CARD_H}"></canvas>
          </div>

          <div class="xhs-download-bar">
            <button type="button" id="xhsDownloadCurBtn" class="admin-btn admin-btn--accent">↓ 下载当前页 PNG (1080×1440)</button>
            <button type="button" id="xhsRegenerateBtn" class="admin-btn">↻ 重置为默认排版</button>
          </div>

          <div class="xhs-card-tweaks">
            <label class="editor-field">
              <span>图片主标题（实时渲染到封面）</span>
              <input id="xhsCardHeadline" type="text" class="editor-input" value="${escapeHtml(draft.cardHeadline)}" />
            </label>
            <label class="editor-field">
              <span>图片副导语（实时渲染到封面）</span>
              <textarea id="xhsCardSub" rows="2" class="editor-input editor-textarea">${escapeHtml(draft.cardSub)}</textarea>
            </label>
            <label class="editor-field">
              <span>详情卡要点（每行一条，实时渲染到 02/02 详情卡）</span>
              <textarea id="xhsDetailLines" rows="4" class="editor-input editor-textarea">${escapeHtml((draft.detailLines || []).join('\n'))}</textarea>
            </label>
          </div>
        </div>

        <!-- Right Column: Compliance-Checked Xiaohongshu Copywriter -->
        <div class="panel xhs-copy-panel">
          <div class="panel-head" style="margin-bottom: 12px;">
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
            上传刚才下载的 <code>01封面 + 02详情卡</code>，粘贴标题与正文即可。不要在评论区或图片里贴外部链接；把小红书头像设为 DopeMusicCN LOGO、简介写明品牌定位，粉丝搜索品牌名即可自然访问官网。
          </div>
        </div>
      </div>
    </section>
  `;

  const canvas = root.querySelector('#xhsPreviewCanvas');
  const redraw = () => {
    if (canvas) renderXhsCanvas(canvas, studioState.draft, studioState.draft.slideIndex);
  };
  redraw();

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
      renderXhsStudioView(root, { studioState, getChannelItems, setBanner });
    });
  });

  // Search filter
  root.querySelector('#xhsSearchInput')?.addEventListener('input', (e) => {
    studioState.q = e.target.value;
    renderXhsStudioView(root, { studioState, getChannelItems, setBanner });
    const inp = root.querySelector('#xhsSearchInput');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });

  // Pick source item
  root.querySelectorAll('[data-xhs-pick-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = visible[Number(btn.dataset.xhsPickIdx)];
      if (!item) return;
      const prevTpl = studioState.draft?.template || 'vinyl';
      studioState.selectedKey = item.url || item.id || item.title || '';
      studioState.draft = buildXhsDraftFromItem(item, ch);
      studioState.draft.template = prevTpl;
      renderXhsStudioView(root, { studioState, getChannelItems, setBanner });
    });
  });

  // Slide switcher (Cover vs Detail Card)
  root.querySelectorAll('[data-xhs-slide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.draft.slideIndex = Number(btn.dataset.xhsSlide) === 1 ? 1 : 0;
      root.querySelectorAll('[data-xhs-slide]').forEach((b) => {
        b.classList.toggle('admin-btn--accent', Number(b.dataset.xhsSlide) === studioState.draft.slideIndex);
      });
      redraw();
    });
  });

  // Template switcher
  root.querySelectorAll('[data-xhs-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioState.draft.template = btn.dataset.xhsTpl;
      root.querySelectorAll('[data-xhs-tpl]').forEach((b) => {
        b.classList.toggle('admin-btn--accent', b.dataset.xhsTpl === studioState.draft.template);
      });
      redraw();
    });
  });

  // Live card text edits
  let redrawTimer = null;
  const scheduleRedraw = () => {
    clearTimeout(redrawTimer);
    redrawTimer = setTimeout(redraw, 120);
  };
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

  // Reset to default layout for current item
  root.querySelector('#xhsRegenerateBtn')?.addEventListener('click', () => {
    const match =
      rawList.find((it) => (it.url || it.id || it.title) === studioState.selectedKey) ||
      visible[0];
    if (match) {
      const prevTpl = studioState.draft.template;
      studioState.draft = buildXhsDraftFromItem(match, ch);
      studioState.draft.template = prevTpl;
      renderXhsStudioView(root, { studioState, getChannelItems, setBanner });
      setBanner('已重置为当前条目的默认图文与文案', 'ok');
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
    await renderXhsCanvas(canvas, studioState.draft, studioState.draft.slideIndex);
    const suffix = studioState.draft.slideIndex === 0 ? '01_cover' : '02_detail';
    downloadCanvasPng(canvas, `XHS_${slugify(studioState.draft.cardHeadline)}_${suffix}.png`);
    setBanner(`已导出 1080×1440 高清 PNG（${studioState.draft.slideIndex === 0 ? '封面图' : '详情卡'}）`, 'ok');
  });

  // Download both cover + detail PNGs
  root.querySelector('#xhsDownloadBothBtn')?.addEventListener('click', async () => {
    if (!canvas) return;
    const base = slugify(studioState.draft.cardHeadline);
    const prevIdx = studioState.draft.slideIndex;
    await renderXhsCanvas(canvas, studioState.draft, 0);
    downloadCanvasPng(canvas, `XHS_${base}_01_cover.png`);
    await new Promise((r) => setTimeout(r, 260));
    await renderXhsCanvas(canvas, studioState.draft, 1);
    downloadCanvasPng(canvas, `XHS_${base}_02_detail.png`);
    await renderXhsCanvas(canvas, studioState.draft, prevIdx);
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

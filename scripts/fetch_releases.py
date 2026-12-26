import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import feedparser
import httpx
from bs4 import BeautifulSoup

from media_finder import (
    enrich_release_image,
    find_netease_album,
    find_overseas_album_comments,
    find_spotify_album,
)
from translator import translate_items

DATA_DIR = Path("data")
DATA_DIR.mkdir(exist_ok=True)

# 音乐分享不设上限（None = 永久累积去重保留，配合服务端分页秒开）
MAX_SAVED_RELEASES = None

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}

SOURCES = [
    {"name": "HipHopa", "url": "https://hiphopa.net/", "parser": "hiphopa"},
    {"name": "Respecta", "url": "https://respecta.is/albums/", "parser": "respecta"},
    {"name": "HotNewHipHop New", "url": "https://www.hotnewhiphop.com/new", "parser": "hnhh"},
]

REMOVED_SOURCES = {"Drop-Watch"}

EXCLUDED_RELEASE_RE = re.compile(r"hiphopa\s*net\s*presents", re.I)

TRACK_AUDIO_EXT_RE = re.compile(r"\.(?:mp3|flac|m4a|wav|aac|ogg)\b", re.I)
TRACK_SUFFIX_BRACKET_RE = re.compile(
    r"\s*[\[\(]\s*(?:explicit|clean|dirty|explicit\s+version|clean\s+version|mp3|flac|m4a|wav|320\s*kbps|hq)\s*[\]\)]",
    re.I,
)
TRACK_TRAILING_NOISE_RE = re.compile(r"\s*(?:[-–—|/]\s*)?\b(?:explicit|mp3|flac)\b\s*$", re.I)

RSS_RELEASE_FALLBACKS = [
    {"name": "HotNewHipHop New", "url": "https://www.hotnewhiphop.com/rss/mixtapes.xml"},
    {"name": "HotNewHipHop New", "url": "https://www.hotnewhiphop.com/rss/songs.xml"},
]

JUNK_IMAGE_RE = re.compile(
    r"(\.svg(\?|$)|logo|avatar|icon|sprite|pixel|1x1|spacer|placeholder|badge|button|fotos/foto_)",
    re.I,
)

# 详情页抓取时遇到下载/网盘/相关推荐等噪声内容立即终止
DETAIL_STOP_LINE_RE = re.compile(
    r"^(?:download\b|turbobit\b|rapidgator\b|hitfile\b|katfile\b|nitroflare\b|uploadgig\b|"
    r"zippyshare\b|mega\.nz\b|mediafire\b|related\s+articles?|warning!|comments?\b|"
    r"leave\s+a\s+reply|share\s+this|follow\s+us|tags?\s*:|categories?\s*:|320\s*turbobit|"
    r"flac\s*turbobit|mp3\s*/\s*flac|stream\s*/\s*download)",
    re.I,
)

DETAIL_FIELD_MAP = {
    "name": "name",
    "title": "name",
    "album": "name",
    "release": "name",
    "genre": "genre",
    "genres": "genre",
    "style": "genre",
    "year": "year",
    "released": "year",
    "release date": "year",
    "date": "year",
    "artist": "artist",
    "artists": "artist",
    "label": "label",
    "record label": "label",
    "featuring": "featuring",
    "features": "featuring",
    "guests": "featuring",
    "feat": "featuring",
    "feat.": "featuring",
    "producers": "producers",
    "producer": "producers",
    "produced by": "producers",
    "production": "producers",
    "duration": "duration",
    "length": "duration",
    "total time": "duration",
    "runtime": "duration",
    "description": "description",
    "info": "description",
    "notes": "description",
}

IGNORED_DETAIL_FIELDS = {
    "format",
    "size",
    "quality",
    "bitrate",
    "kbps",
    "rip",
    "source",
    "password",
    "pass",
    "mirror",
    "download",
    "links",
    "file",
    "codec",
    "host",
}

TRACKLIST_START_RE = re.compile(r"^(?:track\s*list(?:ing)?|tracks)\s*:?\s*$", re.I)
TRACK_LINE_RE = re.compile(
    r"^(?:\[\s*\d{1,2}:\d{2}(?::\d{2})?\s*\]\s*)?\d{1,3}[\.\)\-]\s+\S+|"
    r"^\[\s*\d{1,2}:\d{2}(?::\d{2})?\s*\]\s+\S+",
    re.I,
)
SECTION_HEADER_HINT_RE = re.compile(
    r"(?:anniversary|bonus|deluxe|edition|version|disc\s*\d+|cd\s*\d+|side\s*[a-z0-9]|"
    r"part\s*\d+|vol\.?\s*\d+|act\s*[ivx0-9]+|lp\s*\d+|chapter|instrumental|acoustic|live|remix|outtakes|vault)",
    re.I,
)


def normalize_key(text: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", (text or "").lower())


def clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip()


def is_excluded_release(title: str = "", artist: str = "", url: str = "") -> bool:
    """过滤无需抓取的合辑推广条目（如 HipHopaNet Presents）。"""
    blob = f"{title} {artist} {url}"
    return bool(EXCLUDED_RELEASE_RE.search(blob))


def clean_track_title(text: str) -> str:
    """去除曲目列表中的 Explicit / Clean / mp3 / flac 等后缀与音质标签。"""
    s = clean_text(text)
    if not s:
        return ""
    s = TRACK_AUDIO_EXT_RE.sub("", s)
    s = TRACK_SUFFIX_BRACKET_RE.sub("", s)
    s = TRACK_TRAILING_NOISE_RE.sub("", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def resolve_url(raw_url: str, base_url: str) -> str:
    src = (raw_url or "").strip()
    if not src or src.startswith("data:"):
        return ""
    if src.startswith("//"):
        return "https:" + src
    if src.startswith("http://") or src.startswith("https://"):
        return src
    try:
        return str(httpx.URL(base_url).join(src))
    except Exception:
        return ""


def extract_cover_image(container, base_url: str) -> Optional[str]:
    if not container:
        return None
    for img in container.find_all("img"):
        for attr in ("data-src", "data-lazy-src", "data-original", "src"):
            raw = (img.get(attr) or "").strip()
            if not raw or raw.startswith("data:"):
                continue
            resolved = resolve_url(raw, base_url)
            if resolved and resolved.startswith("http") and not JUNK_IMAGE_RE.search(resolved):
                return resolved
    return None


def infer_release_type(title: str, url: str = "") -> str:
    blob = f"{title} {url}"
    if re.search(r"\bmixtape\b", blob, re.I):
        return "Mixtape"
    if re.search(r"\bep\b", blob, re.I):
        return "EP"
    if re.search(r"\b(single|song|freestyle|feat\.|ft\.)\b", blob, re.I) or "/songs" in url.lower():
        return "Single"
    if re.search(r"\b(deluxe|anniversary|edition|redux)\b", blob, re.I):
        return "Deluxe"
    if re.search(r"^(va|various artists)\b", title, re.I):
        return "Compilation"
    return "Album"


def split_artist_title(full_title: str) -> tuple[str, str]:
    for sep in (" - ", " – ", " — "):
        if sep in full_title:
            artist, album = full_title.split(sep, 1)
            artist, album = artist.strip(), album.strip()
            if artist and album:
                return artist, f"{artist} - {album}"
    return "", full_title


def _parse_iso_datetime(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return datetime.now(timezone.utc).isoformat()
    try:
        from email.utils import parsedate_to_datetime

        dt = parsedate_to_datetime(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat()
    except Exception:
        pass
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat()
    except Exception:
        pass
    for fmt in ("%d %B %Y", "%B %d, %Y", "%d %b %Y", "%b %d, %Y", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(s, fmt).replace(hour=12, tzinfo=timezone.utc)
            return dt.isoformat()
        except Exception:
            continue
    return datetime.now(timezone.utc).isoformat()


def _clean_hiphopa_title(raw_title: str) -> str:
    """清理 HipHopa 标题末尾常见年份/音质标签（如 [2026]、(320 kbps)、[Album]）。"""
    t = clean_text(raw_title)
    t = re.sub(r"\s*[\[\(]\s*(?:19|20)\d{2}\s*[\]\)]\s*$", "", t)
    t = re.sub(r"\s*[\[\(]\s*(?:320\s*kbps|mp3|flac|itunes|lossless)\s*[\]\)]\s*$", "", t, flags=re.I)
    return t.strip()


def format_release_summary(release_type: str, published_at: str, release_year: str = "") -> str:
    """根据详情页发行年份生成卡片副标题：本年度为新发行专辑，本年度之前自动标为经典回顾，仅显示年份。"""
    current_year = datetime.now(timezone.utc).year
    years = [int(y) for y in re.findall(r"\b(?:19|20)\d{2}\b", release_year or "")]
    if not years:
        try:
            dt = datetime.fromisoformat((published_at or "").replace("Z", "+00:00"))
            years = [dt.year]
        except Exception:
            years = [current_year]

    orig_year = min(years)
    if orig_year < current_year:
        label = "经典回顾"
    else:
        rtype_low = (release_type or "Album").strip().lower()
        type_map = {
            "album": "新发行专辑",
            "deluxe": "新发行专辑",
            "ep": "新发行 EP",
            "mixtape": "新发行 Mixtape",
            "single": "新发行单曲",
            "compilation": "新发行合辑",
        }
        label = type_map.get(rtype_low, "新发行专辑")

    distinct_years: list[int] = []
    for y in years:
        if y not in distinct_years:
            distinct_years.append(y)

    if len(distinct_years) >= 2:
        year_display = " / ".join(str(y) for y in distinct_years[:2])
    else:
        year_display = f"{distinct_years[0]}年"

    return f"{label} · {year_display}"


def _extract_detail_lines(container) -> list[str]:
    """将详情页 HTML 容器按 <br>/段落/块级标签干净拆分为逐行纯文本。"""
    if not container:
        return []
    frag = BeautifulSoup(str(container), "html.parser")
    for junk in frag.select(
        "script, style, iframe, form, audio, nav, footer, .down_links, .related, .dle-comments, .ratebox, .share, .social"
    ):
        junk.decompose()
    for br in frag.find_all("br"):
        br.replace_with("\n")
    for block_tag in frag.find_all(["p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6"]):
        block_tag.append("\n")

    raw_text = frag.get_text()
    lines: list[str] = []
    for raw_line in raw_text.splitlines():
        line = clean_text(raw_line)
        if line:
            lines.append(line)
    return lines


def parse_release_detail_html(
    html: str,
    base_url: str,
    fallback_artist: str = "",
    fallback_title: str = "",
) -> dict:
    """从 Respecta / HipHopa 发行详情页 HTML 提取结构化元数据、曲目列表与高清原站封面（剔除网盘/音质/体积/下载链接）。"""
    result: dict = {
        "release_details": {},
        "tracklist": [],
        "detail_cover": None,
        "published_at": None,
    }
    if not html or len(html.strip()) < 20:
        return result

    soup = BeautifulSoup(html, "html.parser")

    # 1) 提取 Respecta 发布日期（若存在）
    info_date = soup.select_one("div.publication.full div.info > span, div.info > span")
    if info_date:
        date_txt = clean_text(info_date.get_text(" ", strip=True))
        if re.search(r"\b(?:19|20)\d{2}\b", date_txt):
            result["published_at"] = _parse_iso_datetime(date_txt)

    # 2) 定位正文区域
    story = (
        soup.select_one("div.publication.full div.story")
        or soup.select_one("div.story")
        or soup.select_one("article .entry-content")
        or soup.select_one(".entry-content")
        or soup.select_one("article")
        or soup
    )

    # 3) 提取高清详情页封面（优先 Respecta highslide 原图，其次正文/特色图 img，再兜底 og:image / twitter:image）
    detail_cover = None
    hs_link = story.select_one("a.highslide[href], a[rel='highslide'][href]")
    if hs_link:
        cand = resolve_url(hs_link.get("href") or "", base_url)
        if cand and cand.startswith("http") and not JUNK_IMAGE_RE.search(cand):
            detail_cover = cand
    if not detail_cover:
        detail_cover = extract_cover_image(story, base_url)
    if not detail_cover:
        feat = soup.select_one("img.wp-post-image, .post-thumbnail img, .featured-image img, article figure img")
        if feat:
            detail_cover = extract_cover_image(feat.parent, base_url)
    if not detail_cover:
        for attr_name, attr_val in (("property", "og:image"), ("name", "twitter:image"), ("property", "twitter:image")):
            meta_img = soup.find("meta", attrs={attr_name: attr_val})
            if meta_img and meta_img.get("content"):
                cand = resolve_url(meta_img["content"], base_url)
                if cand and cand.startswith("http") and not JUNK_IMAGE_RE.search(cand):
                    detail_cover = cand
                    break
    if detail_cover and "respecta.is/uploads/posts/" in detail_cover:
        detail_cover = detail_cover.replace("http://respecta.is/", "https://respecta.is/")
    result["detail_cover"] = detail_cover

    # 4) 逐行解析元数据字段与曲目列表
    lines = _extract_detail_lines(story)
    details: dict[str, str] = {}
    tracklist: list[dict] = []
    in_tracklist = False

    for line in lines:
        if DETAIL_STOP_LINE_RE.search(line):
            break
        if "http://" in line.lower() or "https://" in line.lower():
            if in_tracklist:
                break
            continue

        if TRACKLIST_START_RE.match(line):
            in_tracklist = True
            continue

        if not in_tracklist:
            # 识别 "Key: Value" 结构化元数据行
            m_kv = re.match(r"^([A-Za-z][A-Za-z\s\.]{1,22}):\s*(.*)$", line)
            if m_kv:
                raw_key = clean_text(m_kv.group(1)).lower()
                val = clean_text(m_kv.group(2))
                if raw_key in IGNORED_DETAIL_FIELDS:
                    continue
                mapped = DETAIL_FIELD_MAP.get(raw_key)
                if mapped:
                    if val and mapped not in details:
                        details[mapped] = val
                    continue
                if raw_key in ("tracklist", "track list", "tracks"):
                    in_tracklist = True
                    if val and TRACK_LINE_RE.match(val):
                        cleaned_trk = clean_track_title(val)
                        if cleaned_trk:
                            tracklist.append({"type": "track", "text": cleaned_trk})
                    continue

            # 若未显式出现 Tracklist: 标题但直接出现编号曲目（部分 HipHopa 页面）
            if TRACK_LINE_RE.match(line):
                in_tracklist = True
                cleaned_trk = clean_track_title(line)
                if cleaned_trk:
                    tracklist.append({"type": "track", "text": cleaned_trk})
                continue
        else:
            # 曲目列表内遇到网盘/音质提示立即终止
            if re.search(r"\b(?:turbobit|rapidgator|hitfile|katfile|320\s*kbps|download\s+from|mirror)\b", line, re.I):
                break
            if TRACK_LINE_RE.match(line):
                cleaned_trk = clean_track_title(line)
                if cleaned_trk:
                    tracklist.append({"type": "track", "text": cleaned_trk})
                continue
            # 识别曲目分组小标题（如 "10 Year Anniversary:"、"Bonus Tracks:"、"Disc 2:"）
            if len(line) <= 84 and (
                line.endswith(":")
                or line.endswith("：")
                or SECTION_HEADER_HINT_RE.search(line)
            ):
                # 过滤明显非分段标题的句子或下载提示
                if not re.search(r"\b(?:click|here|password|archive|zip|rar|mb|gb)\b", line, re.I):
                    tracklist.append({"type": "section", "text": line})

    # 5) 整理与去重 release_details（确保 Name 与 Artist 完整，避免 Label 与 Artist 重复）
    if details or tracklist:
        if not details.get("name") and fallback_title:
            details["name"] = fallback_title
        parsed_artist, _ = split_artist_title(details.get("name") or fallback_title)
        artist_val = details.get("artist") or fallback_artist or parsed_artist
        label_val = details.get("label") or ""

        if not artist_val and label_val:
            artist_val = label_val
            label_val = ""
        elif artist_val and label_val and normalize_key(artist_val) == normalize_key(label_val):
            label_val = ""

        clean_details: dict[str, str] = {}
        ordered_keys = (
            ("name", details.get("name", "")),
            ("genre", details.get("genre", "")),
            ("year", details.get("year", "")),
            ("artist", artist_val),
            ("label", label_val),
            ("featuring", details.get("featuring", "")),
            ("producers", details.get("producers", "")),
            ("duration", details.get("duration", "")),
            ("description", details.get("description", "")),
        )
        for k, v in ordered_keys:
            v_clean = clean_text(v)
            if v_clean:
                clean_details[k] = v_clean

        result["release_details"] = clean_details
        result["tracklist"] = tracklist[:80]

    return result


def _build_hiphopa_item(
    raw_title: str,
    href: str,
    source_name: str,
    published_at: str,
    img_url: Optional[str],
    extra_tags: Optional[list[str]] = None,
    detail_html: str = "",
) -> Optional[dict]:
    cleaned_title = _clean_hiphopa_title(raw_title)
    if not cleaned_title or len(cleaned_title) < 4 or not href:
        return None
    artist, display_title = split_artist_title(cleaned_title)
    if is_excluded_release(raw_title + " " + display_title, artist, href):
        return None
    rtype = infer_release_type(raw_title + " " + display_title, href)
    tags = [rtype]
    for tg in extra_tags or []:
        t = clean_text(tg)
        if t and t not in tags and len(t) <= 20:
            tags.append(t)

    item = {
        "id": href,
        "title": display_title,
        "artist": artist,
        "url": href,
        "source": source_name,
        "published_at": published_at,
        "summary": format_release_summary(rtype, published_at),
        "image": img_url,
        "image_type": "cover" if img_url else "none",
        "release_type": rtype,
        "tags": tags[:4],
        "category": "releases",
    }

    if detail_html:
        parsed = parse_release_detail_html(detail_html, href, fallback_artist=artist, fallback_title=display_title)
        if parsed["release_details"]:
            item["release_details"] = parsed["release_details"]
            item["summary"] = format_release_summary(rtype, published_at, parsed["release_details"].get("year", ""))
        if parsed["tracklist"]:
            item["tracklist"] = parsed["tracklist"]
        if parsed["release_details"] or parsed["tracklist"]:
            item["detail_fetched"] = True
        if not item["image"] and parsed["detail_cover"]:
            item["image"] = parsed["detail_cover"]
            item["image_type"] = "cover"

    return item


def parse_hiphopa_html(html: str, base_url: str, source_name: str, limit: int = 16) -> list[dict]:
    """解析 HipHopa (WordPress) 首页文章卡片。"""
    soup = BeautifulSoup(html, "html.parser")
    items: list[dict] = []
    seen_urls: set[str] = set()

    cards = soup.select("article, .post, .type-post, .entry")
    if cards:
        for card in cards:
            a = card.select_one("h1 a[href], h2 a[href], h3 a[href], .entry-title a[href], a[rel='bookmark']")
            if not a:
                continue
            href = resolve_url(a.get("href") or "", base_url)
            if not href or href in seen_urls:
                continue
            if re.search(r"/(tag|category|author|page|feed|wp-content|wp-login|about|contact|privacy)(/|$)", href, re.I):
                continue
            raw_title = clean_text(a.get_text(" ", strip=True))
            img_url = extract_cover_image(card, base_url)
            time_el = card.find("time")
            published_at = _parse_iso_datetime(
                (time_el.get("datetime") if time_el else "") or (time_el.get_text(" ", strip=True) if time_el else "")
            )
            cat_tags = [clean_text(c.get_text(" ", strip=True)) for c in card.select("a[rel='category tag'], .cat-links a")][:2]
            item = _build_hiphopa_item(raw_title, href, source_name, published_at, img_url, extra_tags=cat_tags)
            if item:
                seen_urls.add(href)
                items.append(item)
                if len(items) >= limit:
                    return items

    for a in soup.find_all("a", href=True):
        href = resolve_url(a.get("href") or "", base_url)
        if not href or href in seen_urls:
            continue
        href = href.split("#")[0]
        if not re.search(r"/\d{4}/\d{2}/\d{2}/[^/]+/?$", href):
            continue
        raw_title = clean_text(a.get_text(" ", strip=True))
        if not raw_title or len(raw_title) < 4 or re.match(r"^(read more|continue|more|\d+ comments?)$", raw_title, re.I):
            continue
        container = a.find_parent(["article", "li", "div"])
        img_url = extract_cover_image(container, base_url)
        m_date = re.search(r"/(\d{4})/(\d{2})/(\d{2})/", href)
        published_at = f"{m_date.group(1)}-{m_date.group(2)}-{m_date.group(3)}T12:00:00+00:00" if m_date else datetime.now(timezone.utc).isoformat()
        item = _build_hiphopa_item(raw_title, href, source_name, published_at, img_url)
        if item:
            seen_urls.add(href)
            items.append(item)
            if len(items) >= limit:
                break

    return items


def fetch_hiphopa(client: httpx.Client, base_url: str, source_name: str, limit: int = 16) -> list[dict]:
    """多路抓取 HipHopa：优先 WP REST API（含正文元数据与曲目表），其次 RSS /feed/，最后回退首页 HTML 解析。"""
    base = base_url.rstrip("/")

    # 1) WordPress REST API
    wp_api = f"{base}/wp-json/wp/v2/posts?per_page={limit}&_embed=1"
    try:
        resp = client.get(wp_api, headers={"Accept": "application/json"}, timeout=15.0)
        if resp.status_code == 200 and resp.text.lstrip().startswith("["):
            posts = resp.json()
            items: list[dict] = []
            seen_urls: set[str] = set()
            for post in posts:
                if not isinstance(post, dict):
                    continue
                href = resolve_url(post.get("link") or "", base_url)
                if not href or href in seen_urls:
                    continue
                raw_title = BeautifulSoup((post.get("title") or {}).get("rendered") or "", "html.parser").get_text(" ", strip=True)
                published_at = _parse_iso_datetime(post.get("date_gmt") or post.get("date") or "")
                content_html = (post.get("content") or {}).get("rendered") or ""

                img_url = None
                embedded = post.get("_embedded") or {}
                for fm in embedded.get("wp:featuredmedia") or []:
                    cand = resolve_url((fm or {}).get("source_url") or "", base_url)
                    if cand and not JUNK_IMAGE_RE.search(cand):
                        img_url = cand
                        break
                if not img_url and content_html:
                    img_url = extract_cover_image(BeautifulSoup(content_html, "html.parser"), base_url)

                item = _build_hiphopa_item(
                    raw_title, href, source_name, published_at, img_url, detail_html=content_html
                )
                if item:
                    seen_urls.add(href)
                    items.append(item)
                    if len(items) >= limit:
                        break
            if items:
                print(f"  [OK] {source_name} (WP API): {len(items)} items")
                return items
    except Exception as e:
        print(f"  [INFO] {source_name} WP API unavailable: {e}")

    # 2) WordPress RSS /feed/
    rss_url = f"{base}/feed/"
    try:
        resp = client.get(rss_url, timeout=15.0)
        if resp.status_code == 200 and "<item" in resp.text:
            parsed = feedparser.parse(resp.text)
            items = []
            seen_urls = set()
            for entry in parsed.entries[:limit]:
                href = resolve_url(entry.get("link") or "", base_url)
                if not href or href in seen_urls:
                    continue
                raw_title = clean_text(entry.get("title") or "")
                published_at = _parse_iso_datetime(entry.get("published") or entry.get("updated") or "")
                raw_html = (
                    (entry.get("content")[0].get("value") if entry.get("content") else "")
                    or entry.get("summary")
                    or ""
                )
                img_url = None
                if entry.get("media_content"):
                    cand = resolve_url(entry.media_content[0].get("url", ""), href)
                    if cand and not JUNK_IMAGE_RE.search(cand):
                        img_url = cand
                if not img_url and raw_html:
                    img_url = extract_cover_image(BeautifulSoup(raw_html, "html.parser"), href)
                extra_tags = [t.get("term", "") for t in (entry.get("tags") or []) if isinstance(t, dict)][:2]
                item = _build_hiphopa_item(
                    raw_title, href, source_name, published_at, img_url, extra_tags=extra_tags, detail_html=raw_html
                )
                if item:
                    seen_urls.add(href)
                    items.append(item)
            if items:
                print(f"  [OK] {source_name} (RSS): {len(items)} items")
                return items
    except Exception as e:
        print(f"  [INFO] {source_name} RSS unavailable: {e}")

    # 3) HTML 首页解析
    resp = client.get(base_url, timeout=15.0)
    resp.raise_for_status()
    items = parse_hiphopa_html(resp.text, base_url, source_name, limit=limit)
    print(f"  [OK] {source_name} (HTML): {len(items)} items")
    return items


def parse_respecta(html: str, base_url: str, source_name: str, limit: int = 16) -> list[dict]:
    """专门解析 Respecta：只保留真正的发行详情页 (/<id>-<slug>.html)，过滤分类导航，并正确解析相对路径封面图。"""
    soup = BeautifulSoup(html, "html.parser")
    items = []
    seen_urls = set()

    for a in soup.find_all("a", href=True):
        href = resolve_url(a.get("href") or "", base_url)
        if not href or href in seen_urls:
            continue
        if not re.search(r"/\d+-[^/]+\.html$", href):
            continue
        if "/sng_rap/" in href:
            continue

        raw_title = clean_text(a.get_text(" ", strip=True))
        if not raw_title or len(raw_title) < 4:
            continue

        artist, display_title = split_artist_title(raw_title)
        container = a.find_parent(["article", "li", "div"])
        img_url = extract_cover_image(container, base_url)
        if not img_url and container and container.parent:
            img_url = extract_cover_image(container.parent, base_url)

        rtype = infer_release_type(display_title, href)
        tags = [rtype]
        if "/rnb/" in href:
            tags.append("R&B")

        seen_urls.add(href)
        now_iso = datetime.now(timezone.utc).isoformat()
        items.append({
            "id": href,
            "title": display_title,
            "artist": artist,
            "url": href,
            "source": source_name,
            "published_at": now_iso,
            "summary": format_release_summary(rtype, now_iso),
            "image": img_url,
            "image_type": "cover" if img_url else "none",
            "release_type": rtype,
            "tags": tags,
            "category": "releases",
        })
        if len(items) >= limit:
            break

    return items


def parse_generic_releases(html: str, base_url: str, source_name: str, limit: int = 14) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    items = []
    seen_urls = set()

    candidates = soup.select("article a[href], h2 a[href], h3 a[href], .post a[href], .release a[href]")
    for a in candidates:
        title = clean_text(a.get_text(" ", strip=True))
        href = resolve_url(a.get("href") or "", base_url)
        if not title or len(title) < 6 or not href or href in seen_urls:
            continue
        if re.search(r"/(tag|category|artist|login|register|privacy|terms|about|contact|author)(/|$)", href, re.I):
            continue

        container = a.find_parent(["article", "li", "div"])
        img_url = extract_cover_image(container, base_url)
        artist, display_title = split_artist_title(title)
        rtype = infer_release_type(display_title, href)

        seen_urls.add(href)
        now_iso = datetime.now(timezone.utc).isoformat()
        items.append({
            "id": href,
            "title": display_title,
            "artist": artist,
            "url": href,
            "source": source_name,
            "published_at": now_iso,
            "summary": format_release_summary(rtype, now_iso),
            "image": img_url,
            "image_type": "cover" if img_url else "none",
            "release_type": rtype,
            "tags": [rtype],
            "category": "releases",
        })
        if len(items) >= limit:
            break

    return items


def fetch_rss_releases(client: httpx.Client, existing_sources: set[str], limit_per_feed: int = 10) -> list[dict]:
    items = []
    for cfg in RSS_RELEASE_FALLBACKS:
        name = cfg["name"]
        if name in existing_sources:
            continue
        print(f"Fetching [releases-rss] {name} -> {cfg['url']}")
        try:
            resp = client.get(cfg["url"], timeout=12.0, follow_redirects=True)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.text)
        except Exception as e:
            print(f"  [SKIP] {name} RSS failed: {e}")
            continue

        count = 0
        for entry in parsed.entries[:limit_per_feed]:
            title = clean_text(entry.get("title") or "")
            link = (entry.get("link") or "").strip()
            if not title or not link:
                continue
            img_url = None
            if entry.get("media_content"):
                cand = resolve_url(entry.media_content[0].get("url", ""), link)
                if cand and not JUNK_IMAGE_RE.search(cand):
                    img_url = cand
            artist, display_title = split_artist_title(title)
            rtype = infer_release_type(display_title, link)
            pub_iso = _parse_iso_datetime(entry.get("published") or entry.get("updated") or "")
            items.append({
                "id": entry.get("id") or link,
                "title": display_title,
                "artist": artist,
                "url": link,
                "source": name,
                "published_at": pub_iso,
                "summary": format_release_summary(rtype, pub_iso),
                "image": img_url,
                "image_type": "cover" if img_url else "none",
                "release_type": rtype,
                "tags": [rtype],
                "category": "releases",
            })
            count += 1
        print(f"  [OK] {name} RSS: {count} items")
    return items


EDITION_NOISE_RE = re.compile(
    r"[\(\[]\s*(?:[^)\]]*?(?:deluxe|expanded|anniversary|remaster(?:ed)?|edition|version|bonus|chopped|screwed|instrumental|explicit|clean|ep|lp|mixtape|single|album|320\s*kbps|itunes|flac|(?:19|20)\d{2})[^)\]]*)\s*[\)\]]",
    re.I,
)


def _split_release_parts(item: dict) -> tuple[str, str]:
    title = clean_text(item.get("title") or "")
    artist = clean_text(item.get("artist") or "")
    for sep in (" - ", " – ", " — "):
        if sep in title:
            a, b = title.split(sep, 1)
            return a.strip() or artist, b.strip()
    if artist and title.lower().startswith(artist.lower()):
        rest = title[len(artist) :].lstrip(" -–—:")
        if rest:
            return artist, rest
    return artist, title


def _norm_artist_tokens(artist: str) -> list[str]:
    s = (artist or "").lower()
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"\b(?:feat\.?|ft\.?|featuring|with|and|presents)\b", " ", s)
    s = re.sub(r"\s+x\s+", " ", s)
    s = re.sub(r"[&,/+]", " ", s)
    s = re.sub(r"[^a-z0-9\u4e00-\u9fff\s]+", "", s)
    return [tok for tok in s.split() if tok and tok != "the"]


def _norm_album_base(album: str) -> str:
    s = (album or "").lower()
    s = EDITION_NOISE_RE.sub(" ", s)
    s = re.sub(r"\b(?:deluxe|expanded|anniversary|remastered|edition|album|mixtape|ep|single)\b", " ", s)
    s = re.sub(r"\bvol\.?\s*", "vol", s)
    s = re.sub(r"\b(?:pt\.?|part)\s*", "part", s)
    s = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", s)
    return s


def _is_duplicate_release(item_a: dict, item_b: dict) -> bool:
    """跨信源智能查重（适配 Respecta 与 HipHopa 常见的 &/x、版本后缀、标点差异）。"""
    from difflib import SequenceMatcher

    full_a = normalize_key(item_a.get("title", ""))
    full_b = normalize_key(item_b.get("title", ""))
    if full_a and full_a == full_b:
        return True

    art_a, alb_a = _split_release_parts(item_a)
    art_b, alb_b = _split_release_parts(item_b)

    base_alb_a = _norm_album_base(alb_a)
    base_alb_b = _norm_album_base(alb_b)
    if not base_alb_a or not base_alb_b or min(len(base_alb_a), len(base_alb_b)) < 3:
        return False

    toks_a = _norm_artist_tokens(art_a)
    toks_b = _norm_artist_tokens(art_b)
    art_str_a = "".join(toks_a)
    art_str_b = "".join(toks_b)

    artist_match = False
    if art_str_a and art_str_b:
        if art_str_a == art_str_b or art_str_a in art_str_b or art_str_b in art_str_a:
            artist_match = True
        elif toks_a and toks_b and (toks_a[0] == toks_b[0] or len(set(toks_a) & set(toks_b)) >= 1):
            overlap = len(set(toks_a) & set(toks_b))
            if overlap >= min(len(set(toks_a)), len(set(toks_b))):
                artist_match = True
            elif SequenceMatcher(None, art_str_a, art_str_b).ratio() >= 0.78:
                artist_match = True

    if not artist_match:
        return False

    if base_alb_a == base_alb_b:
        return True
    if min(len(base_alb_a), len(base_alb_b)) >= 6 and (base_alb_a in base_alb_b or base_alb_b in base_alb_a):
        return True
    return SequenceMatcher(None, base_alb_a, base_alb_b).ratio() >= 0.88


def _release_quality_score(item: dict) -> tuple[int, int, int, str]:
    has_details = 1 if (item.get("release_details") or item.get("tracklist")) else 0
    img_type = item.get("image_type") or ""
    img_score = 3 if (item.get("image") and img_type == "cover") else 1 if item.get("image") else 0
    has_artist = 1 if item.get("artist") else 0
    return (has_details, img_score, has_artist, item.get("published_at") or "")


def _merge_release_fields(winner: dict, loser: dict) -> dict:
    """跨源合并去重时，若败选条目已有详情/曲目列表、封面、流媒体链接或海外短评，自动补齐到胜出条目。"""
    if not winner.get("release_details") and loser.get("release_details"):
        winner["release_details"] = loser["release_details"]
    if not winner.get("tracklist") and loser.get("tracklist"):
        winner["tracklist"] = loser["tracklist"]
    if loser.get("detail_fetched") and (winner.get("release_details") or winner.get("tracklist")):
        winner["detail_fetched"] = True
    if (not winner.get("image") or winner.get("image_type") != "cover") and loser.get("image") and loser.get("image_type") == "cover":
        winner["image"] = loser["image"]
        winner["image_type"] = "cover"
    for key in (
        "spotify_url",
        "spotify_id",
        "spotify_checked",
        "spotify_api_checked",
        "netease_url",
        "netease_id",
        "netease_checked",
        "overseas_reviews_checked",
    ):
        if not winner.get(key) and loser.get(key):
            winner[key] = loser[key]
    winner_overseas = [
        r for r in (winner.get("fan_reviews") or [])
        if isinstance(r, dict) and r.get("source") != "网易云音乐"
    ]
    loser_overseas = [
        r for r in (loser.get("fan_reviews") or [])
        if isinstance(r, dict) and r.get("source") != "网易云音乐"
    ]
    if not winner_overseas and loser_overseas:
        winner["fan_reviews"] = loser_overseas
    return winner


def dedupe_releases(items: list[dict]) -> list[dict]:
    """按 URL 与跨源艺人/专辑智能查重；同一张作品只保留一条（优先保留含详情与官方封面的版本）。"""
    kept: list[dict] = []
    url_to_idx: dict[str, int] = {}
    merged_count = 0

    for item in items:
        url = item.get("url", "")
        if not url:
            continue
        if not normalize_key(item.get("title", "")):
            continue
        if is_excluded_release(item.get("title", ""), item.get("artist", ""), url):
            continue

        if url in url_to_idx:
            idx = url_to_idx[url]
            if _release_quality_score(item) > _release_quality_score(kept[idx]):
                kept[idx] = _merge_release_fields(item, kept[idx])
            else:
                kept[idx] = _merge_release_fields(kept[idx], item)
            continue

        dup_idx = None
        for idx, existing in enumerate(kept):
            if _is_duplicate_release(existing, item):
                dup_idx = idx
                break

        if dup_idx is None:
            url_to_idx[url] = len(kept)
            kept.append(item)
        else:
            merged_count += 1
            if _release_quality_score(item) > _release_quality_score(kept[dup_idx]):
                kept[dup_idx] = _merge_release_fields(item, kept[dup_idx])
                url_to_idx[url] = dup_idx
            else:
                kept[dup_idx] = _merge_release_fields(kept[dup_idx], item)

    if merged_count:
        print(f"  [Dedupe] 合并 {merged_count} 条跨源重复新音乐")

    kept.sort(key=lambda x: x.get("published_at", ""), reverse=True)
    return kept[:MAX_SAVED_RELEASES] if MAX_SAVED_RELEASES else kept


def enrich_release_details_and_covers(client: httpx.Client, items: list[dict]) -> None:
    """抓取发行详情元数据/曲目列表，清理曲目后缀，刷新年份副标题，优先补全真实专辑封面与国外乐迷短评。"""
    detail_fetched_count = 0
    cover_upgraded_count = 0
    overseas_reviews_count = 0
    overseas_lookups = 0
    max_overseas_lookups = 50

    for item in items:
        detail_cover = None
        url = item.get("url") or ""
        source = item.get("source") or ""
        artist, album = _split_release_parts(item)

        # 1) 抓取 Respecta / HipHopa 详情页元数据与曲目列表（若缺失封面也强制回原页补抓原文封面）
        need_detail = not item.get("detail_fetched") and not item.get("release_details")
        need_source_cover = (not item.get("image")) or (item.get("image_type") != "cover")
        if (need_detail or need_source_cover) and url and source in ("Respecta", "HipHopa"):
            try:
                resp = client.get(url, timeout=12.0)
                if resp.status_code == 200 and resp.text:
                    parsed = parse_release_detail_html(
                        resp.text, url, fallback_artist=artist, fallback_title=item.get("title") or ""
                    )
                    if need_detail:
                        if parsed["release_details"]:
                            item["release_details"] = parsed["release_details"]
                        if parsed["tracklist"]:
                            item["tracklist"] = parsed["tracklist"]
                        if parsed["published_at"] and source == "Respecta":
                            item["published_at"] = parsed["published_at"]
                        item["detail_fetched"] = True
                        detail_fetched_count += 1
                    if parsed["detail_cover"]:
                        detail_cover = parsed["detail_cover"]
            except Exception as e:
                print(f"  [Detail-Skip] {source} {url}: {e}")

        # 2) 清理曲目列表中的 Explicit / Clean / mp3 等后缀，并按详情页发行年份刷新卡片副标题
        for trk in item.get("tracklist") or []:
            if isinstance(trk, dict) and trk.get("type") == "track" and trk.get("text"):
                trk["text"] = clean_track_title(trk["text"])

        rd = item.get("release_details") if isinstance(item.get("release_details"), dict) else {}
        item["summary"] = format_release_summary(
            item.get("release_type") or "Album",
            item.get("published_at") or "",
            rd.get("year", ""),
        )

        # 3) 尝试补全 Spotify / 网易云音乐精确专辑链接与 ID（未匹配则不展示）
        has_spotify_creds = bool(os.getenv("SPOTIFY_CLIENT_ID", "").strip() and os.getenv("SPOTIFY_CLIENT_SECRET", "").strip())
        sp_flag = "spotify_api_checked" if has_spotify_creds else "spotify_checked"
        if not item.get("spotify_id") and not item.get(sp_flag):
            sp_url, sp_id = find_spotify_album(client, artist, album)
            if sp_url and sp_id:
                item["spotify_url"] = sp_url
                item["spotify_id"] = sp_id
            item["spotify_checked"] = True
            if has_spotify_creds:
                item["spotify_api_checked"] = True

        # 4) 优先通过 Discogs / iTunes / Deezer / CAA / Spotify 匹配真实高清专辑封面，未匹配则抓取原文封面兜底
        prev_img = item.get("image")
        prev_type = item.get("image_type") or "none"
        if not (prev_img and prev_type == "cover" and item.get("cover_checked")):
            img_url, img_type = enrich_release_image(
                client,
                artist,
                album,
                existing_image=prev_img,
                existing_image_type=prev_type,
                fallback_cover=detail_cover,
                spotify_id=item.get("spotify_id"),
            )
            if img_url and (img_url != prev_img or img_type != prev_type):
                item["image"] = img_url
                item["image_type"] = img_type
                cover_upgraded_count += 1
            if item.get("image") and item.get("image_type") == "cover":
                item["cover_checked"] = True

        if not item.get("netease_url") and not item.get("netease_checked"):
            ne_url, ne_id = find_netease_album(client, artist, album)
            if ne_url and ne_id:
                item["netease_url"] = ne_url
                item["netease_id"] = ne_id
            item["netease_checked"] = True

        # 5) 清理旧评分字段与网易云音乐评论，改抓国外乐迷高质量短评（YouTube + CritiqueBrainz 兜底）
        item.pop("community_rating", None)
        item.pop("rating_checked", None)

        raw_reviews = item.get("fan_reviews") or []
        has_netease_rev = any(
            isinstance(r, dict) and r.get("source") == "网易云音乐" for r in raw_reviews
        )
        if not item.get("overseas_reviews_checked") or has_netease_rev:
            filtered_overseas = [
                r for r in raw_reviews
                if isinstance(r, dict) and r.get("source") != "网易云音乐"
            ]
            if filtered_overseas:
                item["fan_reviews"] = filtered_overseas
            else:
                item.pop("fan_reviews", None)
            item.pop("fan_reviews_checked", None)

        if (
            not item.get("fan_reviews")
            and not item.get("overseas_reviews_checked")
            and overseas_lookups < max_overseas_lookups
        ):
            overseas_lookups += 1
            comments, checked_ok = find_overseas_album_comments(client, artist, album, limit=4)
            if comments:
                item["fan_reviews"] = comments
                overseas_reviews_count += 1
            if checked_ok:
                item["overseas_reviews_checked"] = True

    if detail_fetched_count:
        print(f"  [Details] 已抓取 {detail_fetched_count} 条音乐分享的发行信息与曲目列表")
    if cover_upgraded_count:
        print(f"  [Media] 已为 {cover_upgraded_count} 条音乐分享补全/升级真实专辑封面")
    if overseas_lookups:
        print(f"  [Reviews] 已检索 {overseas_lookups} 张专辑，成功匹配 {overseas_reviews_count} 张专辑的国外乐迷短评")


def main():
    all_items = []
    with httpx.Client(headers=HEADERS, follow_redirects=True) as client:
        for src in SOURCES:
            print(f"Fetching [releases] {src['name']} -> {src['url']}")
            try:
                parser_kind = src.get("parser", "generic")
                if parser_kind == "hiphopa":
                    parsed = fetch_hiphopa(client, src["url"], src["name"])
                else:
                    resp = client.get(src["url"], timeout=12.0)
                    resp.raise_for_status()
                    if parser_kind == "respecta":
                        parsed = parse_respecta(resp.text, src["url"], src["name"])
                    else:
                        parsed = parse_generic_releases(resp.text, src["url"], src["name"])
                    print(f"  [OK] {src['name']}: {len(parsed)} items")
                all_items.extend(parsed)
            except Exception as e:
                print(f"  [SKIP] {src['name']} failed: {e}")

        have_sources = {it["source"] for it in all_items}
        all_items.extend(fetch_rss_releases(client, have_sources))

        out_path = DATA_DIR / "releases.json"
        if not all_items and out_path.exists():
            print("  [WARN] 本次未抓取到新音乐条目，保留历史数据")
            return

        # 合并历史有效条目（排除已下线的旧信源与推广合辑，保留已抓取的详情/翻译缓存）
        if out_path.exists():
            try:
                old = json.loads(out_path.read_text(encoding="utf-8"))
                if isinstance(old, list):
                    all_items.extend(
                        it for it in old
                        if isinstance(it, dict)
                        and it.get("source") not in REMOVED_SOURCES
                        and not is_excluded_release(it.get("title", ""), it.get("artist", ""), it.get("url", ""))
                    )
            except Exception:
                pass

        deduped = dedupe_releases(all_items)
        enrich_release_details_and_covers(client, deduped)
        deduped.sort(key=lambda x: x.get("published_at", ""), reverse=True)

    translate_items(deduped, cache_path=out_path)

    out_path.write_text(json.dumps(deduped, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=> Saved {len(deduped)} items to {out_path}")


if __name__ == "__main__":
    main()

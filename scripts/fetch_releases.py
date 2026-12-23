import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import feedparser
import httpx
from bs4 import BeautifulSoup

from media_finder import enrich_release_image
from translator import translate_items

DATA_DIR = Path("data")
DATA_DIR.mkdir(exist_ok=True)

MAX_SAVED_RELEASES = 60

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

RSS_RELEASE_FALLBACKS = [
    {"name": "HotNewHipHop New", "url": "https://www.hotnewhiphop.com/rss/mixtapes.xml"},
    {"name": "HotNewHipHop New", "url": "https://www.hotnewhiphop.com/rss/songs.xml"},
]

JUNK_IMAGE_RE = re.compile(
    r"(\.svg(\?|$)|logo|avatar|icon|sprite|pixel|1x1|spacer|placeholder|badge|button)",
    re.I,
)


def normalize_key(text: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", (text or "").lower())


def clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip()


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
        return datetime.now(timezone.utc).isoformat()


def _clean_hiphopa_title(raw_title: str) -> str:
    """清理 HipHopa 标题末尾常见年份/音质标签（如 [2026]、(320 kbps)、[Album]）。"""
    t = clean_text(raw_title)
    t = re.sub(r"\s*[\[\(]\s*(?:19|20)\d{2}\s*[\]\)]\s*$", "", t)
    t = re.sub(r"\s*[\[\(]\s*(?:320\s*kbps|mp3|flac|itunes|lossless)\s*[\]\)]\s*$", "", t, flags=re.I)
    return t.strip()


def _build_hiphopa_item(
    raw_title: str,
    href: str,
    source_name: str,
    published_at: str,
    img_url: Optional[str],
    extra_tags: Optional[list[str]] = None,
) -> Optional[dict]:
    cleaned_title = _clean_hiphopa_title(raw_title)
    if not cleaned_title or len(cleaned_title) < 4 or not href:
        return None
    artist, display_title = split_artist_title(cleaned_title)
    rtype = infer_release_type(raw_title + " " + display_title, href)
    tags = [rtype]
    for tg in extra_tags or []:
        t = clean_text(tg)
        if t and t not in tags and len(t) <= 20:
            tags.append(t)
    return {
        "id": href,
        "title": display_title,
        "artist": artist,
        "url": href,
        "source": source_name,
        "published_at": published_at,
        "summary": f"{rtype} · 新发行收录（{source_name}）",
        "image": img_url,
        "image_type": "cover" if img_url else "none",
        "release_type": rtype,
        "tags": tags[:4],
        "category": "releases",
    }


def parse_hiphopa_html(html: str, base_url: str, source_name: str, limit: int = 16) -> list[dict]:
    """解析 HipHopa (WordPress) 首页文章卡片。"""
    soup = BeautifulSoup(html, "html.parser")
    items: list[dict] = []
    seen_urls: set[str] = set()

    # 优先扫描标准 WordPress 文章节点，再回退到标题链接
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

    # 兜底：直接匹配 WordPress 日期型详情链接 /YYYY/MM/DD/slug/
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
    """多路抓取 HipHopa：优先 WP REST API，其次 RSS /feed/，最后回退首页 HTML 解析。"""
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

                img_url = None
                embedded = post.get("_embedded") or {}
                for fm in embedded.get("wp:featuredmedia") or []:
                    cand = resolve_url((fm or {}).get("source_url") or "", base_url)
                    if cand and not JUNK_IMAGE_RE.search(cand):
                        img_url = cand
                        break
                if not img_url:
                    content_html = (post.get("content") or {}).get("rendered") or ""
                    img_url = extract_cover_image(BeautifulSoup(content_html, "html.parser"), base_url)

                item = _build_hiphopa_item(raw_title, href, source_name, published_at, img_url)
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
                img_url = None
                if entry.get("media_content"):
                    cand = resolve_url(entry.media_content[0].get("url", ""), href)
                    if cand and not JUNK_IMAGE_RE.search(cand):
                        img_url = cand
                if not img_url:
                    raw_html = (
                        (entry.get("content")[0].get("value") if entry.get("content") else "")
                        or entry.get("summary")
                        or ""
                    )
                    img_url = extract_cover_image(BeautifulSoup(raw_html, "html.parser"), href)
                extra_tags = [t.get("term", "") for t in (entry.get("tags") or []) if isinstance(t, dict)][:2]
                item = _build_hiphopa_item(raw_title, href, source_name, published_at, img_url, extra_tags=extra_tags)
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
        # 只接收真实发行条目页，排除 /albums/、/audio/lossless/、/audio/sng_rap/ 等分类入口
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
        items.append({
            "id": href,
            "title": display_title,
            "artist": artist,
            "url": href,
            "source": source_name,
            "published_at": datetime.now(timezone.utc).isoformat(),
            "summary": f"{rtype} · 新发行收录（{source_name}）",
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
        items.append({
            "id": href,
            "title": display_title,
            "artist": artist,
            "url": href,
            "source": source_name,
            "published_at": datetime.now(timezone.utc).isoformat(),
            "summary": f"{rtype} · 来源：{source_name}",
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
            items.append({
                "id": entry.get("id") or link,
                "title": display_title,
                "artist": artist,
                "url": link,
                "source": name,
                "published_at": datetime.now(timezone.utc).isoformat(),
                "summary": f"{rtype} · 来源：{name}",
                "image": img_url,
                "image_type": "cover" if img_url else "none",
                "release_type": rtype,
                "tags": [rtype],
                "category": "releases",
            })
            count += 1
        print(f"  [OK] {name} RSS: {count} items")
    return items


def dedupe_releases(items: list[dict]) -> list[dict]:
    """按 URL 与标准化标题双重去重；同一张专辑优先保留带封面的版本。"""
    by_title: dict[str, dict] = {}
    seen_urls = set()

    for item in items:
        url = item.get("url", "")
        if not url or url in seen_urls:
            continue
        seen_urls.add(url)

        tkey = normalize_key(item.get("title", ""))
        if not tkey:
            continue
        prev = by_title.get(tkey)
        if prev is None:
            by_title[tkey] = item
        elif not prev.get("image") and item.get("image"):
            by_title[tkey] = item

    result = list(by_title.values())
    result.sort(key=lambda x: x.get("published_at", ""), reverse=True)
    return result[:MAX_SAVED_RELEASES]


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

        # 合并历史有效条目（排除已下线的旧信源，如 Drop-Watch）
        if out_path.exists():
            try:
                old = json.loads(out_path.read_text(encoding="utf-8"))
                if isinstance(old, list):
                    all_items.extend(
                        it for it in old
                        if isinstance(it, dict) and it.get("source") not in REMOVED_SOURCES
                    )
            except Exception:
                pass

        deduped = dedupe_releases(all_items)

        # 对缺少封面的发行：依次搜索官方专辑封面 -> 音乐人真实照片替代（绝不虚构图片）
        enriched_count = 0
        for item in deduped:
            if item.get("image"):
                item.setdefault("image_type", "cover")
                continue
            artist = item.get("artist") or ""
            album = item.get("title") or ""
            if artist and album.lower().startswith(artist.lower() + " - "):
                album = album[len(artist) + 3 :].strip()
            img_url, img_type = enrich_release_image(client, artist, album, item.get("image"))
            if img_url:
                item["image"] = img_url
                item["image_type"] = img_type
                enriched_count += 1
        if enriched_count:
            print(f"  [Media] 已为 {enriched_count} 条新音乐补全真实封面/音乐人照片")

    translate_items(deduped, cache_path=out_path)

    out_path.write_text(json.dumps(deduped, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=> Saved {len(deduped)} items to {out_path}")


if __name__ == "__main__":
    main()

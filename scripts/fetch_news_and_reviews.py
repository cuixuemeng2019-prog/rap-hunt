import json
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Optional

import feedparser
import httpx
from bs4 import BeautifulSoup

from translator import translate_items

DATA_DIR = Path("data")
DATA_DIR.mkdir(exist_ok=True)

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}

NEWS_FEEDS = [
    {"name": "Rolling Stone", "url": "https://www.rollingstone.com/music/music-news/feed/"},
    {"name": "Uproxx", "url": "https://uproxx.com/music/feed/"},
]

# 404 的 RSS 源改为直接解析网页列表
NEWS_HTML_SOURCES = [
    {"name": "HotNewHipHop", "url": "https://www.hotnewhiphop.com/news"},
    {"name": "Revolt", "url": "https://www.revolt.tv/news"},
]

REVIEW_FEEDS = [
    {"name": "Pitchfork", "url": "https://pitchfork.com/feed/feed-album-reviews/rss"},
    {"name": "Rolling Stone", "url": "https://www.rollingstone.com/music/music-album-reviews/feed/"},
    {"name": "Shatter The Standards", "url": "https://www.shatterthestandards.com/feed"},
]


def normalize_time(entry) -> str:
    raw = entry.get("published") or entry.get("updated")
    if raw:
        try:
            dt = parsedate_to_datetime(raw)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc).isoformat()
        except Exception:
            pass
    return datetime.now(timezone.utc).isoformat()


def clean_html(text: str, max_len: int = 220) -> str:
    if not text:
        return ""
    plain = BeautifulSoup(text, "html.parser").get_text(" ", strip=True)
    plain = re.sub(r"\s+", " ", plain).strip()
    return plain[:max_len] + ("..." if len(plain) > max_len else "")


def extract_image_from_entry(entry) -> Optional[str]:
    if entry.get("media_content"):
        for m in entry.media_content:
            url = m.get("url")
            if url and url.startswith("http"):
                return url
    if entry.get("media_thumbnail"):
        for m in entry.media_thumbnail:
            url = m.get("url")
            if url and url.startswith("http"):
                return url
    if entry.get("enclosures"):
        for enc in entry.enclosures:
            if enc.get("type", "").startswith("image/") and enc.get("href"):
                return enc["href"]
    html_blob = ""
    if entry.get("content"):
        html_blob = entry.content[0].get("value", "")
    elif entry.get("summary"):
        html_blob = entry.get("summary", "")
    if html_blob:
        soup = BeautifulSoup(html_blob, "html.parser")
        img = soup.find("img", src=True)
        if img and img["src"].startswith("http"):
            return img["src"]
    return None


def extract_rating_hint(text: str) -> Optional[float]:
    match = re.search(r"\b([0-9](?:\.\d{1,2})?|10(?:\.0)?)\s*/\s*10\b", text)
    if match:
        val = float(match.group(1))
        if 0 <= val <= 10:
            return val
    return None


def fetch_feed_group(
    client: httpx.Client,
    feeds: list[dict],
    category: str,
    limit_per_source: int = 8,
) -> list[dict]:
    results = []
    for feed_cfg in feeds:
        source_name = feed_cfg["name"]
        feed_url = feed_cfg["url"]
        print(f"Fetching [{category}] {source_name} -> {feed_url}")
        try:
            resp = client.get(feed_url, timeout=12.0, follow_redirects=True)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.text)
        except Exception as e:
            print(f"  [SKIP] {source_name} failed: {e}")
            continue

        count = 0
        for entry in parsed.entries:
            if count >= limit_per_source:
                break
            title = (entry.get("title") or "").strip()
            link = (entry.get("link") or "").strip()
            if not title or not link:
                continue
            if source_name == "Shatter The Standards":
                tags_text = " ".join(t.get("term", "") for t in entry.get("tags", [])).lower()
                if "review" not in tags_text and "album" not in title.lower() and "review" not in title.lower():
                    continue
            summary = clean_html(entry.get("summary") or entry.get("description") or "")
            image_url = extract_image_from_entry(entry)
            item = {
                "id": entry.get("id") or link,
                "title": title,
                "url": link,
                "source": source_name,
                "published_at": normalize_time(entry),
                "summary": summary,
                "image": image_url,
                "category": category,
            }
            if category == "review":
                item["rating"] = extract_rating_hint(f"{title} {summary}")
            results.append(item)
            count += 1
        print(f"  [OK] {source_name}: {count} items")
    return results


def fetch_html_news(
    client: httpx.Client,
    sources: list[dict],
    limit_per_source: int = 8,
) -> list[dict]:
    """针对 RSS 失效站点的网页解析兜底（修复 HotNewHipHop / Revolt 404）"""
    results = []
    for src in sources:
        name = src["name"]
        url = src["url"]
        print(f"Fetching [news-html] {name} -> {url}")
        try:
            resp = client.get(url, timeout=12.0, follow_redirects=True)
            resp.raise_for_status()
            soup = BeautifulSoup(resp.text, "html.parser")
        except Exception as e:
            print(f"  [SKIP] {name} failed: {e}")
            continue

        seen_links = set()
        count = 0
        for a in soup.select("article a[href], h2 a[href], h3 a[href]"):
            if count >= limit_per_source:
                break
            title = clean_html(a.get_text(" ", strip=True), max_len=140)
            href = (a.get("href") or "").strip()
            if not title or len(title) < 12 or not href:
                continue
            if href.startswith("/"):
                href = str(httpx.URL(url).join(href))
            if not href.startswith("http") or href in seen_links:
                continue
            if re.search(r"/(tag|category|author|login|about|contact|privacy|terms)(/|$)", href, re.I):
                continue

            container = a.find_parent(["article", "div", "li"])
            img_url = None
            if container:
                img = container.find("img", src=True)
                if img:
                    raw_src = (img.get("data-src") or img.get("src") or "").strip()
                    if raw_src.startswith("//"):
                        raw_src = "https:" + raw_src
                    if raw_src.startswith("http") and not re.search(r"(logo|avatar|icon|sprite)", raw_src, re.I):
                        img_url = raw_src

            seen_links.add(href)
            results.append({
                "id": href,
                "title": title,
                "url": href,
                "source": name,
                "published_at": datetime.now(timezone.utc).isoformat(),
                "summary": "",
                "image": img_url,
                "category": "news",
            })
            count += 1
        print(f"  [OK] {name}: {count} items")
    return results


def dedupe_sort_translate(filename: str, items: list[dict]) -> None:
    seen = set()
    unique_items = []
    for item in items:
        if item["url"] in seen:
            continue
        seen.add(item["url"])
        unique_items.append(item)
    unique_items.sort(key=lambda x: x["published_at"], reverse=True)

    translate_items(unique_items)

    out_path = DATA_DIR / filename
    out_path.write_text(json.dumps(unique_items, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=> Saved {len(unique_items)} items to {out_path}\n")


def main():
    with httpx.Client(headers=HEADERS) as client:
        news_items = fetch_feed_group(client, NEWS_FEEDS, category="news", limit_per_source=8)
        news_items.extend(fetch_html_news(client, NEWS_HTML_SOURCES, limit_per_source=8))
        dedupe_sort_translate("news.json", news_items)

        review_items = fetch_feed_group(client, REVIEW_FEEDS, category="review", limit_per_source=8)
        dedupe_sort_translate("reviews.json", review_items)


if __name__ == "__main__":
    main()

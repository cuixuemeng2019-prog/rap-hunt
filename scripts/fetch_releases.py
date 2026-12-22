import json
import re
from datetime import datetime, timezone
from pathlib import Path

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

SOURCES = [
    {"name": "Drop-Watch", "url": "https://drop-watch.com/"},
    {"name": "HotNewHipHop New", "url": "https://www.hotnewhiphop.com/new"},
    {"name": "Respecta", "url": "https://respecta.is/"},
]


def normalize_key(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", text.lower())


def clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip()


def parse_releases(html: str, base_url: str, source_name: str, limit: int = 12) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    items = []
    seen_urls = set()

    candidates = soup.select("article a[href], h2 a[href], h3 a[href], .post a[href], .release a[href]")
    if not candidates:
        candidates = soup.find_all("a", href=True)

    for a in candidates:
        title = clean_text(a.get_text(" ", strip=True))
        href = (a.get("href") or "").strip()
        if not title or len(title) < 4 or not href:
            continue
        if href.startswith("/"):
            href = str(httpx.URL(base_url).join(href))
        if not href.startswith("http") or href in seen_urls:
            continue
        if re.search(r"/(tag|category|login|register|privacy|terms|about|contact)(/|$)", href, re.I):
            continue

        container = a.find_parent(["article", "li", "div"])
        img_url = None
        if container:
            img = container.find("img", src=True)
            if img:
                src = (img.get("data-src") or img.get("src") or "").strip()
                if src.startswith("//"):
                    src = "https:" + src
                if src.startswith("http") and not re.search(r"(logo|avatar|icon|sprite)", src, re.I):
                    img_url = src

        seen_urls.add(href)
        items.append({
            "id": href,
            "title": title,
            "url": href,
            "source": source_name,
            "published_at": datetime.now(timezone.utc).isoformat(),
            "summary": f"来源：{source_name}",
            "image": img_url,
            "image_type": "cover" if img_url else "none",
            "category": "releases",
        })
        if len(items) >= limit:
            break

    return items


def main():
    all_items = []
    with httpx.Client(headers=HEADERS, follow_redirects=True) as client:
        for src in SOURCES:
            print(f"Fetching [releases] {src['name']} -> {src['url']}")
            try:
                resp = client.get(src["url"], timeout=12.0)
                resp.raise_for_status()
                parsed = parse_releases(resp.text, src["url"], src["name"], limit=12)
                print(f"  [OK] {src['name']}: {len(parsed)} items")
                all_items.extend(parsed)
            except Exception as e:
                print(f"  [SKIP] {src['name']} failed: {e}")

    deduped = []
    seen = set()
    for item in all_items:
        key = item["url"] or normalize_key(item["title"])
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)

    translate_items(deduped)

    out_path = DATA_DIR / "releases.json"
    out_path.write_text(json.dumps(deduped, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=> Saved {len(deduped)} items to {out_path}")


if __name__ == "__main__":
    main()

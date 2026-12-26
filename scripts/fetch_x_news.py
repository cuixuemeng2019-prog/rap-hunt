"""抓取 X (Twitter) 关注的说唱音乐博主动态（零 API 费用 FxTwitter RSS 为主，兼容 RSSHub 与官方 API）。

路线 1（默认，零服务器、零 API Key、零费用）：
1. 读取 config/x_accounts.json 中的 handles（纯说唱/音乐博主）和 mixed_handles（综合博主，自动过滤说唱内容）。
2. 通过免费 FxTwitter RSS（https://fxtwitter.com/{handle}/feed.xml，失败回退 feed.atom.xml）拉取最新推文。
3. 自动调用免费公开接口 https://api.fxtwitter.com/{handle}/status/{id} 补全完整正文、引用推文、长文 Article 段落以及全部高清原图（绝不虚构配图）。
4. 统一规范来源网址为 https://x.com/{handle}/status/{id}。

同时保留路线 2（自建 RSSHub：/twitter/list/{id}、/twitter/home_latest）与官方 X API v2 兼容入口。
"""

import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Callable, Optional

import feedparser
import httpx
from bs4 import BeautifulSoup

CONFIG_PATH = Path("config/x_accounts.json")
X_API_BASE = "https://api.x.com/2"
FX_API_BASE = "https://api.fxtwitter.com"
JUSTONEAPI_BASE = "https://api.justoneapi.com"

FilterFn = Callable[[str, str, str, Optional[list[str]], Optional[list[dict]]], bool]


def load_x_config() -> dict:
    defaults = {
        "use_fxtwitter_fallback": True,
        "enrich_via_fxtwitter_api": True,
        "include_home_timeline": False,
        "filter_hiphop_for_handles": False,
        "filter_hiphop_for_lists": True,
        "list_ids": [],
        "handles": [],
        "mixed_handles": [],
        "rss_feeds": [],
        "max_tweets_per_handle": 5,
        "max_tweets_per_list": 25,
        "max_following_tweets": 30,
    }
    if not CONFIG_PATH.exists():
        return defaults
    try:
        loaded = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        if isinstance(loaded, dict):
            defaults.update(loaded)
        return defaults
    except Exception as e:
        print(f"  [X] 读取 {CONFIG_PATH} 失败: {e}")
        return defaults


def _clean_tweet_text(text: str) -> str:
    cleaned = re.sub(
        r"(?:Details|Read more|Full story|Watch|Listen|详情|全文|原文)\s*[:：]?\s*https?://\S*",
        "",
        text or "",
        flags=re.I,
    )
    cleaned = re.sub(
        r"https?://(?:t\.co|buff\.ly|bit\.ly|dlvr\.it|tinyurl\.com|ow\.ly|ift\.tt)\S*",
        "",
        cleaned,
        flags=re.I,
    )
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _canonical_x_url(url: str) -> str:
    """将 fxtwitter / fixupx / vxtwitter / twitter.com 链接统一规范为 https://x.com/..."""
    u = (url or "").strip()
    u = re.sub(
        r"^https?://(?:www\.)?(?:fxtwitter|fixupx|vxtwitter|twitter|xcancel|nitter\.[^/]+)\.com/",
        "https://x.com/",
        u,
        flags=re.I,
    )
    return u


def _parse_status_parts(url: str) -> tuple[str, str]:
    m = re.search(r"https?://x\.com/([A-Za-z0-9_]{1,20})/status/(\d+)", url, re.I)
    if m:
        return m.group(1), m.group(2)
    return "", ""


def _extract_handle_from_url(url: str, fallback: str = "X博主") -> str:
    handle, _ = _parse_status_parts(url)
    if handle:
        return f"@{handle}"
    return fallback if fallback.startswith("@") or fallback == "X博主" else f"@{fallback}"


def _make_title_from_tweet(handle: str, text: str) -> str:
    base = _clean_tweet_text(text)
    base = re.sub(r"^(?:RT\s+)?@[A-Za-z0-9_]+:\s*", "", base).strip()
    if len(base) <= 95:
        return base or f"{handle} 发布新动态"
    m = re.match(r"^(.{28,95}?[.!?。！？])", base)
    if m:
        return m.group(1).strip()
    return base[:92].rstrip() + "..."


def _extract_rss_images(entry, soup: BeautifulSoup) -> list[str]:
    images: list[str] = []
    seen = set()

    def _add(src: str):
        u = (src or "").strip()
        if not u.startswith("http") or u in seen:
            return
        if re.search(r"(emoji|twemoji|profile_images|avatar|icon|1x1|pixel)", u, re.I):
            return
        seen.add(u)
        images.append(u)

    for m in entry.get("media_content") or []:
        _add(m.get("url", ""))
    for enc in entry.get("enclosures") or []:
        if (enc.get("type") or "").startswith("image/"):
            _add(enc.get("href", ""))
    for img in soup.find_all("img", src=True):
        _add(img.get("src", ""))

    return images


def enrich_tweet_via_fxtwitter_api(client: httpx.Client, item: dict) -> dict:
    """调用免费公开接口 api.fxtwitter.com/{user}/status/{id} 补全完整推文、引用推文、长文与高清多图。"""
    handle, status_id = _parse_status_parts(item.get("url", ""))
    if not handle or not status_id:
        return item

    api_url = f"{FX_API_BASE}/{handle}/status/{status_id}"
    try:
        resp = client.get(api_url, timeout=10.0, follow_redirects=True)
        if resp.status_code != 200:
            return item
        payload = resp.json()
        tw = payload.get("tweet")
        if not isinstance(tw, dict):
            return item
    except Exception:
        return item

    blocks: list[dict] = []
    images: list[str] = []
    seen_imgs = set()

    def _add_img(url: str, alt: str = "", media_kind: str = "photo"):
        u = (url or "").strip()
        if u.startswith("http") and u not in seen_imgs:
            seen_imgs.add(u)
            images.append(u)
            blocks.append({"type": "image", "url": u, "alt": alt, "media_kind": media_kind})

    # 1) 完整推文正文（或 X 长文 Article）
    article = tw.get("article")
    if isinstance(article, dict) and article.get("title"):
        art_title = _clean_tweet_text(article.get("title", ""))
        if art_title:
            item["title"] = art_title
        cover_url = ((article.get("cover_media") or {}).get("media_info") or {}).get("original_img_url")
        if cover_url:
            _add_img(cover_url, alt=art_title, media_kind="photo")
        raw_blocks = ((article.get("content") or {}).get("blocks")) or []
        for ab in raw_blocks:
            txt = _clean_tweet_text(ab.get("text", ""))
            if len(txt) >= 12:
                btype = "heading" if str(ab.get("type", "")).startswith("header") else "text"
                blocks.append({"type": btype, "content": txt})
    else:
        full_text = _clean_tweet_text(tw.get("text") or "")
        if full_text:
            for para in [p.strip() for p in re.split(r"\n{2,}", tw.get("text") or "") if p.strip()]:
                clean_p = _clean_tweet_text(para)
                if clean_p:
                    blocks.append({"type": "text", "content": clean_p})
            if not blocks:
                blocks.append({"type": "text", "content": full_text})
            item["title"] = _make_title_from_tweet(f"@{handle}", full_text)
            item["summary"] = full_text[:220]

    # 2) 原推全部高清媒体图（photos / videos 封面）
    media = tw.get("media") or {}
    for ph in media.get("photos") or []:
        _add_img(ph.get("url", ""), alt=ph.get("altText") or f"@{handle} 推文配图", media_kind="photo")
    for vid in media.get("videos") or []:
        _add_img(vid.get("thumbnail_url", ""), alt=f"@{handle} 视频封面", media_kind="video")

    # 3) 引用推文（Quote Tweet）上下文
    quote = tw.get("quote")
    if isinstance(quote, dict):
        q_author_obj = quote.get("author") or {}
        q_author = q_author_obj.get("screen_name") or ""
        q_text = _clean_tweet_text(quote.get("text") or "")
        q_images: list[str] = []
        for ph in (quote.get("media") or {}).get("photos") or []:
            if ph.get("url"):
                q_images.append(ph.get("url"))
        for vid in (quote.get("media") or {}).get("videos") or []:
            if vid.get("thumbnail_url"):
                q_images.append(vid.get("thumbnail_url"))
        if q_text or q_images:
            item["quote"] = {
                "author_name": str(q_author_obj.get("name") or q_author).strip(),
                "handle": f"@{q_author}" if q_author else "",
                "avatar": str(q_author_obj.get("avatar_url") or "").strip(),
                "text": q_text,
                "url": _canonical_x_url(quote.get("url") or ""),
                "images": q_images[:4],
            }
        if q_text:
            prefix = f"引用 @{q_author}：" if q_author else "引用推文："
            blocks.append({"type": "text", "content": f"{prefix}{q_text}"})
        for img_url in q_images:
            _add_img(img_url, alt=f"@{q_author or handle} 引用推文配图", media_kind="photo")

    if blocks:
        item["content_blocks"] = blocks
    if images:
        item["image"] = images[0]
        item["image_type"] = "article"

    author_obj = tw.get("author") or {}
    if author_obj.get("name"):
        item["author_name"] = str(author_obj["name"]).strip()
    if author_obj.get("avatar_url"):
        item["author_avatar"] = str(author_obj["avatar_url"]).strip()
    if tw.get("likes") is not None:
        item["likes"] = int(tw.get("likes") or 0)
    if tw.get("retweets") is not None:
        item["retweets"] = int(tw.get("retweets") or 0)
    if tw.get("replies") is not None:
        item["replies"] = int(tw.get("replies") or 0)
    if tw.get("likes") is not None or tw.get("retweets") is not None:
        item["engagement"] = int(tw.get("likes") or 0) + int(tw.get("retweets") or 0) * 2

    return item


def _parse_rss_feed(
    client: httpx.Client,
    label: str,
    feed_url: str,
    limit: int,
    apply_hiphop_filter: bool = False,
    hiphop_filter: Optional[FilterFn] = None,
    enrich_fx_api: bool = False,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> list[dict]:
    print(f"Fetching [X-rss] {label} -> {feed_url}")
    try:
        resp = client.get(feed_url, timeout=14.0, follow_redirects=True)
        resp.raise_for_status()
        parsed = feedparser.parse(resp.text)
    except Exception as e:
        print(f"  [SKIP] X RSS {label} failed: {e}")
        return []

    items: list[dict] = []
    filtered_out = 0
    filtered_excluded = 0
    seen_urls = set()

    for entry in parsed.entries:
        if len(items) >= limit:
            break
        raw_link = (entry.get("link") or "").strip()
        link = _canonical_x_url(raw_link)
        if not link or link in seen_urls:
            continue

        raw_html = (
            (entry.get("content")[0].get("value") if entry.get("content") else "")
            or entry.get("summary")
            or entry.get("description")
            or entry.get("title")
            or ""
        )
        raw_title = (entry.get("title") or "").strip()
        if raw_title.startswith("RT @") or raw_title.startswith("RT by @"):
            continue
        soup = BeautifulSoup(raw_html, "html.parser")
        text = _clean_tweet_text(soup.get_text(" ", strip=True))
        if text.startswith("RT @"):
            continue
        if len(text) < 16:
            continue
        if text.startswith("@") and len(text) < 80:
            continue

        source_label = _extract_handle_from_url(link, fallback=label)
        if label.startswith("@") and source_label.lstrip("@").lower() != label.lstrip("@").lower():
            continue
        title = _make_title_from_tweet(source_label, text)
        images = _extract_rss_images(entry, soup)

        blocks: list[dict] = [{"type": "text", "content": text}]
        for img_url in images:
            blocks.append({"type": "image", "url": img_url, "alt": f"{source_label} 推文配图"})

        raw_time = entry.get("published") or entry.get("updated")
        published = datetime.now(timezone.utc).isoformat()
        if raw_time:
            try:
                dt = parsedate_to_datetime(raw_time)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                published = dt.astimezone(timezone.utc).isoformat()
            except Exception:
                pass

        item = {
            "id": link,
            "title": title,
            "url": link,
            "source": source_label,
            "source_type": "x",
            "published_at": published,
            "summary": text[:220],
            "image": images[0] if images else None,
            "image_type": "article" if images else "none",
            "content_blocks": blocks,
            "category": "flash",
            "tags": ["X快讯"],
        }

        if enrich_fx_api:
            item = enrich_tweet_via_fxtwitter_api(client, item)

        if exclude_filter is not None and exclude_filter(item):
            filtered_excluded += 1
            continue

        if apply_hiphop_filter and hiphop_filter is not None:
            if not hiphop_filter(item["title"], item.get("summary", ""), "", None, item.get("content_blocks")):
                filtered_out += 1
                continue

        seen_urls.add(link)
        items.append(item)

    parts = []
    if apply_hiphop_filter:
        parts.append(f"non-hiphop: {filtered_out}")
    if exclude_filter is not None:
        parts.append(f"excluded: {filtered_excluded}")
    suffix = f" (filtered {', '.join(parts)})" if parts else ""
    print(f"  [OK] X RSS {label}: {len(items)} items{suffix}")
    return items


def _parse_fxtwitter_v2_status(tw: dict, handle: str) -> Optional[dict]:
    """将 FxTwitter API v2 /2/profile/{handle}/statuses 返回的单条 status 转换为标准 X 快讯条目。"""
    if not isinstance(tw, dict):
        return None
    # 跳过回复贴与纯转发（Retweet），仅保留账号本人发布的原创推文与引用推文
    if tw.get("replying_to"):
        return None
    if tw.get("retweet") or tw.get("is_retweet") or tw.get("retweeted_by"):
        return None
    if str(tw.get("text") or "").lstrip().startswith("RT @"):
        return None

    tw_url = _canonical_x_url(tw.get("url") or "")
    tw_id = str(tw.get("id") or "").strip()
    author_obj = tw.get("author") or {}
    author_screen = str(author_obj.get("screen_name") or handle).strip()
    target_handle = handle.lstrip("@").strip().lower()
    if author_screen.lstrip("@").strip().lower() != target_handle:
        return None
    if not tw_url and tw_id:
        tw_url = f"https://x.com/{author_screen}/status/{tw_id}"
    if not tw_url:
        return None
    url_handle = _extract_handle_from_url(tw_url, fallback="").lstrip("@").strip().lower()
    if url_handle and url_handle != target_handle:
        return None

    blocks: list[dict] = []
    images: list[str] = []
    seen_imgs: set[str] = set()

    def _add_img(url: str, alt: str = "", media_kind: str = "photo"):
        u = (url or "").strip()
        if u.startswith("http") and u not in seen_imgs:
            seen_imgs.add(u)
            images.append(u)
            blocks.append({"type": "image", "url": u, "alt": alt, "media_kind": media_kind})

    # 1) 推文正文（或 X 长文 Article）
    title = ""
    summary = ""
    article = tw.get("article")
    if isinstance(article, dict) and article.get("title"):
        art_title = _clean_tweet_text(article.get("title", ""))
        title = art_title
        cover_url = ((article.get("cover_media") or {}).get("media_info") or {}).get("original_img_url")
        if cover_url:
            _add_img(cover_url, alt=art_title, media_kind="photo")
        raw_blocks = ((article.get("content") or {}).get("blocks")) or []
        for ab in raw_blocks:
            txt = _clean_tweet_text(ab.get("text", ""))
            if len(txt) >= 12:
                btype = "heading" if str(ab.get("type", "")).startswith("header") else "text"
                blocks.append({"type": btype, "content": txt})
        summary = " ".join(b["content"] for b in blocks if b["type"] == "text")[:220]
    else:
        raw_text = tw.get("text") or ""
        full_text = _clean_tweet_text(raw_text)
        if full_text:
            for para in [p.strip() for p in re.split(r"\n{2,}", raw_text) if p.strip()]:
                clean_p = _clean_tweet_text(para)
                if clean_p:
                    blocks.append({"type": "text", "content": clean_p})
            if not blocks:
                blocks.append({"type": "text", "content": full_text})
            title = _make_title_from_tweet(f"@{handle}", full_text)
            summary = full_text[:220]

    # 2) 原推高清图片与视频封面
    media = tw.get("media") or {}
    for ph in media.get("photos") or []:
        _add_img(ph.get("url", ""), alt=ph.get("altText") or f"@{handle} 推文配图", media_kind="photo")
    for vid in media.get("videos") or []:
        _add_img(vid.get("thumbnail_url", ""), alt=f"@{handle} 视频封面", media_kind="video")
    if not images:
        for m in media.get("all") or []:
            mtype = str(m.get("type") or "").lower()
            if mtype == "video" or m.get("thumbnail_url"):
                _add_img(m.get("thumbnail_url") or m.get("url") or "", alt=f"@{handle} 视频封面", media_kind="video")
            else:
                _add_img(m.get("url") or "", alt=m.get("altText") or f"@{handle} 推文配图", media_kind="photo")

    # 3) 引用推文（Quote Tweet）
    quote_dict = None
    quote = tw.get("quote")
    if isinstance(quote, dict):
        q_author_obj = quote.get("author") or {}
        q_author = str(q_author_obj.get("screen_name") or "").strip()
        q_text = _clean_tweet_text(quote.get("text") or "")
        q_images: list[str] = []
        q_media = quote.get("media") or {}
        for ph in q_media.get("photos") or []:
            if ph.get("url"):
                q_images.append(ph["url"])
        for vid in q_media.get("videos") or []:
            if vid.get("thumbnail_url"):
                q_images.append(vid["thumbnail_url"])
        if q_text or q_images:
            quote_dict = {
                "author_name": str(q_author_obj.get("name") or q_author).strip(),
                "handle": f"@{q_author}" if q_author else "",
                "avatar": str(q_author_obj.get("avatar_url") or "").strip(),
                "text": q_text,
                "url": _canonical_x_url(quote.get("url") or ""),
                "images": q_images[:4],
            }
        if q_text:
            prefix = f"引用 @{q_author}：" if q_author else "引用推文："
            blocks.append({"type": "text", "content": f"{prefix}{q_text}"})
        for img_url in q_images:
            _add_img(img_url, alt=f"@{q_author or handle} 引用推文配图", media_kind="photo")
        if not title and q_text:
            title = _make_title_from_tweet(f"@{handle}", q_text)
        if not summary and q_text:
            summary = q_text[:220]

    # 丢弃纯空/过短无实质内容条目
    if not title or (len(title) < 12 and not images):
        return None

    # 4) 精确发布时间（优先 Unix 时间戳，其次 RFC2822 created_at）
    published = datetime.now(timezone.utc).isoformat()
    ts = tw.get("created_timestamp")
    if ts is not None:
        try:
            published = datetime.fromtimestamp(float(ts), tz=timezone.utc).isoformat()
        except Exception:
            pass
    elif tw.get("created_at"):
        try:
            dt = parsedate_to_datetime(str(tw["created_at"]))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            published = dt.astimezone(timezone.utc).isoformat()
        except Exception:
            pass

    likes = int(tw.get("likes") or 0)
    reposts = int(tw.get("reposts") if tw.get("reposts") is not None else (tw.get("retweets") or 0))
    replies = int(tw.get("replies") or 0)

    item = {
        "id": tw_url,
        "title": title,
        "url": tw_url,
        "source": f"@{handle}",
        "source_type": "x",
        "published_at": published,
        "summary": summary or title,
        "image": images[0] if images else None,
        "image_type": "article" if images else "none",
        "content_blocks": blocks,
        "category": "flash",
        "tags": ["X快讯"],
        "author_name": str(author_obj.get("name") or handle).strip(),
        "likes": likes,
        "retweets": reposts,
        "replies": replies,
        "engagement": likes + reposts * 2,
    }
    if author_obj.get("avatar_url"):
        item["author_avatar"] = str(author_obj["avatar_url"]).strip()
    if quote_dict:
        item["quote"] = quote_dict
    return item


def _fetch_fxtwitter_api_v2_handle(
    client: httpx.Client,
    handle: str,
    limit: int,
    apply_hiphop_filter: bool,
    hiphop_filter: Optional[FilterFn],
    endpoint: str = "statuses",
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> list[dict]:
    """调用稳定公开的 FxTwitter API v2 (/2/profile/{handle}/{statuses|media}) 拉取完整推文、头像与媒体。"""
    fetch_count = max(limit * 4, 20)
    url = f"{FX_API_BASE}/2/profile/{handle}/{endpoint}?count={min(fetch_count, 40)}"
    print(f"Fetching [X-v2:{endpoint}] @{handle} -> {url}")

    payload = None
    for attempt in range(1, 4):
        try:
            resp = client.get(
                url,
                headers={"Accept": "application/json"},
                timeout=15.0,
                follow_redirects=True,
            )
            if resp.status_code in (404, 429) or resp.status_code >= 500:
                if attempt < 3:
                    time.sleep(1.4 * attempt)
                    continue
            resp.raise_for_status()
            payload = resp.json()
            break
        except Exception as e:
            if attempt < 3:
                time.sleep(1.2 * attempt)
                continue
            print(f"  [SKIP] X-v2:{endpoint} @{handle} failed: {e}")
            return []

    results = (payload or {}).get("results") or []
    items: list[dict] = []
    seen_urls: set[str] = set()
    filtered_out = 0
    filtered_excluded = 0

    for tw in results:
        if len(items) >= limit:
            break
        item = _parse_fxtwitter_v2_status(tw, handle)
        if not item or item["url"] in seen_urls:
            continue
        if exclude_filter is not None and exclude_filter(item):
            filtered_excluded += 1
            continue
        if apply_hiphop_filter and hiphop_filter is not None:
            if not hiphop_filter(item["title"], item.get("summary", ""), "", None, item.get("content_blocks")):
                filtered_out += 1
                continue
        seen_urls.add(item["url"])
        items.append(item)

    parts = []
    if apply_hiphop_filter:
        parts.append(f"non-hiphop: {filtered_out}")
    if exclude_filter is not None:
        parts.append(f"excluded: {filtered_excluded}")
    suffix = f" (filtered {', '.join(parts)})" if parts else ""
    print(f"  [OK] X-v2:{endpoint} @{handle}: {len(items)} items{suffix}")
    return items


def _fetch_fxtwitter_handle(
    client: httpx.Client,
    handle: str,
    limit: int,
    apply_hiphop_filter: bool,
    hiphop_filter: Optional[FilterFn],
    enrich_fx_api: bool,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> list[dict]:
    """优先使用 FxTwitter API v2（statuses → media 双通道互备），若仍无数据则回退 RSS / Atom 源。"""
    for endpoint in ("statuses", "media"):
        items = _fetch_fxtwitter_api_v2_handle(
            client,
            handle=handle,
            limit=limit,
            apply_hiphop_filter=apply_hiphop_filter,
            hiphop_filter=hiphop_filter,
            endpoint=endpoint,
            exclude_filter=exclude_filter,
        )
        if items:
            time.sleep(0.6)
            return items

    for suffix in ("feed.xml?count=10", "feed.atom.xml?count=10", "media.xml?count=10"):
        items = _parse_rss_feed(
            client,
            label=f"@{handle}",
            feed_url=f"https://fxtwitter.com/{handle}/{suffix}",
            limit=limit,
            apply_hiphop_filter=apply_hiphop_filter,
            hiphop_filter=hiphop_filter,
            enrich_fx_api=enrich_fx_api,
            exclude_filter=exclude_filter,
        )
        if items:
            time.sleep(0.6)
            return items

    time.sleep(0.5)
    return []


def _parse_v2_tweets_payload(
    payload: dict,
    apply_hiphop_filter: bool = False,
    hiphop_filter: Optional[FilterFn] = None,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> list[dict]:
    tweets = payload.get("data") or []
    includes = payload.get("includes") or {}
    users_by_id = {u["id"]: u for u in (includes.get("users") or []) if u.get("id")}
    media_by_key = {m["media_key"]: m for m in (includes.get("media") or []) if m.get("media_key")}

    results = []
    for tw in tweets:
        tw_id = tw.get("id")
        raw_text = tw.get("text") or ""
        if raw_text.lstrip().startswith("RT @"):
            continue
        if any((ref.get("type") == "retweeted") for ref in (tw.get("referenced_tweets") or [])):
            continue
        author = users_by_id.get(tw.get("author_id"), {})
        handle = author.get("username") or "x_music"
        author_name = author.get("name") or f"@{handle}"
        tweet_url = f"https://x.com/{handle}/status/{tw_id}"

        clean_body = _clean_tweet_text(raw_text)
        if len(clean_body) < 16:
            continue

        images: list[str] = []
        media_keys = (tw.get("attachments") or {}).get("media_keys") or []
        for mk in media_keys:
            m = media_by_key.get(mk)
            if not m:
                continue
            img_url = m.get("url") or m.get("preview_image_url")
            if img_url and img_url.startswith("http"):
                images.append(img_url)

        content_blocks: list[dict] = [{"type": "text", "content": clean_body}]
        for img_url in images:
            content_blocks.append({"type": "image", "url": img_url, "alt": f"@{handle} 推文配图"})

        title = _make_title_from_tweet(f"@{handle}", clean_body)
        if apply_hiphop_filter and hiphop_filter is not None:
            if not hiphop_filter(title, clean_body, "", None, content_blocks):
                continue

        metrics = tw.get("public_metrics") or {}
        published = tw.get("created_at") or datetime.now(timezone.utc).isoformat()

        item = {
            "id": tweet_url,
            "title": title,
            "url": tweet_url,
            "source": f"@{handle}",
            "source_type": "x",
            "author_name": author_name,
            "published_at": published,
            "summary": clean_body[:220],
            "image": images[0] if images else None,
            "image_type": "article" if images else "none",
            "content_blocks": content_blocks,
            "category": "flash",
            "tags": ["X快讯"],
            "engagement": (metrics.get("like_count", 0) or 0) + (metrics.get("retweet_count", 0) or 0) * 2,
        }
        if exclude_filter is not None and exclude_filter(item):
            continue
        results.append(item)

    return results


def _fetch_via_user_following(
    client: httpx.Client,
    token: str,
    user_id: str,
    max_results: int = 30,
    hiphop_filter: Optional[FilterFn] = None,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> list[dict]:
    headers = {"Authorization": f"Bearer {token}"}
    params = {
        "max_results": max(5, min(max_results, 100)),
        "exclude": "replies",
        "tweet.fields": "created_at,author_id,attachments,public_metrics,entities",
        "expansions": "author_id,attachments.media_keys",
        "user.fields": "name,username",
        "media.fields": "url,preview_image_url,type",
    }
    url = f"{X_API_BASE}/users/{user_id}/timelines/reverse_chronological"
    print(f"Fetching [X-following] user_id={user_id}")
    try:
        resp = client.get(url, headers=headers, params=params, timeout=15.0)
        resp.raise_for_status()
        items = _parse_v2_tweets_payload(
            resp.json(),
            apply_hiphop_filter=True,
            hiphop_filter=hiphop_filter,
            exclude_filter=exclude_filter,
        )
        print(f"  [OK] X Following timeline: {len(items)} items")
        return items
    except Exception as e:
        print(f"  [SKIP] X Following timeline failed: {e}")
        return []


def _fetch_via_bearer_handles(
    client: httpx.Client,
    token: str,
    handles: list[str],
    max_per_handle: int = 4,
    apply_hiphop_filter: bool = False,
    hiphop_filter: Optional[FilterFn] = None,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> list[dict]:
    if not handles:
        return []
    headers = {"Authorization": f"Bearer {token}"}
    items: list[dict] = []

    for handle in handles:
        clean_h = handle.lstrip("@").strip()
        if not clean_h:
            continue
        try:
            u_resp = client.get(f"{X_API_BASE}/users/by/username/{clean_h}", headers=headers, timeout=10.0)
            u_resp.raise_for_status()
            uid = (u_resp.json().get("data") or {}).get("id")
            if not uid:
                continue
            t_resp = client.get(
                f"{X_API_BASE}/users/{uid}/tweets",
                headers=headers,
                params={
                    "max_results": max(5, min(max_per_handle * 3, 20)),
                    "exclude": "replies,retweets",
                    "tweet.fields": "created_at,author_id,attachments,public_metrics",
                    "expansions": "author_id,attachments.media_keys",
                    "user.fields": "name,username",
                    "media.fields": "url,preview_image_url,type",
                },
                timeout=12.0,
            )
            t_resp.raise_for_status()
            parsed = _parse_v2_tweets_payload(
                t_resp.json(),
                apply_hiphop_filter=apply_hiphop_filter,
                hiphop_filter=hiphop_filter,
                exclude_filter=exclude_filter,
            )[:max_per_handle]
            print(f"  [OK] X @{clean_h}: {len(parsed)} items")
            items.extend(parsed)
        except Exception as e:
            print(f"  [SKIP] X @{clean_h} failed: {e}")
    return items


def _unwrap_graphql_tweet(node: object) -> Optional[dict]:
    """解包 X GraphQL 中的 Tweet / TweetWithVisibilityResults 节点。"""
    if not isinstance(node, dict):
        return None
    if node.get("__typename") == "TweetWithVisibilityResults" and isinstance(node.get("tweet"), dict):
        node = node["tweet"]
    if node.get("__typename") == "TweetTombstone":
        return None
    if not isinstance(node.get("legacy"), dict) and not node.get("rest_id"):
        return None
    return node


def _extract_graphql_user(tw: dict) -> tuple[str, str, str]:
    """从 X GraphQL Tweet 节点提取 (screen_name, display_name, avatar_url)。"""
    user_res = ((tw.get("core") or {}).get("user_results") or {}).get("result") or {}
    if not isinstance(user_res, dict):
        return "", "", ""
    u_legacy = user_res.get("legacy") or {}
    u_core = user_res.get("core") or {}
    u_avatar = user_res.get("avatar") or {}
    screen_name = str(u_core.get("screen_name") or u_legacy.get("screen_name") or "").strip()
    display_name = str(u_core.get("name") or u_legacy.get("name") or screen_name).strip()
    avatar_url = str(
        u_avatar.get("image_url")
        or u_legacy.get("profile_image_url_https")
        or ""
    ).strip()
    if avatar_url.endswith("_normal.jpg"):
        avatar_url = avatar_url[:-11] + "_400x400.jpg"
    return screen_name, display_name, avatar_url


def _extract_graphql_media(legacy: dict) -> list[tuple[str, str, str]]:
    """提取 X GraphQL 推文中的媒体列表 [(url, media_kind, alt_text)]。"""
    media_list = (
        ((legacy.get("extended_entities") or {}).get("media"))
        or ((legacy.get("entities") or {}).get("media"))
        or []
    )
    out: list[tuple[str, str, str]] = []
    seen: set[str] = set()
    for m in media_list:
        if not isinstance(m, dict):
            continue
        mtype = str(m.get("type") or "photo").lower()
        url = str(m.get("media_url_https") or m.get("media_url") or "").strip()
        if not url.startswith("http") or url in seen:
            continue
        seen.add(url)
        kind = "video" if mtype in ("video", "animated_gif") else "photo"
        alt = str(m.get("ext_alt_text") or "").strip()
        out.append((url, kind, alt))
    return out


def _extract_graphql_text(tw: dict) -> str:
    """提取 X GraphQL 推文的完整正文（兼容长推文 note_tweet 与普通 full_text）。"""
    note_res = ((tw.get("note_tweet") or {}).get("note_tweet_results") or {}).get("result") or {}
    if isinstance(note_res, dict) and note_res.get("text"):
        return str(note_res["text"])
    legacy = tw.get("legacy") or {}
    return str(legacy.get("full_text") or legacy.get("text") or "")


def _parse_justoneapi_tweet_result(
    raw_result: object,
    canonical_handles: Optional[dict[str, str]] = None,
) -> Optional[dict]:
    """将 JustOneAPI /api/twitter/get-list-posts/v1 返回的单条 tweet_results.result 转为标准 X 快讯。"""
    tw = _unwrap_graphql_tweet(raw_result)
    if not tw:
        return None
    legacy = tw.get("legacy") or {}
    if not isinstance(legacy, dict):
        return None

    # 跳过纯转发（Retweet）和回复贴，仅保留原创与引用推文
    if legacy.get("retweeted_status_result"):
        return None
    if legacy.get("in_reply_to_status_id_str") or legacy.get("in_reply_to_user_id_str"):
        return None

    raw_text = _extract_graphql_text(tw)
    if raw_text.lstrip().startswith("RT @"):
        return None

    screen_name, display_name, avatar_url = _extract_graphql_user(tw)
    if not screen_name:
        return None
    if canonical_handles:
        screen_name = canonical_handles.get(screen_name.lower(), screen_name)

    tw_id = str(tw.get("rest_id") or legacy.get("id_str") or "").strip()
    if not tw_id:
        return None
    tw_url = f"https://x.com/{screen_name}/status/{tw_id}"

    blocks: list[dict] = []
    images: list[str] = []
    seen_imgs: set[str] = set()

    def _add_img(url: str, alt: str = "", media_kind: str = "photo"):
        u = (url or "").strip()
        if u.startswith("http") and u not in seen_imgs:
            seen_imgs.add(u)
            images.append(u)
            blocks.append({"type": "image", "url": u, "alt": alt, "media_kind": media_kind})

    # 1) 正文
    title = ""
    summary = ""
    full_text = _clean_tweet_text(raw_text)
    if full_text:
        for para in [p.strip() for p in re.split(r"\n{2,}", raw_text) if p.strip()]:
            clean_p = _clean_tweet_text(para)
            if clean_p:
                blocks.append({"type": "text", "content": clean_p})
        if not blocks:
            blocks.append({"type": "text", "content": full_text})
        title = _make_title_from_tweet(f"@{screen_name}", full_text)
        summary = full_text[:220]

    # 2) 原推高清图片与视频封面
    for m_url, m_kind, m_alt in _extract_graphql_media(legacy):
        default_alt = f"@{screen_name} 视频封面" if m_kind == "video" else f"@{screen_name} 推文配图"
        _add_img(m_url, alt=m_alt or default_alt, media_kind=m_kind)

    # 3) 引用推文（Quote Tweet）
    quote_dict = None
    quoted_tw = _unwrap_graphql_tweet((tw.get("quoted_status_result") or {}).get("result"))
    if quoted_tw:
        q_legacy = quoted_tw.get("legacy") or {}
        q_screen, q_name, q_avatar = _extract_graphql_user(quoted_tw)
        if canonical_handles and q_screen:
            q_screen = canonical_handles.get(q_screen.lower(), q_screen)
        q_text = _clean_tweet_text(_extract_graphql_text(quoted_tw))
        q_id = str(quoted_tw.get("rest_id") or q_legacy.get("id_str") or "").strip()
        q_url = f"https://x.com/{q_screen}/status/{q_id}" if (q_screen and q_id) else ""
        q_media = _extract_graphql_media(q_legacy)
        q_images = [u for u, _, _ in q_media]
        if q_text or q_images:
            quote_dict = {
                "author_name": q_name or q_screen,
                "handle": f"@{q_screen}" if q_screen else "",
                "avatar": q_avatar,
                "text": q_text,
                "url": q_url,
                "images": q_images[:4],
            }
        if q_text:
            prefix = f"引用 @{q_screen}：" if q_screen else "引用推文："
            blocks.append({"type": "text", "content": f"{prefix}{q_text}"})
        for m_url, m_kind, m_alt in q_media:
            _add_img(m_url, alt=m_alt or f"@{q_screen or screen_name} 引用推文配图", media_kind=m_kind)
        if not title and q_text:
            title = _make_title_from_tweet(f"@{screen_name}", q_text)
        if not summary and q_text:
            summary = q_text[:220]

    if not title or (len(title) < 12 and not images):
        return None

    # 4) 发布时间
    published = datetime.now(timezone.utc).isoformat()
    created_at = legacy.get("created_at")
    if created_at:
        try:
            dt = parsedate_to_datetime(str(created_at))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            published = dt.astimezone(timezone.utc).isoformat()
        except Exception:
            pass

    likes = int(legacy.get("favorite_count") or 0)
    reposts = int(legacy.get("retweet_count") or 0)
    replies = int(legacy.get("reply_count") or 0)

    item = {
        "id": tw_url,
        "title": title,
        "url": tw_url,
        "source": f"@{screen_name}",
        "source_type": "x",
        "published_at": published,
        "summary": summary or title,
        "image": images[0] if images else None,
        "image_type": "article" if images else "none",
        "content_blocks": blocks,
        "category": "flash",
        "tags": ["X快讯"],
        "author_name": display_name or screen_name,
        "likes": likes,
        "retweets": reposts,
        "replies": replies,
        "engagement": likes + reposts * 2,
    }
    if avatar_url:
        item["author_avatar"] = avatar_url
    if quote_dict:
        item["quote"] = quote_dict
    return item


def _extract_graphql_instructions_tweets(instructions: list) -> list[object]:
    """从 X GraphQL timeline instructions 数组中提取所有 tweet_results.result 节点。"""
    raw_tweet_results: list[object] = []
    for ins in instructions or []:
        if not isinstance(ins, dict):
            continue
        # 置顶或单条添加指令
        entry_single = ins.get("entry")
        entries = list(ins.get("entries") or [])
        if isinstance(entry_single, dict):
            entries.insert(0, entry_single)
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            content = entry.get("content") or {}
            item_content = content.get("itemContent") or {}
            if isinstance(item_content, dict) and item_content.get("tweet_results"):
                raw_tweet_results.append((item_content.get("tweet_results") or {}).get("result"))
            for mod_item in content.get("items") or []:
                mc = ((mod_item or {}).get("item") or {}).get("itemContent") or {}
                if isinstance(mc, dict) and mc.get("tweet_results"):
                    raw_tweet_results.append((mc.get("tweet_results") or {}).get("result"))
    return raw_tweet_results


def _resolve_x_rest_id(
    client: httpx.Client,
    handle: str,
    configured_ids: Optional[dict[str, str]] = None,
) -> str:
    """获取 X 账号数字 Rest ID（优先读配置表，其次调用免费 api.fxtwitter.com/{handle}）。"""
    clean_h = handle.lstrip("@").strip()
    if configured_ids:
        cached = configured_ids.get(clean_h.lower())
        if cached:
            return str(cached).strip()
    try:
        resp = client.get(f"{FX_API_BASE}/{clean_h}", timeout=10.0, follow_redirects=True)
        if resp.status_code == 200:
            uid = ((resp.json() or {}).get("user") or {}).get("id")
            if uid:
                return str(uid).strip()
    except Exception:
        pass
    return ""


def _fetch_justoneapi_user_posts(
    client: httpx.Client,
    token: str,
    handle: str,
    rest_id: str,
    limit: int = 8,
    apply_hiphop_filter: bool = False,
    canonical_handles: Optional[dict[str, str]] = None,
    hiphop_filter: Optional[FilterFn] = None,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> tuple[list[dict], bool]:
    """调用 JustOneAPI 高健康度接口 /api/twitter/get-user-posts-and-replies/v1 补抓单个失败账号。

    返回 (items, fatal_stop)：当遇到 100/600/601/602 等鉴权/余额错误时 fatal_stop=True，停止后续付费请求。
    """
    url = f"{JUSTONEAPI_BASE}/api/twitter/get-user-posts-and-replies/v1"
    params = {"token": token, "restId": rest_id}
    print(f"Fetching [X-justoneapi:user] @{handle} (restId={rest_id})")

    payload = None
    for attempt in range(1, 3):
        try:
            resp = client.get(url, params=params, timeout=75.0, follow_redirects=True)
            resp.raise_for_status()
            data = resp.json()
            code = data.get("code")
            if code == 0:
                payload = data
                break
            msg = data.get("message") or ""
            if code in (100, 600, 601, 602):
                print(f"  [STOP] JustOneAPI @{handle} code={code} ({msg}), stopping paid backfill")
                return [], True
            if code == 301 and attempt < 2:
                print(f"  [RETRY] JustOneAPI @{handle} code=301 ({msg}), retrying...")
                time.sleep(2.5)
                continue
            print(f"  [SKIP] JustOneAPI @{handle} code={code} ({msg})")
            return [], False
        except Exception as e:
            if attempt < 2:
                time.sleep(2.5)
                continue
            print(f"  [SKIP] JustOneAPI @{handle} failed: {e}")
            return [], False

    user_res = ((((payload or {}).get("data") or {}).get("data") or {}).get("user") or {}).get("result") or {}
    timeline_box = user_res.get("timeline_v2") or user_res.get("timeline") or {}
    instructions = (timeline_box.get("timeline") or {}).get("instructions") or []
    raw_tweet_results = _extract_graphql_instructions_tweets(instructions)

    items: list[dict] = []
    seen_urls: set[str] = set()
    target_lower = handle.lstrip("@").strip().lower()
    filtered_non_hiphop = 0
    filtered_excluded = 0

    for raw_res in raw_tweet_results:
        if len(items) >= limit:
            break
        item = _parse_justoneapi_tweet_result(raw_res, canonical_handles=canonical_handles)
        if not item or item["url"] in seen_urls:
            continue
        if item["source"].lstrip("@").lower() != target_lower:
            continue
        if exclude_filter is not None and exclude_filter(item):
            filtered_excluded += 1
            continue
        if apply_hiphop_filter and hiphop_filter is not None:
            if not hiphop_filter(item["title"], item.get("summary", ""), "", None, item.get("content_blocks")):
                filtered_non_hiphop += 1
                continue
        seen_urls.add(item["url"])
        items.append(item)

    print(
        f"  [OK] JustOneAPI @{handle}: {len(items)} items "
        f"(raw={len(raw_tweet_results)}, non-hiphop={filtered_non_hiphop}, excluded={filtered_excluded})"
    )
    return items, False


def _fetch_justoneapi_list_posts(
    client: httpx.Client,
    token: str,
    list_id: str,
    limit: int = 40,
    hiphop_handles: Optional[set[str]] = None,
    mixed_handles: Optional[set[str]] = None,
    filter_unknown_handles: bool = False,
    canonical_handles: Optional[dict[str, str]] = None,
    hiphop_filter: Optional[FilterFn] = None,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> tuple[list[dict], bool]:
    """调用 JustOneAPI /api/twitter/get-list-posts/v1 一次拉取公开 X List 的最新推文。"""
    url = f"{JUSTONEAPI_BASE}/api/twitter/get-list-posts/v1"
    params = {
        "token": token,
        "listId": list_id,
    }
    print(f"Fetching [X-justoneapi] listId={list_id}")

    payload = None
    for attempt in range(1, 3):
        try:
            resp = client.get(url, params=params, timeout=75.0, follow_redirects=True)
            resp.raise_for_status()
            data = resp.json()
            code = data.get("code")
            if code == 0:
                payload = data
                break
            msg = data.get("message") or ""
            if code in (100, 600, 601, 602):
                print(f"  [STOP] JustOneAPI listId={list_id} code={code} ({msg})")
                return [], True
            if code == 301 and attempt < 2:
                print(f"  [RETRY] JustOneAPI listId={list_id} code=301 ({msg}), attempt {attempt}/2...")
                time.sleep(2.5)
                continue
            print(f"  [SKIP] JustOneAPI listId={list_id} code={code} ({msg})")
            return [], False
        except Exception as e:
            if attempt < 2:
                print(f"  [RETRY] JustOneAPI listId={list_id} error: {e}")
                time.sleep(2.5)
                continue
            print(f"  [SKIP] JustOneAPI listId={list_id} failed: {e}")
            return [], False

    instructions = (
        ((((payload or {}).get("data") or {}).get("data") or {}).get("list") or {})
        .get("tweets_timeline", {})
        .get("timeline", {})
        .get("instructions")
        or []
    )
    raw_tweet_results = _extract_graphql_instructions_tweets(instructions)

    items: list[dict] = []
    seen_urls: set[str] = set()
    filtered_non_hiphop = 0
    filtered_excluded = 0
    pure_set = hiphop_handles or set()
    mixed_set = mixed_handles or set()

    for raw_res in raw_tweet_results:
        if len(items) >= limit:
            break
        item = _parse_justoneapi_tweet_result(raw_res, canonical_handles=canonical_handles)
        if not item or item["url"] in seen_urls:
            continue
        if exclude_filter is not None and exclude_filter(item):
            filtered_excluded += 1
            continue

        author_key = item["source"].lstrip("@").lower()
        need_hiphop_filter = (author_key in mixed_set) or (
            filter_unknown_handles and author_key not in pure_set
        )
        if need_hiphop_filter and hiphop_filter is not None:
            if not hiphop_filter(item["title"], item.get("summary", ""), "", None, item.get("content_blocks")):
                filtered_non_hiphop += 1
                continue

        seen_urls.add(item["url"])
        items.append(item)

    print(
        f"  [OK] JustOneAPI listId={list_id}: {len(items)} items "
        f"(raw={len(raw_tweet_results)}, non-hiphop={filtered_non_hiphop}, excluded={filtered_excluded})"
    )
    return items, False


def _is_justoneapi_window(interval_hours: int) -> tuple[bool, str]:
    """检查当前是否处于 JustOneAPI 定时调用窗口（默认从 0:00 开始每 4 小时一次：00/04/08/12/16/20 点）。"""
    bj_now = datetime.now(timezone(timedelta(hours=8)))
    label = bj_now.strftime("%H:%M")
    if os.getenv("FORCE_JUSTONEAPI", "").strip().lower() in ("1", "true", "yes"):
        return True, f"北京时间 {label} (强制触发)"
    if interval_hours <= 1:
        return True, f"北京时间 {label}"
    return (bj_now.hour % interval_hours == 0), f"北京时间 {label}"


def fetch_x_news(
    client: httpx.Client,
    hiphop_filter: Optional[FilterFn] = None,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> list[dict]:
    """按配置抓取 X 音乐博主动态：每 4 小时（0:00 起）启用 JustOneAPI 列表/定点补抓，其余时段仅走免费 FxTwitter。"""
    cfg = load_x_config()
    handles = [h.lstrip("@").strip() for h in (cfg.get("handles") or []) if str(h).strip()]
    mixed_handles = [h.lstrip("@").strip() for h in (cfg.get("mixed_handles") or []) if str(h).strip()]
    list_ids = [str(lid).strip() for lid in (cfg.get("list_ids") or []) if str(lid).strip()]
    rss_feeds = [str(u).strip() for u in (cfg.get("rss_feeds") or []) if str(u).strip().startswith("http")]
    configured_rest_ids = {
        str(k).lstrip("@").strip().lower(): str(v).strip()
        for k, v in (cfg.get("handle_rest_ids") or {}).items()
        if str(k).strip() and str(v).strip()
    }

    canonical_handles = {h.lower(): h for h in (handles + mixed_handles)}
    pure_handle_set = {h.lower() for h in handles}
    mixed_handle_set = {h.lower() for h in mixed_handles}

    max_per_handle = int(cfg.get("max_tweets_per_handle", 8))
    max_per_list = int(cfg.get("max_tweets_per_list", 40))
    max_following = int(cfg.get("max_following_tweets", 30))
    filter_handles = bool(cfg.get("filter_hiphop_for_handles", False))
    filter_lists = bool(cfg.get("filter_hiphop_for_lists", True))
    include_home = bool(cfg.get("include_home_timeline", False))
    use_fxtwitter = bool(cfg.get("use_fxtwitter_fallback", True))
    enrich_fx_api = bool(cfg.get("enrich_via_fxtwitter_api", True))
    use_justoneapi_list = bool(cfg.get("use_justoneapi_list", False))
    justoneapi_interval = int(cfg.get("justoneapi_interval_hours", 4))
    justoneapi_stale_hours = float(cfg.get("justoneapi_stale_hours", 4))

    # 1) 若显式配置了官方 X API 凭证，优先使用官方 API
    user_token = os.getenv("X_USER_ACCESS_TOKEN", "").strip()
    user_id = os.getenv("X_USER_ID", "").strip()
    bearer_token = os.getenv("X_BEARER_TOKEN", "").strip()

    if user_token and user_id:
        return _fetch_via_user_following(
            client,
            token=user_token,
            user_id=user_id,
            max_results=max_following,
            hiphop_filter=hiphop_filter,
            exclude_filter=exclude_filter,
        )

    if bearer_token:
        items = _fetch_via_bearer_handles(
            client,
            token=bearer_token,
            handles=handles,
            max_per_handle=max_per_handle,
            apply_hiphop_filter=filter_handles,
            hiphop_filter=hiphop_filter,
            exclude_filter=exclude_filter,
        )
        items.extend(
            _fetch_via_bearer_handles(
                client,
                token=bearer_token,
                handles=mixed_handles,
                max_per_handle=max_per_handle,
                apply_hiphop_filter=True,
                hiphop_filter=hiphop_filter,
                exclude_filter=exclude_filter,
            )
        )
        return items

    collected: list[dict] = []

    # 2) JustOneAPI 定时窗口控制：从 0:00 起每 4 小时（00/04/08/12/16/20 点）启用一次
    raw_justoneapi_token = os.getenv("JUSTONEAPI_TOKEN", "").strip()
    in_window, time_label = _is_justoneapi_window(justoneapi_interval)
    if raw_justoneapi_token and not in_window:
        print(
            f"  [X] 当前 {time_label} 非 JustOneAPI 调度窗口"
            f"（每 {justoneapi_interval} 小时 0:00 起调用一次），本次仅使用免费 FxTwitter 通道"
        )
    justoneapi_token = raw_justoneapi_token if in_window else ""
    justoneapi_fatal = False
    if justoneapi_token:
        print(f"  [X] 当前 {time_label} 命中 JustOneAPI {justoneapi_interval}h 调度窗口，启用失败/滞后账号定点补抓")
    if justoneapi_token and use_justoneapi_list and list_ids:
        for lid in list_ids:
            list_items, fatal = _fetch_justoneapi_list_posts(
                client,
                token=justoneapi_token,
                list_id=lid,
                limit=max_per_list,
                hiphop_handles=pure_handle_set,
                mixed_handles=mixed_handle_set,
                filter_unknown_handles=False,
                canonical_handles=canonical_handles,
                hiphop_filter=hiphop_filter,
                exclude_filter=exclude_filter,
            )
            collected.extend(list_items)
            if fatal:
                justoneapi_fatal = True
                break
        if not collected:
            print("  [X] JustOneAPI 列表接口暂未返回数据，切换至「免费 FxTwitter + JustOneAPI 失败/滞后补抓」混合模式")

    # 3) 零 API 费用方案：RSSHub（如已配） + 自定义 RSS
    rsshub_base = os.getenv("RSSHUB_BASE_URL", "").strip().rstrip("/")

    if not collected and rsshub_base:
        for lid in list_ids:
            collected.extend(
                _parse_rss_feed(
                    client,
                    label=f"X List #{lid[-6:]}",
                    feed_url=f"{rsshub_base}/twitter/list/{lid}",
                    limit=max_per_list,
                    apply_hiphop_filter=filter_lists,
                    hiphop_filter=hiphop_filter,
                    enrich_fx_api=enrich_fx_api,
                    exclude_filter=exclude_filter,
                )
            )
        if include_home:
            collected.extend(
                _parse_rss_feed(
                    client,
                    label="X Following",
                    feed_url=f"{rsshub_base}/twitter/home_latest",
                    limit=max_following,
                    apply_hiphop_filter=True,
                    hiphop_filter=hiphop_filter,
                    enrich_fx_api=enrich_fx_api,
                    exclude_filter=exclude_filter,
                )
            )
        if not list_ids and not include_home:
            for h in handles:
                collected.extend(
                    _parse_rss_feed(
                        client,
                        label=f"@{h}",
                        feed_url=f"{rsshub_base}/twitter/user/{h}",
                        limit=max_per_handle,
                        apply_hiphop_filter=filter_handles,
                        hiphop_filter=hiphop_filter,
                        enrich_fx_api=enrich_fx_api,
                        exclude_filter=exclude_filter,
                    )
                )
            for h in mixed_handles:
                collected.extend(
                    _parse_rss_feed(
                        client,
                        label=f"@{h}",
                        feed_url=f"{rsshub_base}/twitter/user/{h}",
                        limit=max_per_handle,
                        apply_hiphop_filter=True,
                        hiphop_filter=hiphop_filter,
                        enrich_fx_api=enrich_fx_api,
                        exclude_filter=exclude_filter,
                    )
                )

    for feed_url in rss_feeds:
        collected.extend(
            _parse_rss_feed(
                client,
                label="X博主",
                feed_url=feed_url,
                limit=max_per_list,
                apply_hiphop_filter=filter_lists,
                hiphop_filter=hiphop_filter,
                enrich_fx_api=enrich_fx_api,
                exclude_filter=exclude_filter,
            )
        )

    # 4) 混合模式：免费 FxTwitter 全量抓取 + 仅对失败或滞后超过 N 小时的活跃账号用 JustOneAPI (100/100 健康度) 补抓
    failed_handles: list[tuple[str, bool, str]] = []
    stale_handles: list[tuple[float, str, bool, str]] = []
    now_utc = datetime.now(timezone.utc)

    def _latest_age_hours(items_list: list[dict]) -> Optional[float]:
        newest: Optional[datetime] = None
        for it in items_list:
            raw_ts = str(it.get("published_at") or "").strip()
            if not raw_ts:
                continue
            try:
                dt = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                if newest is None or dt > newest:
                    newest = dt
            except Exception:
                continue
        if newest is None:
            return None
        return max(0.0, (now_utc - newest).total_seconds() / 3600.0)

    if not collected and use_fxtwitter and (handles or mixed_handles):
        total = len(handles) + len(mixed_handles)
        print(f"Fetching [X-fxtwitter] {total} handles ({len(handles)} hip-hop + {len(mixed_handles)} mixed)")
        for h in handles:
            got = _fetch_fxtwitter_handle(
                client,
                handle=h,
                limit=max_per_handle,
                apply_hiphop_filter=filter_handles,
                hiphop_filter=hiphop_filter,
                enrich_fx_api=enrich_fx_api,
                exclude_filter=exclude_filter,
            )
            if got:
                collected.extend(got)
                age_h = _latest_age_hours(got)
                # 仅对近期活跃（72h 内发过推）但 FxTwitter 缓存滞后 >= 4h 的纯说唱号排队补抓，避免对长期停更号重复付费
                if age_h is not None and justoneapi_stale_hours <= age_h <= 72.0:
                    stale_handles.append((age_h, h, filter_handles, f"stale {age_h:.1f}h"))
            else:
                failed_handles.append((h, filter_handles, "failed"))
            time.sleep(0.35)
        for h in mixed_handles:
            got = _fetch_fxtwitter_handle(
                client,
                handle=h,
                limit=max_per_handle,
                apply_hiphop_filter=True,
                hiphop_filter=hiphop_filter,
                enrich_fx_api=enrich_fx_api,
                exclude_filter=exclude_filter,
            )
            if got:
                collected.extend(got)
            else:
                failed_handles.append((h, True, "failed"))
            time.sleep(0.35)

    # 优先补抓失败账号，其次按滞后时长从久到近补抓缓存滞后账号（单次上限 6 个，严格控费）
    stale_handles.sort(key=lambda x: x[0], reverse=True)
    backfill_queue: list[tuple[str, bool, str]] = list(failed_handles) + [
        (h, apply_hh, reason) for _, h, apply_hh, reason in stale_handles
    ]
    if backfill_queue and justoneapi_token and not justoneapi_fatal:
        max_backfill = int(cfg.get("max_justoneapi_backfill_per_run", 6))
        targets = backfill_queue[:max_backfill]
        summary_str = ", ".join(f"@{h}({reason})" for h, _, reason in targets)
        print(f"Backfilling {len(targets)} handle(s) via JustOneAPI: {summary_str}")
        for h, apply_hh, _ in targets:
            rest_id = _resolve_x_rest_id(client, h, configured_rest_ids)
            if not rest_id:
                print(f"  [SKIP] JustOneAPI @{h}: 无法解析数字 Rest ID")
                continue
            got, fatal = _fetch_justoneapi_user_posts(
                client,
                token=justoneapi_token,
                handle=h,
                rest_id=rest_id,
                limit=max_per_handle,
                apply_hiphop_filter=apply_hh,
                canonical_handles=canonical_handles,
                hiphop_filter=hiphop_filter,
                exclude_filter=exclude_filter,
            )
            collected.extend(got)
            if fatal:
                break

    if not collected:
        print("  [X] 未获取到 X 博主推文（请检查 config/x_accounts.json 与 JUSTONEAPI_TOKEN）")

    deduped = []
    seen = set()
    for it in collected:
        src = str(it.get("source") or "")
        if src.startswith("@"):
            canon = canonical_handles.get(src[1:].lower())
            if canon:
                it["source"] = f"@{canon}"
        if it["url"] in seen:
            continue
        seen.add(it["url"])
        deduped.append(it)
    return deduped

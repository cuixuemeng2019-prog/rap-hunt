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
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Callable, Optional

import feedparser
import httpx
from bs4 import BeautifulSoup

CONFIG_PATH = Path("config/x_accounts.json")
X_API_BASE = "https://api.x.com/2"
FX_API_BASE = "https://api.fxtwitter.com"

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


def fetch_x_news(
    client: httpx.Client,
    hiphop_filter: Optional[FilterFn] = None,
    exclude_filter: Optional[Callable[[dict], bool]] = None,
) -> list[dict]:
    """按配置抓取 X 音乐博主动态：路线 1 免费 FxTwitter RSS + API 补全；同时兼容 RSSHub 与官方 API。"""
    cfg = load_x_config()
    handles = [h.lstrip("@").strip() for h in (cfg.get("handles") or []) if str(h).strip()]
    mixed_handles = [h.lstrip("@").strip() for h in (cfg.get("mixed_handles") or []) if str(h).strip()]
    list_ids = [str(lid).strip() for lid in (cfg.get("list_ids") or []) if str(lid).strip()]
    rss_feeds = [str(u).strip() for u in (cfg.get("rss_feeds") or []) if str(u).strip().startswith("http")]

    max_per_handle = int(cfg.get("max_tweets_per_handle", 5))
    max_per_list = int(cfg.get("max_tweets_per_list", 25))
    max_following = int(cfg.get("max_following_tweets", 30))
    filter_handles = bool(cfg.get("filter_hiphop_for_handles", False))
    filter_lists = bool(cfg.get("filter_hiphop_for_lists", True))
    include_home = bool(cfg.get("include_home_timeline", False))
    use_fxtwitter = bool(cfg.get("use_fxtwitter_fallback", True))
    enrich_fx_api = bool(cfg.get("enrich_via_fxtwitter_api", True))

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

    # 2) 零 API 费用方案：RSSHub（如已配） + 自定义 RSS + 免费 FxTwitter RSS（路线 1）
    collected: list[dict] = []
    rsshub_base = os.getenv("RSSHUB_BASE_URL", "").strip().rstrip("/")

    if rsshub_base:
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

    # 路线 1 核心：免费 FxTwitter RSS + 完整推文/多图 JSON 补全
    if not collected and use_fxtwitter and (handles or mixed_handles):
        total = len(handles) + len(mixed_handles)
        print(f"Fetching [X-fxtwitter] {total} handles ({len(handles)} hip-hop + {len(mixed_handles)} mixed)")
        for h in handles:
            collected.extend(
                _fetch_fxtwitter_handle(
                    client,
                    handle=h,
                    limit=max_per_handle,
                    apply_hiphop_filter=filter_handles,
                    hiphop_filter=hiphop_filter,
                    enrich_fx_api=enrich_fx_api,
                    exclude_filter=exclude_filter,
                )
            )
            time.sleep(0.35)
        for h in mixed_handles:
            collected.extend(
                _fetch_fxtwitter_handle(
                    client,
                    handle=h,
                    limit=max_per_handle,
                    apply_hiphop_filter=True,
                    hiphop_filter=hiphop_filter,
                    enrich_fx_api=enrich_fx_api,
                    exclude_filter=exclude_filter,
                )
            )
            time.sleep(0.35)

    if not collected:
        print("  [X] 未获取到 X 博主推文（请检查 config/x_accounts.json 中的 handles）")

    deduped = []
    seen = set()
    for it in collected:
        if it["url"] in seen:
            continue
        seen.add(it["url"])
        deduped.append(it)
    return deduped

"""抓取 X (Twitter) 关注的说唱音乐博主动态。

支持三种工作模式（按优先级自动检测）：
1. 用户账号授权模式（Following 时间线）：
   配置环境变量 X_USER_ACCESS_TOKEN（OAuth 2.0 User Context，含 tweet.read + users.read + follows.read）
   与 X_USER_ID，自动读取你 X 账号关注列表的最新推文与真实配图。
2. 指定博主列表模式（App Bearer Token）：
   配置环境变量 X_BEARER_TOKEN，按 config/x_accounts.json 中的 handles 抓取推文与真实配图。
3. 零成本 RSS 桥接模式（RSSHub / 自定义 RSS）：
   配置环境变量 RSSHUB_BASE_URL（如自建 RSSHub 实例）或在 config/x_accounts.json 的 rss_feeds 中填写订阅地址。
"""

import json
import os
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Optional

import feedparser
import httpx
from bs4 import BeautifulSoup

CONFIG_PATH = Path("config/x_accounts.json")
X_API_BASE = "https://api.x.com/2"


def load_x_config() -> dict:
    if not CONFIG_PATH.exists():
        return {"handles": [], "rss_feeds": [], "max_tweets_per_handle": 4, "max_following_tweets": 30}
    try:
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"  [X] 读取 {CONFIG_PATH} 失败: {e}")
        return {"handles": [], "rss_feeds": [], "max_tweets_per_handle": 4, "max_following_tweets": 30}


def _clean_tweet_text(text: str) -> str:
    cleaned = re.sub(r"https://t\.co/\S+", "", text or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _make_title_from_tweet(handle: str, text: str) -> str:
    base = _clean_tweet_text(text)
    if len(base) <= 95:
        return base or f"@{handle} 发布新动态"
    # 优先在句末截断
    m = re.match(r"^(.{28,95}?[.!?。！？])", base)
    if m:
        return m.group(1).strip()
    return base[:92].rstrip() + "..."


def _parse_v2_tweets_payload(payload: dict) -> list[dict]:
    tweets = payload.get("data") or []
    includes = payload.get("includes") or {}
    users_by_id = {u["id"]: u for u in (includes.get("users") or []) if u.get("id")}
    media_by_key = {m["media_key"]: m for m in (includes.get("media") or []) if m.get("media_key")}

    results = []
    for tw in tweets:
        tw_id = tw.get("id")
        raw_text = tw.get("text") or ""
        # 跳过纯转推无评论或过短的回复噪音
        if raw_text.startswith("RT @") and len(raw_text) < 40:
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

        metrics = tw.get("public_metrics") or {}
        published = tw.get("created_at") or datetime.now(timezone.utc).isoformat()

        results.append({
            "id": tweet_url,
            "title": _make_title_from_tweet(handle, clean_body),
            "url": tweet_url,
            "source": f"@{handle}",
            "source_type": "x",
            "author_name": author_name,
            "published_at": published,
            "summary": clean_body[:220],
            "image": images[0] if images else None,
            "image_type": "article" if images else "none",
            "content_blocks": content_blocks,
            "category": "news",
            "tags": ["X快讯"],
            "engagement": (metrics.get("like_count", 0) or 0) + (metrics.get("retweet_count", 0) or 0) * 2,
        })

    return results


def _fetch_via_user_following(client: httpx.Client, token: str, user_id: str, max_results: int = 30) -> list[dict]:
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
        items = _parse_v2_tweets_payload(resp.json())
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
                    "max_results": max(5, min(max_per_handle, 20)),
                    "exclude": "replies,retweets",
                    "tweet.fields": "created_at,author_id,attachments,public_metrics",
                    "expansions": "author_id,attachments.media_keys",
                    "user.fields": "name,username",
                    "media.fields": "url,preview_image_url,type",
                },
                timeout=12.0,
            )
            t_resp.raise_for_status()
            parsed = _parse_v2_tweets_payload(t_resp.json())[:max_per_handle]
            print(f"  [OK] X @{clean_h}: {len(parsed)} items")
            items.extend(parsed)
        except Exception as e:
            print(f"  [SKIP] X @{clean_h} failed: {e}")
    return items


def _fetch_via_rss_bridges(
    client: httpx.Client,
    handles: list[str],
    rss_feeds: list[str],
    rsshub_base: str = "",
    max_per_handle: int = 4,
) -> list[dict]:
    feed_targets: list[tuple[str, str]] = []
    for u in rss_feeds:
        if u and u.startswith("http"):
            feed_targets.append(("X博主", u))
    if rsshub_base:
        base = rsshub_base.rstrip("/")
        for h in handles:
            clean_h = h.lstrip("@").strip()
            if clean_h:
                feed_targets.append((f"@{clean_h}", f"{base}/twitter/user/{clean_h}"))

    if not feed_targets:
        return []

    items: list[dict] = []
    for label, feed_url in feed_targets:
        print(f"Fetching [X-rss] {label} -> {feed_url}")
        try:
            resp = client.get(feed_url, timeout=12.0, follow_redirects=True)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.text)
        except Exception as e:
            print(f"  [SKIP] X RSS {label} failed: {e}")
            continue

        count = 0
        for entry in parsed.entries[:max_per_handle]:
            link = (entry.get("link") or "").strip()
            raw_html = entry.get("summary") or entry.get("description") or entry.get("title") or ""
            soup = BeautifulSoup(raw_html, "html.parser")
            text = _clean_tweet_text(soup.get_text(" ", strip=True))
            if not link or len(text) < 16:
                continue

            images = []
            for img in soup.find_all("img", src=True):
                src = img["src"].strip()
                if src.startswith("http") and "emoji" not in src.lower():
                    images.append(src)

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

            blocks: list[dict] = [{"type": "text", "content": text}]
            for img_url in images:
                blocks.append({"type": "image", "url": img_url, "alt": f"{label} 推文配图"})

            items.append({
                "id": link,
                "title": _make_title_from_tweet(label.lstrip("@"), text),
                "url": link,
                "source": label,
                "source_type": "x",
                "published_at": published,
                "summary": text[:220],
                "image": images[0] if images else None,
                "image_type": "article" if images else "none",
                "content_blocks": blocks,
                "category": "news",
                "tags": ["X快讯"],
            })
            count += 1
        print(f"  [OK] X RSS {label}: {count} items")
    return items


def fetch_x_news(client: httpx.Client) -> list[dict]:
    """根据已配置的凭据或 RSS 桥接地址抓取 X 关注的说唱音乐博主动态。"""
    cfg = load_x_config()
    user_token = os.getenv("X_USER_ACCESS_TOKEN", "").strip()
    user_id = os.getenv("X_USER_ID", "").strip()
    bearer_token = os.getenv("X_BEARER_TOKEN", "").strip()
    rsshub_base = os.getenv("RSSHUB_BASE_URL", "").strip()

    if user_token and user_id:
        return _fetch_via_user_following(
            client,
            token=user_token,
            user_id=user_id,
            max_results=int(cfg.get("max_following_tweets", 30)),
        )

    if bearer_token:
        return _fetch_via_bearer_handles(
            client,
            token=bearer_token,
            handles=cfg.get("handles") or [],
            max_per_handle=int(cfg.get("max_tweets_per_handle", 4)),
        )

    rss_feeds = cfg.get("rss_feeds") or []
    if rsshub_base or rss_feeds:
        return _fetch_via_rss_bridges(
            client,
            handles=cfg.get("handles") or [],
            rss_feeds=rss_feeds,
            rsshub_base=rsshub_base,
            max_per_handle=int(cfg.get("max_tweets_per_handle", 4)),
        )

    print("  [X] 未配置 X_USER_ACCESS_TOKEN / X_BEARER_TOKEN / RSSHUB_BASE_URL，跳过 X 博主抓取")
    return []

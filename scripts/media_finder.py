"""真实配图与封面补全工具（严禁臆想/生成假图，仅检索官方真实封面或艺人高清照片）。

检索优先级（全部免费、无需额外 API Key）：
1. 专辑/单曲封面：Apple iTunes Search API（返回 600x600 官方高清封面）
2. 艺人真实照片：
   - Deezer Public Artist Search API（返回 picture_xl 官方艺人照片）
   - Wikipedia REST Summary API（返回百科真实艺人高清肖像）
若均未精确匹配，则返回 (None, "none")，前端保持无图排版，绝不虚构图片。
"""

import re
from typing import Optional
from urllib.parse import quote

import httpx

_CACHE: dict[str, tuple[Optional[str], str]] = {}


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (text or "").lower())


def find_album_cover(
    client: httpx.Client,
    artist: str,
    album: str,
) -> tuple[Optional[str], str]:
    """通过 Apple iTunes Search API 查找真实专辑/单曲高清封面。"""
    artist_clean = (artist or "").strip()
    album_clean = (album or "").strip()
    if not album_clean and not artist_clean:
        return None, "none"

    cache_key = f"cover:{_norm(artist_clean)}:{_norm(album_clean)}"
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    query = f"{artist_clean} {album_clean}".strip()
    try:
        resp = client.get(
            "https://itunes.apple.com/search",
            params={"term": query, "media": "music", "entity": "album", "limit": 5},
            timeout=8.0,
        )
        if resp.status_code == 200:
            results = resp.json().get("results") or []
            target_artist = _norm(artist_clean)
            target_album = _norm(album_clean)
            for r in results:
                r_artist = _norm(r.get("artistName", ""))
                r_album = _norm(r.get("collectionName", ""))
                art = r.get("artworkUrl100") or r.get("artworkUrl60")
                if not art:
                    continue
                artist_ok = not target_artist or (target_artist in r_artist or r_artist in target_artist)
                album_ok = not target_album or (target_album in r_album or r_album in target_album)
                if artist_ok and album_ok:
                    hi_res = re.sub(r"/\d+x\d+bb\.", "/600x600bb.", art)
                    _CACHE[cache_key] = (hi_res, "cover")
                    return hi_res, "cover"
    except Exception:
        pass

    _CACHE[cache_key] = (None, "none")
    return None, "none"


def find_artist_photo(
    client: httpx.Client,
    artist: str,
) -> tuple[Optional[str], str]:
    """查找真实音乐人高清照片（Deezer -> Wikipedia REST API），仅在精确匹配艺人时返回。"""
    artist_clean = (artist or "").strip()
    if not artist_clean or len(artist_clean) < 2:
        return None, "none"
    # 排除多人合辑占位名
    if artist_clean.lower() in ("va", "various artists", "various"):
        return None, "none"

    # 若是多艺人合作（如 "Vic Spencer & August Fanon"），取首位主艺人
    primary = re.split(r"\s*(?:&|,|feat\.|ft\.|x|with)\s*", artist_clean, maxsplit=1, flags=re.I)[0].strip()
    if not primary:
        return None, "none"

    cache_key = f"artist:{_norm(primary)}"
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    target = _norm(primary)

    # 1) Deezer Artist Search（返回官方艺人写真，无需 API Key）
    try:
        resp = client.get(
            "https://api.deezer.com/search/artist",
            params={"q": primary, "limit": 5},
            timeout=8.0,
        )
        if resp.status_code == 200:
            for item in resp.json().get("data") or []:
                name_norm = _norm(item.get("name", ""))
                pic = item.get("picture_xl") or item.get("picture_big") or item.get("picture_medium")
                if name_norm == target and pic and "default" not in pic.lower():
                    _CACHE[cache_key] = (pic, "artist_photo")
                    return pic, "artist_photo"
    except Exception:
        pass

    # 2) Wikipedia REST Summary（兜底获取艺人真实肖像）
    for candidate_title in (f"{primary} (rapper)", primary):
        try:
            slug = quote(candidate_title.replace(" ", "_"))
            resp = client.get(
                f"https://en.wikipedia.org/api/rest_v1/page/summary/{slug}",
                timeout=8.0,
                follow_redirects=True,
            )
            if resp.status_code != 200:
                continue
            data = resp.json()
            desc = f"{data.get('description', '')} {data.get('extract', '')}".lower()
            if not any(k in desc for k in ("rapper", "hip hop", "hip-hop", "singer", "musician", "producer", "songwriter", "record")):
                continue
            img = (data.get("originalimage") or {}).get("source") or (data.get("thumbnail") or {}).get("source")
            if img and img.startswith("http") and not img.lower().endswith(".svg"):
                _CACHE[cache_key] = (img, "artist_photo")
                return img, "artist_photo"
        except Exception:
            continue

    _CACHE[cache_key] = (None, "none")
    return None, "none"


def enrich_release_image(
    client: httpx.Client,
    artist: str,
    album: str,
    existing_image: Optional[str] = None,
) -> tuple[Optional[str], str]:
    """新音乐配图逻辑：已有封面 > 搜索官方专辑封面 > 搜索音乐人真实照片替代 > None。"""
    if existing_image:
        return existing_image, "cover"

    cover_url, kind = find_album_cover(client, artist, album)
    if cover_url:
        return cover_url, kind

    photo_url, kind = find_artist_photo(client, artist)
    if photo_url:
        return photo_url, kind

    return None, "none"

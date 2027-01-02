"""真实配图与封面补全工具（严禁臆想/生成假图，仅检索官方真实封面或艺人高清照片）。

专辑/单曲封面检索优先级：
1. Discogs Official API（配置环境变量 DISCOGS_TOKEN 时最优先，返回 i.discogs.com 真实唱片封面）
2. Apple iTunes Search API（免费免 Key，自动去除 Deluxe/Anniversary 等后缀二次匹配，返回 600x600 官方高清封面）
3. Deezer Album Search API（免费免 Key，返回 1000x1000 官方专辑封面）
4. MusicBrainz + Cover Art Archive（免费免 Key 兜底）
5. 原站详情页高清封面（若由抓取器提供）
6. 艺人真实照片兜底（Deezer Artist -> Wikipedia REST Summary）
若均未精确匹配，则返回 (None, "none")，前端保持优雅黑胶占位，绝不虚构图片。
"""

import json
import math
import os
import re
import time
import unicodedata
from typing import Optional
from urllib.parse import quote

import httpx

_CACHE: dict[str, tuple[Optional[str], str]] = {}

USER_AGENT = "DopeMusicCN/1.0 (+https://cuixuemeng2019-prog.github.io/rap-hunt/)"

EDITION_BRACKET_RE = re.compile(
    r"[\(\[]\s*(?:[^)\]]*?(?:deluxe|expanded|anniversary|remaster(?:ed)?|edition|version|bonus|chopped|screwed|instrumental|explicit|clean|ep|lp|mixtape|single|album|320\s*kbps|itunes|flac|(?:19|20)\d{2})[^)\]]*)\s*[\)\]]",
    re.I,
)
EDITION_TAIL_RE = re.compile(
    r"\b(?:\d+\s*(?:th|st|nd|rd)?\s*(?:year|yr)?\s*anniversary|deluxe|expanded|remaster(?:ed)?|collector'?s|special|complete|reissue|bonus\s*tracks?)\b.*$",
    re.I,
)


ARTIST_SPLIT_RE = re.compile(
    r"(?:\s+(?:x|&|and|feat\.?|ft\.?|with|vs\.?|×)\s+|\s*[,/&+]\s*)",
    re.I,
)


_CJK_CHAR_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
_CJK_SPAN_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]+")
_LATIN_SPAN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9'&._$-]*(?:\s+[A-Za-z0-9'&._$-]+)*")


def _ascii_fold(text: str) -> str:
    return unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii")


def _norm(text: str) -> str:
    """归一化字符串：去除拉丁重音与标点，完整保留中文汉字与英文字母数字。"""
    nfkd = unicodedata.normalize("NFKD", text or "")
    stripped = "".join(ch for ch in nfkd if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9\u4e00-\u9fff\u3400-\u4dbf]+", "", stripped.lower())


def _all_artists(artist: str) -> list[str]:
    s = (artist or "").strip()
    if not s:
        return []
    s = re.sub(r"\([^)]*\)", " ", s).strip()
    parts = [p.strip() for p in ARTIST_SPLIT_RE.split(s) if p and p.strip()]
    expanded: list[str] = []
    for p in parts:
        expanded.append(p)
        # 兼容中英混排艺名（如 "法老 Pharaoh"、"GAI周延"、"功夫胖 Kungfu-Pen"）
        if _CJK_CHAR_RE.search(p) and re.search(r"[A-Za-z]", p):
            for cjk in _CJK_SPAN_RE.findall(p):
                if len(cjk) >= 2:
                    expanded.append(cjk)
            for lat in _LATIN_SPAN_RE.findall(p):
                if len(_norm(lat)) >= 2:
                    expanded.append(lat.strip())
    out: list[str] = []
    seen: set[str] = set()
    for p in expanded:
        k = _norm(p)
        if k and k not in seen:
            seen.add(k)
            out.append(p)
    return out or ([s] if s else [])


def _primary_artist(artist: str) -> str:
    parts = _all_artists(artist)
    return parts[0] if parts else (artist or "").strip()


def _strip_edition(album: str) -> str:
    s = (album or "").strip()
    if not s:
        return ""
    s = EDITION_BRACKET_RE.sub(" ", s)
    s = EDITION_TAIL_RE.sub(" ", s)
    s = re.sub(r"\s*[-–—:/|]+\s*$", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _strip_subtitle(album: str) -> str:
    s = _strip_edition(album)
    if ":" in s:
        head = s.split(":", 1)[0].strip()
        if len(_norm(head)) >= 2:
            return head
    # 兼容中文专辑带英文括号副标题，如 "全家福 (My Family Picture)" -> "全家福"
    if _CJK_CHAR_RE.search(s):
        no_paren = re.sub(r"\s*[\(\[（【][^)\]）】]*[\)\]）】]", "", s).strip()
        if len(_norm(no_paren)) >= 2 and no_paren != s:
            return no_paren
    return s


def _artist_matches(target_artist: str, candidate_artist: str) -> bool:
    if not (target_artist or "").strip():
        return True
    t_full = _norm(target_artist)
    c_norm = _norm(candidate_artist)
    if not t_full or not c_norm:
        return False
    if t_full in c_norm or c_norm in t_full:
        return True
    for part in _all_artists(target_artist):
        p_norm = _norm(part)
        if not p_norm:
            continue
        if len(p_norm) >= 2 and (p_norm in c_norm or c_norm in p_norm):
            return True
        if len(p_norm) == 1 and p_norm == c_norm:
            return True
    return False


def _album_matches(target_album: str, candidate_album: str) -> bool:
    if not (target_album or "").strip():
        return True
    t_full = _norm(target_album)
    t_base = _norm(_strip_edition(target_album))
    t_sub = _norm(_strip_subtitle(target_album))
    c_full = _norm(candidate_album)
    c_base = _norm(_strip_edition(candidate_album))
    c_sub = _norm(_strip_subtitle(candidate_album))
    if not t_full or not c_full:
        return False
    t_vals = [v for v in (t_full, t_base, t_sub) if v]
    c_vals = [v for v in (c_full, c_base, c_sub) if v]
    for tv in t_vals:
        for cv in c_vals:
            # 精确相等：支持短标题（如 "45"、"X"、"G$"、"最高"）
            if tv == cv:
                return True
            tv_has_cjk = bool(_CJK_CHAR_RE.search(tv))
            cv_has_cjk = bool(_CJK_CHAR_RE.search(cv))
            if tv_has_cjk and cv_has_cjk:
                if min(len(tv), len(cv)) >= 2 and (tv in cv or cv in tv):
                    return True
                # 兼容简繁单字差异（如 "被救贖" vs "被救赎saved"）
                t_cjk = "".join(_CJK_SPAN_RE.findall(tv))
                c_cjk = "".join(_CJK_SPAN_RE.findall(cv))
                if len(t_cjk) >= 3 and len(c_cjk) >= 3:
                    common = sum(1 for ch in set(t_cjk) if ch in c_cjk)
                    if common >= max(2, min(len(set(t_cjk)), len(set(c_cjk))) - 1):
                        return True
            elif len(tv) >= 3 and len(cv) >= 3 and (tv in cv or cv in tv):
                return True
    return False


def _query_variants(artist: str, album: str) -> list[tuple[str, str]]:
    """构造（完整标题 -> 去除版本/副标题 -> 各合作艺人+基础专辑名 -> 去重艺名前缀）去重查询序列。"""
    a_clean = re.sub(r"\([^)]*\)", " ", (artist or "")).strip()
    a_clean = re.sub(r"\s+", " ", a_clean)
    b_clean = (album or "").strip()
    b_base = _strip_edition(b_clean)
    b_sub = _strip_subtitle(b_clean)
    b_ascii = re.sub(r"[^\w\s]", " ", _ascii_fold(b_base)).strip()
    b_ascii = re.sub(r"\s+", " ", b_ascii)
    artists = _all_artists(artist)
    a_prim = artists[0] if artists else a_clean

    # 去除专辑名开头的重复艺名前缀（如 "The Alchemist Museum Of Sound" -> "Museum Of Sound"）
    b_no_artist = b_base
    if a_prim and b_base.lower().startswith(a_prim.lower() + " "):
        trimmed = b_base[len(a_prim):].strip(" -–—:")
        if len(_norm(trimmed)) >= 4:
            b_no_artist = trimmed

    candidates: list[tuple[str, str]] = [
        (a_clean, b_clean),
        (a_clean, b_base),
        (a_prim, b_base),
        (a_prim, b_sub),
        (a_prim, b_no_artist),
    ]
    if b_ascii:
        candidates.append((a_prim, b_ascii))
    for extra_a in artists[1:4]:
        candidates.append((extra_a, b_base))
        if b_sub != b_base:
            candidates.append((extra_a, b_sub))

    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for a, b in candidates:
        a = (a or "").strip()
        b = (b or "").strip()
        if not b:
            continue
        q = f"{a} {b}".strip()
        key = _norm(q)
        if q and key and key not in seen:
            seen.add(key)
            out.append((a, b))
    return out


def find_discogs_cover(
    client: httpx.Client,
    artist: str,
    album: str,
) -> tuple[Optional[str], str]:
    """通过 Discogs Official API 搜索真实唱片封面（需配置 DISCOGS_TOKEN）。"""
    token = os.getenv("DISCOGS_TOKEN", "").strip()
    if not token:
        return None, "none"

    artist_clean = (artist or "").strip()
    album_clean = (album or "").strip()
    if not album_clean and not artist_clean:
        return None, "none"

    cache_key = f"discogs:{_norm(artist_clean)}:{_norm(album_clean)}"
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    headers = {
        "User-Agent": USER_AGENT,
        "Authorization": f"Discogs token={token}",
        "Accept": "application/json",
    }

    for q_artist, q_album in _query_variants(artist_clean, album_clean):
        params: dict[str, str | int] = {"type": "release", "per_page": 6}
        if q_artist and q_album:
            params["artist"] = q_artist
            params["release_title"] = q_album
        else:
            params["q"] = f"{q_artist} {q_album}".strip()

        try:
            resp = client.get(
                "https://api.discogs.com/database/search",
                params=params,
                headers=headers,
                timeout=10.0,
            )
            if resp.status_code == 401:
                # Token 无效时避免重复无效请求
                break
            if resp.status_code != 200:
                continue
            results = resp.json().get("results") or []
            for r in results:
                cover = (r.get("cover_image") or "").strip()
                if not cover or "spacer.gif" in cover.lower() or not cover.startswith("http"):
                    continue
                r_title = r.get("title") or ""
                if " - " in r_title:
                    r_artist, r_album = r_title.split(" - ", 1)
                else:
                    r_artist, r_album = r_title, r_title
                if _artist_matches(artist_clean, r_artist) and _album_matches(album_clean, r_album):
                    _CACHE[cache_key] = (cover, "cover")
                    return cover, "cover"
        except Exception:
            continue

    _CACHE[cache_key] = (None, "none")
    return None, "none"


def find_itunes_cover(
    client: httpx.Client,
    artist: str,
    album: str,
) -> tuple[Optional[str], str]:
    """通过 Apple iTunes Search API 查找 600x600 官方高清专辑封面。"""
    artist_clean = (artist or "").strip()
    album_clean = (album or "").strip()
    if not album_clean and not artist_clean:
        return None, "none"

    for q_artist, q_album in _query_variants(artist_clean, album_clean):
        query = f"{q_artist} {q_album}".strip()
        try:
            resp = client.get(
                "https://itunes.apple.com/search",
                params={"term": query, "media": "music", "entity": "album", "limit": 6},
                timeout=8.0,
            )
            if resp.status_code != 200:
                continue
            results = resp.json().get("results") or []
            for r in results:
                art = r.get("artworkUrl100") or r.get("artworkUrl60")
                if not art:
                    continue
                if _artist_matches(artist_clean, r.get("artistName", "")) and _album_matches(
                    album_clean, r.get("collectionName", "")
                ):
                    hi_res = re.sub(r"/\d+x\d+bb\.", "/600x600bb.", art)
                    return hi_res, "cover"
        except Exception:
            continue

    return None, "none"


def find_deezer_cover(
    client: httpx.Client,
    artist: str,
    album: str,
) -> tuple[Optional[str], str]:
    """通过 Deezer Album Search API 查找 1000x1000 官方专辑封面（免费免 Key）。"""
    artist_clean = (artist or "").strip()
    album_clean = (album or "").strip()
    if not album_clean and not artist_clean:
        return None, "none"

    for q_artist, q_album in _query_variants(artist_clean, album_clean):
        query = f"{q_artist} {q_album}".strip()
        try:
            resp = client.get(
                "https://api.deezer.com/search/album",
                params={"q": query, "limit": 6},
                timeout=8.0,
            )
            if resp.status_code != 200:
                continue
            results = resp.json().get("data") or []
            for r in results:
                cover = r.get("cover_xl") or r.get("cover_big") or r.get("cover_medium")
                if not cover or "default" in cover.lower():
                    continue
                r_artist = (r.get("artist") or {}).get("name", "")
                r_album = r.get("title", "")
                if _artist_matches(artist_clean, r_artist) and _album_matches(album_clean, r_album):
                    return cover, "cover"
        except Exception:
            continue

    return None, "none"


def find_caa_cover(
    client: httpx.Client,
    artist: str,
    album: str,
) -> tuple[Optional[str], str]:
    """通过 MusicBrainz + Cover Art Archive 兜底检索官方专辑封面。"""
    artist_clean = _primary_artist(artist)
    album_clean = _strip_edition(album) or (album or "").strip()
    if not album_clean or not artist_clean:
        return None, "none"

    try:
        query = f'artist:"{artist_clean}" AND releasegroup:"{album_clean}"'
        resp = client.get(
            "https://musicbrainz.org/ws/2/release-group",
            params={"query": query, "fmt": "json", "limit": 3},
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            timeout=6.0,
        )
        if resp.status_code != 200:
            return None, "none"
        for rg in resp.json().get("release-groups") or []:
            mbid = rg.get("id")
            if not mbid or not _album_matches(album, rg.get("title", "")):
                continue
            caa_url = f"https://coverartarchive.org/release-group/{mbid}/front-500"
            head = client.head(caa_url, headers={"User-Agent": USER_AGENT}, timeout=6.0, follow_redirects=True)
            if head.status_code == 200 and str(head.url).startswith("http"):
                return str(head.url), "cover"
    except Exception:
        pass

    return None, "none"


def find_album_cover(
    client: httpx.Client,
    artist: str,
    album: str,
) -> tuple[Optional[str], str]:
    """按优先级多路检索官方专辑封面：Discogs -> Apple iTunes -> Deezer -> Cover Art Archive。"""
    artist_clean = (artist or "").strip()
    album_clean = (album or "").strip()
    if not album_clean and not artist_clean:
        return None, "none"

    cache_key = f"cover:{_norm(artist_clean)}:{_norm(album_clean)}"
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    for finder in (find_discogs_cover, find_itunes_cover, find_deezer_cover, find_caa_cover):
        cover_url, kind = finder(client, artist_clean, album_clean)
        if cover_url:
            _CACHE[cache_key] = (cover_url, kind)
            return cover_url, kind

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
    if artist_clean.lower() in ("va", "various artists", "various"):
        return None, "none"

    primary = _primary_artist(artist_clean)
    if not primary:
        return None, "none"

    cache_key = f"artist:{_norm(primary)}"
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    target = _norm(primary)

    # 1) Deezer Artist Search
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
                if name_norm == target and pic and "default" not in pic.lower() and "/artist//" not in pic.lower():
                    _CACHE[cache_key] = (pic, "artist_photo")
                    return pic, "artist_photo"
    except Exception:
        pass

    # 2) Wikipedia REST Summary
    for candidate_title in (f"{primary} (rapper)", primary):
        try:
            slug = quote(candidate_title.replace(" ", "_"))
            resp = client.get(
                f"https://en.wikipedia.org/api/rest_v1/page/summary/{slug}",
                headers={"User-Agent": USER_AGENT},
                timeout=8.0,
                follow_redirects=True,
            )
            if resp.status_code != 200:
                continue
            data = resp.json()
            desc = f"{data.get('description', '')} {data.get('extract', '')}".lower()
            if not any(
                k in desc
                for k in ("rapper", "hip hop", "hip-hop", "singer", "musician", "producer", "songwriter", "record")
            ):
                continue
            img = (data.get("originalimage") or {}).get("source") or (data.get("thumbnail") or {}).get("source")
            if img and img.startswith("http") and not img.lower().endswith(".svg"):
                _CACHE[cache_key] = (img, "artist_photo")
                return img, "artist_photo"
        except Exception:
            continue

    _CACHE[cache_key] = (None, "none")
    return None, "none"


def find_spotify_album_cover(client: httpx.Client, spotify_id: str) -> Optional[str]:
    """若已有 Spotify 专辑 ID，拉取 Spotify 官方全球 CDN 高清封面（i.scdn.co）。"""
    sp_id = (spotify_id or "").strip()
    if not sp_id:
        return None
    cache_key = ("spotify_cover", sp_id)
    if cache_key in _CACHE:
        return _CACHE[cache_key][0]
    token = _get_spotify_access_token(client)
    if not token:
        return None
    try:
        resp = client.get(
            f"https://api.spotify.com/v1/albums/{sp_id}",
            headers={"Authorization": f"Bearer {token}"},
            timeout=8.0,
        )
        if resp.status_code == 200:
            imgs = resp.json().get("images") or []
            for img in imgs:
                u = (img.get("url") or "").strip()
                if u.startswith("http"):
                    _CACHE[cache_key] = (u, "cover")
                    return u
    except Exception:
        pass
    _CACHE[cache_key] = (None, "none")
    return None


def enrich_release_image(
    client: httpx.Client,
    artist: str,
    album: str,
    existing_image: Optional[str] = None,
    existing_image_type: str = "none",
    fallback_cover: Optional[str] = None,
    spotify_id: Optional[str] = None,
) -> tuple[Optional[str], str]:
    """新音乐配图逻辑：Discogs/官方高清专辑封面 > Spotify 官方封面 > 原文详情封面 > 已有封面 > 艺人照片 > None。"""
    has_discogs_token = bool(os.getenv("DISCOGS_TOKEN", "").strip())

    # 仅当已有来自全球 CDN 的官方高清封面（非原站热链/缩略图，且无需升级为 Discogs）时直接复用
    is_origin_host = bool(
        existing_image
        and any(h in existing_image.lower() for h in ("hiphopa.net", "respecta.is", "/thumbs/"))
    )
    if (
        existing_image
        and existing_image_type == "cover"
        and not is_origin_host
        and (not has_discogs_token or "i.discogs.com" in existing_image)
    ):
        return existing_image, "cover"

    cover_url, kind = find_album_cover(client, artist, album)
    if cover_url:
        return cover_url, kind

    if spotify_id:
        sp_cover = find_spotify_album_cover(client, spotify_id)
        if sp_cover:
            return sp_cover, "cover"

    if fallback_cover:
        return fallback_cover, "cover"

    if existing_image and existing_image_type == "cover":
        return existing_image, "cover"

    photo_url, kind = find_artist_photo(client, artist)
    if photo_url:
        return photo_url, kind

    if existing_image:
        return existing_image, existing_image_type or "artist_photo"

    return None, "none"


_SPOTIFY_TOKEN_CACHE: dict[str, object] = {"token": None, "expires_at": 0.0}


def _get_spotify_access_token(client: httpx.Client) -> Optional[str]:
    """若配置了 SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET，获取 Client Credentials 令牌。"""
    cid = os.getenv("SPOTIFY_CLIENT_ID", "").strip()
    csec = os.getenv("SPOTIFY_CLIENT_SECRET", "").strip()
    if not cid or not csec:
        return None
    now = time.time()
    if _SPOTIFY_TOKEN_CACHE["token"] and float(_SPOTIFY_TOKEN_CACHE["expires_at"]) > now + 30:
        return str(_SPOTIFY_TOKEN_CACHE["token"])
    try:
        resp = client.post(
            "https://accounts.spotify.com/api/token",
            data={"grant_type": "client_credentials"},
            auth=(cid, csec),
            timeout=8.0,
        )
        if resp.status_code == 200:
            data = resp.json()
            tok = data.get("access_token")
            exp = int(data.get("expires_in") or 3600)
            if tok:
                _SPOTIFY_TOKEN_CACHE["token"] = tok
                _SPOTIFY_TOKEN_CACHE["expires_at"] = now + exp
                return tok
    except Exception:
        pass
    return None


def find_spotify_album(client: httpx.Client, artist: str, album: str) -> tuple[Optional[str], Optional[str]]:
    """
    检索专辑在 Spotify 上的精确链接与 ID，返回 (spotify_url, spotify_id)。
    1. 若配置了 SPOTIFY_CLIENT_ID/SECRET，使用 Spotify Web API 精确匹配；
    2. 否则尝试 MusicBrainz release-group / release 的 url-rels 免费公开关联。
    """
    if not artist or not album:
        return None, None
    cache_key = ("spotify_album", _norm(artist), _norm(album))
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    # 1) Spotify Web API (when credentials provided)
    token = _get_spotify_access_token(client)
    if token:
        queries: list[str] = []
        for q_artist, q_album in _query_variants(artist, album):
            queries.append(f'album:"{q_album}" artist:"{q_artist}"')
            queries.append(f"{q_artist} {q_album}")
        b_base = _strip_subtitle(album)
        if len(_norm(b_base)) >= 6:
            queries.append(b_base)
        seen_q: set[str] = set()
        for q in queries:
            if q in seen_q:
                continue
            seen_q.add(q)
            try:
                resp = client.get(
                    "https://api.spotify.com/v1/search",
                    params={"q": q, "type": "album", "limit": 10},
                    headers={"Authorization": f"Bearer {token}"},
                    timeout=8.0,
                )
                if resp.status_code == 429:
                    time.sleep(1.5)
                    continue
                if resp.status_code != 200:
                    continue
                items = ((resp.json().get("albums") or {}).get("items")) or []
                for it in items:
                    cand_album = it.get("name") or ""
                    cand_artists = ", ".join(a.get("name") or "" for a in (it.get("artists") or []))
                    sp_id = (it.get("id") or "").strip()
                    sp_url = ((it.get("external_urls") or {}).get("spotify") or "").strip()
                    if sp_id and _artist_matches(artist, cand_artists) and _album_matches(album, cand_album):
                        res = (sp_url or f"https://open.spotify.com/album/{sp_id}", sp_id)
                        _CACHE[cache_key] = res
                        return res
            except Exception:
                continue

    # 2) MusicBrainz url-rels fallback (free, no key)
    try:
        p_artist = _primary_artist(artist)
        p_album = _strip_edition(album) or album
        resp = client.get(
            "https://musicbrainz.org/ws/2/release/",
            params={
                "query": f'release:"{p_album}" AND artist:"{p_artist}"',
                "limit": 3,
                "fmt": "json",
            },
            headers={"User-Agent": "DopeMusicCN/1.0 (https://github.com/cuixuemeng2019-prog/rap-hunt)"},
            timeout=6.0,
        )
        if resp.status_code == 200:
            for rel in (resp.json().get("releases") or [])[:2]:
                mbid = rel.get("id")
                if not mbid:
                    continue
                r2 = client.get(
                    f"https://musicbrainz.org/ws/2/release/{mbid}",
                    params={"inc": "url-rels", "fmt": "json"},
                    headers={"User-Agent": "DopeMusicCN/1.0 (https://github.com/cuixuemeng2019-prog/rap-hunt)"},
                    timeout=6.0,
                )
                if r2.status_code != 200:
                    continue
                for rlink in r2.json().get("relations") or []:
                    u = ((rlink.get("url") or {}).get("resource") or "").strip()
                    m = re.search(r"open\.spotify\.com/album/([A-Za-z0-9]{22})", u)
                    if m:
                        sp_id = m.group(1)
                        res = (f"https://open.spotify.com/album/{sp_id}", sp_id)
                        _CACHE[cache_key] = res
                        return res
    except Exception:
        pass

    _CACHE[cache_key] = (None, None)
    return None, None


def find_apple_music_album(client: httpx.Client, artist: str, album: str) -> tuple[Optional[str], Optional[str]]:
    """通过免费的 Apple iTunes Search API 精确检索专辑在 Apple Music 上的直达链接与 ID。"""
    if not artist or not album:
        return None, None
    cache_key = ("apple_music_album", _norm(artist), _norm(album))
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    for q_artist, q_album in _query_variants(artist, album):
        try:
            time.sleep(0.35)
            resp = client.get(
                "https://itunes.apple.com/search",
                params={"term": f"{q_artist} {q_album}", "entity": "album", "limit": 8},
                timeout=8.0,
            )
            if resp.status_code in (403, 429):
                time.sleep(1.5)
                resp = client.get(
                    "https://itunes.apple.com/search",
                    params={"term": f"{q_artist} {q_album}", "entity": "album", "limit": 8},
                    timeout=8.0,
                )
            if resp.status_code != 200:
                continue
            for row in resp.json().get("results") or []:
                cand_artist = row.get("artistName") or ""
                cand_album = row.get("collectionName") or ""
                view_url = (row.get("collectionViewUrl") or "").strip()
                col_id = str(row.get("collectionId") or "").strip()
                if view_url and _artist_matches(artist, cand_artist) and _album_matches(album, cand_album):
                    clean_url = re.sub(r"[?&]uo=\d+", "", view_url).rstrip("?&")
                    res = (clean_url, col_id or None)
                    _CACHE[cache_key] = res
                    return res
        except Exception:
            continue

    _CACHE[cache_key] = (None, None)
    return None, None


def find_netease_album(client: httpx.Client, artist: str, album: str) -> tuple[Optional[str], Optional[str]]:
    """通过网易云音乐公开专辑检索接口精确匹配专辑，返回 (netease_url, netease_id)；未搜到则返回 (None, None)。"""
    if not artist or not album:
        return None, None
    cache_key = ("netease_album", _norm(artist), _norm(album))
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    ne_queries: list[str] = [f"{q_artist} {q_album}".strip() for q_artist, q_album in _query_variants(artist, album)]
    b_base = _strip_subtitle(album)
    if len(_norm(b_base)) >= 6:
        ne_queries.append(b_base)

    seen_ne: set[str] = set()
    for q_str in ne_queries:
        if not q_str or q_str in seen_ne:
            continue
        seen_ne.add(q_str)
        try:
            time.sleep(0.25)
            resp = client.post(
                "https://music.163.com/api/cloudsearch/pc",
                data={"s": q_str, "type": "10", "limit": "10", "offset": "0"},
                headers={"Referer": "https://music.163.com/"},
                timeout=8.0,
            )
            if resp.status_code != 200:
                continue
            data = resp.json()
            albums = ((data.get("result") or {}).get("albums")) or []
            for row in albums:
                cand_album = (row.get("name") or "").strip()
                cand_artists_list = [
                    (a.get("name") or "").strip()
                    for a in (row.get("artists") or [])
                    if isinstance(a, dict) and a.get("name")
                ]
                main_artist = ((row.get("artist") or {}).get("name") or "").strip()
                if main_artist and main_artist not in cand_artists_list:
                    cand_artists_list.insert(0, main_artist)
                cand_artist_str = ", ".join(cand_artists_list)
                alb_id = str(row.get("id") or "").strip()
                if alb_id and _artist_matches(artist, cand_artist_str) and _album_matches(album, cand_album):
                    res = (f"https://music.163.com/#/album?id={alb_id}", alb_id)
                    _CACHE[cache_key] = res
                    return res
        except Exception:
            continue

    _CACHE[cache_key] = (None, None)
    return None, None


_EMBED_NOISE_BRACKET_RE = re.compile(
    r"[\(\[]\s*[^)\]]*?(?:official(?:\s+(?:hd|4k|music|lyric|audio|visual\w*))?\s*(?:video|audio|mv)?|"
    r"music\s+video|lyric\s+video|audio|visualizer|hd|4k|prod\.?[^)\]]*|explicit|clean|live|remaster\w*|hq|mv)[^)\]]*[\)\]]",
    re.I,
)
_EMBED_FEAT_RE = re.compile(r"\s*[\(\[]?\s*(?:feat\.?|ft\.?|featuring)\s+[^)\]]+[\)\]]?", re.I)
_SPOTIFY_EMBED_URL_RE = re.compile(r"open\.spotify\.com/(?:embed/)?(track|album)/([A-Za-z0-9]{10,})", re.I)
_YT_EMBED_ID_RE = re.compile(r"(?:youtube\.com/embed/|youtu\.be/|youtube\.com/watch\?v=)([A-Za-z0-9_-]{11})", re.I)


def _clean_embed_title(raw: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    s = re.sub(r"^Spotify\s+Embed\s*:\s*", "", s, flags=re.I).strip()
    s = _EMBED_NOISE_BRACKET_RE.sub(" ", s)
    s = re.sub(r"\s*\|\s*[^|]{0,40}$", "", s)
    s = re.sub(r"\s+", " ", s).strip(" -–—:|\"'“”‘’")
    return s


def _track_matches(target_track: str, candidate_track: str) -> bool:
    t_full = _norm(target_track)
    t_clean = _norm(_EMBED_FEAT_RE.sub(" ", target_track))
    c_full = _norm(candidate_track)
    c_clean = _norm(_EMBED_FEAT_RE.sub(" ", candidate_track))
    if not t_full or not c_full:
        return False
    for tv in (t_full, t_clean):
        if not tv or len(tv) < 2:
            continue
        for cv in (c_full, c_clean):
            if not cv or len(cv) < 2:
                continue
            if tv == cv:
                return True
            if min(len(tv), len(cv)) >= 5 and (tv in cv or cv in tv):
                return True
    return False


def _fetch_youtube_oembed_title(client: httpx.Client, video_id: str) -> str:
    cache_key = ("yt_oembed", video_id)
    if cache_key in _CACHE:
        return str(_CACHE[cache_key] or "")
    try:
        resp = client.get(
            "https://www.youtube.com/oembed",
            params={"url": f"https://www.youtube.com/watch?v={video_id}", "format": "json"},
            timeout=6.0,
        )
        if resp.status_code == 200:
            title = str((resp.json() or {}).get("title") or "").strip()
            _CACHE[cache_key] = title
            return title
    except Exception:
        pass
    _CACHE[cache_key] = ""
    return ""


def find_netease_track(
    client: httpx.Client,
    artist: str,
    track: str,
) -> tuple[Optional[str], Optional[str], str, str]:
    """通过网易云音乐公开单曲检索接口精确匹配歌曲，返回 (url, song_id, title, artist)。"""
    if not track:
        return None, None, "", ""
    cache_key = ("netease_track", _norm(artist), _norm(track))
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    clean_track = _EMBED_FEAT_RE.sub(" ", track).strip() or track
    p_artist = _primary_artist(artist) if artist else ""
    queries: list[str] = []
    if artist:
        queries.append(f"{artist} {clean_track}".strip())
    if p_artist and _norm(p_artist) != _norm(artist):
        queries.append(f"{p_artist} {clean_track}".strip())
    if not artist and len(_norm(clean_track)) >= 4:
        queries.append(clean_track)

    seen_q: set[str] = set()
    for q_str in queries:
        if not q_str or q_str in seen_q:
            continue
        seen_q.add(q_str)
        try:
            time.sleep(0.2)
            resp = client.post(
                "https://music.163.com/api/cloudsearch/pc",
                data={"s": q_str, "type": "1", "limit": "10", "offset": "0"},
                headers={"Referer": "https://music.163.com/"},
                timeout=8.0,
            )
            if resp.status_code != 200:
                continue
            songs = (((resp.json() or {}).get("result") or {}).get("songs")) or []
            for row in songs:
                cand_name = (row.get("name") or "").strip()
                cand_artists = [
                    (a.get("name") or "").strip()
                    for a in (row.get("ar") or row.get("artists") or [])
                    if isinstance(a, dict) and a.get("name")
                ]
                cand_artist_str = ", ".join(cand_artists)
                song_id = str(row.get("id") or "").strip()
                if song_id and _artist_matches(artist, cand_artist_str) and _track_matches(track, cand_name):
                    res = (
                        f"https://music.163.com/#/song?id={song_id}",
                        song_id,
                        cand_name,
                        cand_artist_str or artist,
                    )
                    _CACHE[cache_key] = res
                    return res
        except Exception:
            continue

    res = (None, None, "", "")
    _CACHE[cache_key] = res
    return res


def find_spotify_track(
    client: httpx.Client,
    artist: str,
    track: str,
) -> tuple[Optional[str], Optional[str], str, str]:
    """通过 Spotify Web API 检索单曲，返回 (spotify_url, track_id, title, artist)。"""
    if not track:
        return None, None, "", ""
    cache_key = ("spotify_track", _norm(artist), _norm(track))
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    token = _get_spotify_access_token(client)
    if not token:
        res = (None, None, "", "")
        _CACHE[cache_key] = res
        return res

    clean_track = _EMBED_FEAT_RE.sub(" ", track).strip() or track
    p_artist = _primary_artist(artist) if artist else ""
    queries: list[str] = []
    if artist:
        queries.append(f'track:"{clean_track}" artist:"{p_artist or artist}"')
        queries.append(f"{p_artist or artist} {clean_track}".strip())
    elif len(_norm(clean_track)) >= 4:
        queries.append(clean_track)

    seen_q: set[str] = set()
    for q in queries:
        if not q or q in seen_q:
            continue
        seen_q.add(q)
        try:
            resp = client.get(
                "https://api.spotify.com/v1/search",
                params={"q": q, "type": "track", "limit": 10},
                headers={"Authorization": f"Bearer {token}"},
                timeout=8.0,
            )
            if resp.status_code == 429:
                time.sleep(1.5)
                continue
            if resp.status_code != 200:
                continue
            items = (((resp.json() or {}).get("tracks") or {}).get("items")) or []
            for it in items:
                cand_name = (it.get("name") or "").strip()
                cand_artists = ", ".join(a.get("name") or "" for a in (it.get("artists") or []))
                sp_id = (it.get("id") or "").strip()
                sp_url = ((it.get("external_urls") or {}).get("spotify") or "").strip()
                if sp_id and _artist_matches(artist, cand_artists) and _track_matches(track, cand_name):
                    res = (
                        sp_url or f"https://open.spotify.com/track/{sp_id}",
                        sp_id,
                        cand_name,
                        cand_artists or artist,
                    )
                    _CACHE[cache_key] = res
                    return res
        except Exception:
            continue

    res = (None, None, "", "")
    _CACHE[cache_key] = res
    return res


def find_embedded_music_card(
    client: httpx.Client,
    raw_title: str = "",
    default_artist: str = "",
    embed_src: str = "",
) -> Optional[dict]:
    """
    将乐评正文中的 YouTube / Spotify / Bandcamp 嵌入音乐替换为国内可访问的试听卡片：
    1. 优先匹配网易云音乐（单曲或专辑）
    2. 网易云音乐无匹配时，回退嵌入 Spotify 试听卡片
    """
    src_str = str(embed_src or "").strip()
    sp_match = _SPOTIFY_EMBED_URL_RE.search(src_str)
    sp_direct_kind = sp_match.group(1).lower() if sp_match else ""
    sp_direct_id = sp_match.group(2) if sp_match else ""

    title_str = str(raw_title or "").strip()
    if not title_str and src_str:
        yt_m = _YT_EMBED_ID_RE.search(src_str)
        if yt_m:
            title_str = _fetch_youtube_oembed_title(client, yt_m.group(1))

    cleaned = _clean_embed_title(title_str)
    artist = ""
    name = cleaned
    for sep in (" - ", " – ", " — "):
        if sep in cleaned:
            left, right = cleaned.split(sep, 1)
            if left.strip() and right.strip():
                artist = left.strip()
                name = right.strip()
                break
    if not artist and default_artist:
        artist = default_artist.strip()

    is_album = sp_direct_kind == "album"

    # 1) 优先网易云音乐
    if name:
        if is_album and artist:
            ne_url, ne_id = find_netease_album(client, artist, name)
            if ne_url and ne_id:
                return {
                    "type": "music_embed",
                    "platform": "netease",
                    "kind": "album",
                    "id": ne_id,
                    "url": ne_url,
                    "title": name,
                    "artist": artist,
                }
        else:
            ne_url, ne_id, ne_title, ne_artist = find_netease_track(client, artist, name)
            if ne_url and ne_id:
                return {
                    "type": "music_embed",
                    "platform": "netease",
                    "kind": "track",
                    "id": ne_id,
                    "url": ne_url,
                    "title": ne_title or name,
                    "artist": ne_artist or artist,
                }
            if artist:
                ne_alb_url, ne_alb_id = find_netease_album(client, artist, name)
                if ne_alb_url and ne_alb_id:
                    return {
                        "type": "music_embed",
                        "platform": "netease",
                        "kind": "album",
                        "id": ne_alb_id,
                        "url": ne_alb_url,
                        "title": name,
                        "artist": artist,
                    }

    # 2) 网易云未搜到，回退 Spotify
    if sp_direct_id and sp_direct_kind in ("track", "album"):
        return {
            "type": "music_embed",
            "platform": "spotify",
            "kind": sp_direct_kind,
            "id": sp_direct_id,
            "url": f"https://open.spotify.com/{sp_direct_kind}/{sp_direct_id}",
            "title": name or cleaned or "Spotify",
            "artist": artist,
        }

    if name:
        if is_album and artist:
            sp_url, sp_id = find_spotify_album(client, artist, name)
            if sp_url and sp_id:
                return {
                    "type": "music_embed",
                    "platform": "spotify",
                    "kind": "album",
                    "id": sp_id,
                    "url": sp_url,
                    "title": name,
                    "artist": artist,
                }
        else:
            sp_url, sp_id, sp_title, sp_artist = find_spotify_track(client, artist, name)
            if sp_url and sp_id:
                return {
                    "type": "music_embed",
                    "platform": "spotify",
                    "kind": "track",
                    "id": sp_id,
                    "url": sp_url,
                    "title": sp_title or name,
                    "artist": sp_artist or artist,
                }

    return None


_YT_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
    "Cookie": "SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb",
}

_URL_RE = re.compile(r"(?:https?://|www\.|t\.me/)", re.I)
_SPAM_PROMO_RE = re.compile(
    r"(?:subscribe|notification\s+bell|thanks\s+for\s+watching|check\s+out\s+my|"
    r"link\s+in\s+(?:bio|description)|like\s+and\s+subscribe|sub4sub|buy\s+beats|"
    r"free\s+beat|type\s+beat|click\s+my\s+profile|whatsapp|telegram|dm\s+me|"
    r"\bpromote\b|follow\s+my)",
    re.I,
)
_YT_META_SPAM_RE = re.compile(
    r"(?:(?:who(?:'s|’s|\s+is)?|anyone)\s+(?:still\s+)?(?:here|listening|watching)\s+(?:in|after)\s+\d{4}|"
    r"(?:still\s+)?(?:listening|here|watching)\s+in\s+20\d{2}|"
    r"\bno\s+ads\b|allowing\s+ads|\bad[- ]?free\b|youtube\s+heaven|youtube\s+algorithm|"
    r"algorithm\s+brought|before.{0,20}blows\s+up|thanks\s+for\s+reacting|"
    r"love\s+(?:seeing\s+)?your\s+reactions|\breact\s+to\b|great\s+video|"
    r"your\s+videos|your\s+channel|shoutout\s+to\s+the\s+uploader)",
    re.I,
)
_MUSIC_KEYWORD_RE = re.compile(
    r"\b(album|mixtape|ep|lp|project|record|track|song|beat|beats|prod|production|"
    r"producer|verse|bars|flow|lyric|lyrics|sample|hook|feature|classic|masterpiece|"
    r"underrated|vibe|sound|instrumental|delivery|rhyme|era|west\s*coast|east\s*coast|"
    r"boom[- ]?bap|underground|hip[- ]?hop|rap|nostalgia|favorite|favourite|listen|"
    r"listening|banger|slaps|heat)\b",
    re.I,
)
_TIMESTAMP_RE = re.compile(r"\b\d{1,2}:\d{2}(?::\d{2})?\b")
_TRACKLIST_HEAD_RE = re.compile(r"^(?:0?1\.|tracklist\b)", re.I)
_LEADING_MENTION_RE = re.compile(r"^(?:@[A-Za-z0-9_.\-]+\s+)+")
_MENTION_RE = re.compile(r"@[A-Za-z0-9_.\-]+")
_ALLOWED_NON_ASCII = set("’‘“”—–…éèêàáíóúñç")


def _parse_compact_likes(raw: str) -> int:
    s = str(raw or "").strip().upper().replace(",", "")
    if not s:
        return 0
    m = re.match(r"^(\d+(?:\.\d+)?)\s*([KMB])?$", s)
    if not m:
        return 0
    val = float(m.group(1))
    suffix = m.group(2)
    if suffix == "K":
        val *= 1_000
    elif suffix == "M":
        val *= 1_000_000
    elif suffix == "B":
        val *= 1_000_000_000
    return int(round(val))


def _clean_and_validate_overseas_comment(raw_text: str) -> Optional[str]:
    """严格筛选高质量国外乐迷短评，过滤纯 @艾特、纯表情、广告导流、时间戳歌单和 YouTube 套话。"""
    text = re.sub(r"\s+", " ", str(raw_text or "")).strip()
    if not text:
        return None
    if _URL_RE.search(text):
        return None
    if _SPAM_PROMO_RE.search(text):
        return None
    if _YT_META_SPAM_RE.search(text):
        return None
    if len(_TIMESTAMP_RE.findall(text)) >= 2 or _TRACKLIST_HEAD_RE.match(text):
        return None

    text = _LEADING_MENTION_RE.sub("", text).strip()
    if not text:
        return None

    no_mentions = _MENTION_RE.sub(" ", text)
    if len(re.findall(r"[\u4e00-\u9fff]", no_mentions)) > 3:
        return None

    words = re.findall(r"[A-Za-z][A-Za-z'’-]*", no_mentions)
    alnum = re.findall(r"[A-Za-z0-9]", no_mentions)
    if len(words) < 6 or len({w.lower() for w in words}) < 5 or len(alnum) < 28:
        return None

    emoji_count = sum(
        1 for ch in no_mentions if ord(ch) > 0x7F and ch not in _ALLOWED_NON_ASCII
    )
    if emoji_count > max(6, len(alnum) * 0.25):
        return None

    if len(text) > 240:
        cut = text[:240].rfind(" ")
        if cut > 80:
            text = text[:cut].rstrip(" ,;:-") + "…"
        else:
            text = text[:240].rstrip() + "…"

    return text


def _score_overseas_comment(text: str, likes: int) -> float:
    like_score = min(math.log1p(max(0, likes)), 8.0) * 1.5
    distinct_kw = {m.group(0).lower() for m in _MUSIC_KEYWORD_RE.finditer(text)}
    kw_bonus = min(len(distinct_kw) * 2.5, 10.0)
    len_bonus = 3.0 if 45 <= len(text) <= 240 else 1.0
    return like_score + kw_bonus + len_bonus


def _extract_yt_initial_data(html: str) -> Optional[dict]:
    m = re.search(r"var ytInitialData = (\{.*?\});</script>", html, re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except Exception:
        return None


def _tokens_for_match(text: str) -> list[str]:
    cleaned = re.sub(r"[^a-z0-9\s]+", " ", (text or "").lower())
    toks = [t for t in cleaned.split() if len(t) >= 3]
    if toks:
        return toks
    norm = _norm(text)
    return [norm] if norm else []


def _fetch_youtube_album_comments(
    client: httpx.Client,
    artist: str,
    album: str,
    limit: int = 4,
) -> tuple[list[dict], bool]:
    """从 YouTube 专辑相关视频中抓取并筛选高质量国外乐迷评论。返回 (comments, checked_ok)。"""
    p_artist = _primary_artist(artist)
    p_album = _strip_edition(album) or album
    query = f"{p_artist} {p_album} album".strip()
    if not query:
        return [], False

    try:
        time.sleep(0.25)
        resp = client.get(
            f"https://www.youtube.com/results?search_query={quote(query)}",
            headers=_YT_HEADERS,
            timeout=10.0,
        )
        if resp.status_code != 200:
            return [], False
        data = _extract_yt_initial_data(resp.text)
        if not data:
            return [], False
    except Exception:
        return [], False

    candidates: list[tuple[int, str, str, str]] = []

    def _find_vids(obj):
        if len(candidates) >= 12:
            return
        if isinstance(obj, dict):
            vr = obj.get("videoRenderer")
            if isinstance(vr, dict) and vr.get("videoId"):
                title = "".join(r.get("text", "") for r in ((vr.get("title") or {}).get("runs") or []))
                channel = "".join(r.get("text", "") for r in ((vr.get("ownerText") or {}).get("runs") or []))
                candidates.append((len(candidates), vr["videoId"], title, channel))
                return
            for v in obj.values():
                _find_vids(v)
        elif isinstance(obj, list):
            for x in obj:
                _find_vids(x)

    _find_vids(data)

    art_tokens = _tokens_for_match(p_artist)
    alb_tokens = _tokens_for_match(p_album)
    matched: list[tuple[int, int, str]] = []
    for pos, vid, title, ch in candidates:
        hay = f"{title} {ch}".lower()
        hay_norm = _norm(hay)
        art_ok = any((t in hay or t in hay_norm) for t in art_tokens)
        alb_ok = any((t in hay or t in hay_norm) for t in alb_tokens)
        if not (art_ok and alb_ok):
            continue
        rank = 0
        if re.search(r"\b(full album|mixtape|\blp\b|official|album)\b", hay):
            rank += 3
        if re.search(r"\breview\b", hay):
            rank += 1
        if re.search(r"\b(type beat|karaoke|instrumental only|reaction)\b", hay):
            rank -= 5
        matched.append((rank, -pos, vid))

    matched.sort(reverse=True)
    if not matched:
        return [], True

    best_collected: list[tuple[float, dict]] = []
    seen_authors: set[str] = set()
    seen_texts: set[str] = set()

    for _, _, vid in matched[:2]:
        try:
            time.sleep(0.25)
            vresp = client.get(
                f"https://www.youtube.com/watch?v={vid}",
                headers=_YT_HEADERS,
                timeout=10.0,
            )
            if vresp.status_code != 200:
                continue
            vhtml = vresp.text
            key_m = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', vhtml)
            ver_m = re.search(r'"INNERTUBE_CLIENT_VERSION":"([^"]+)"', vhtml)
            vdata = _extract_yt_initial_data(vhtml)
            if not (key_m and vdata):
                continue

            tokens: list[str] = []

            def _find_tok(obj):
                if isinstance(obj, dict):
                    if (
                        obj.get("targetId") == "engagement-panel-comments-section"
                        or obj.get("sectionIdentifier") == "comment-item-section"
                    ):
                        s = json.dumps(obj)
                        for tk in re.findall(r'"continuationCommand":\s*\{"token":\s*"([^"]+)"', s):
                            if tk not in tokens:
                                tokens.append(tk)
                    for v in obj.values():
                        _find_tok(v)
                elif isinstance(obj, list):
                    for x in obj:
                        _find_tok(x)

            _find_tok(vdata)
            if not tokens:
                continue

            api_key = key_m.group(1)
            client_ver = ver_m.group(1) if ver_m else "2.20260101.00.00"
            payload = {
                "context": {
                    "client": {
                        "clientName": "WEB",
                        "clientVersion": client_ver,
                        "hl": "en",
                        "gl": "US",
                    }
                },
                "continuation": tokens[0],
            }
            nresp = client.post(
                f"https://www.youtube.com/youtubei/v1/next?key={api_key}",
                json=payload,
                headers=_YT_HEADERS,
                timeout=10.0,
            )
            if nresp.status_code != 200:
                continue
            jdata = nresp.json()

            raw_items: list[tuple[str, str, int]] = []

            def _walk_comments(obj):
                if isinstance(obj, dict):
                    if "commentEntityPayload" in obj:
                        p = obj["commentEntityPayload"]
                        author_obj = p.get("author") or {}
                        if author_obj.get("isCreator") or p.get("pinnedCommentBadge"):
                            return
                        author = str(author_obj.get("displayName") or "").strip().lstrip("@")
                        txt = ((p.get("properties") or {}).get("content") or {}).get("content") or ""
                        likes_raw = ((p.get("toolbar") or {}).get("likeCountNotliked") or "").strip()
                        if author and txt:
                            raw_items.append((author, txt, _parse_compact_likes(likes_raw)))
                    elif "commentRenderer" in obj:
                        p = obj["commentRenderer"]
                        if p.get("authorIsChannelOwner") or p.get("pinnedCommentBadge"):
                            return
                        author = str((p.get("authorText") or {}).get("simpleText") or "").strip().lstrip("@")
                        runs = ((p.get("contentText") or {}).get("runs")) or []
                        txt = "".join(r.get("text", "") for r in runs)
                        likes_raw = str((p.get("voteCount") or {}).get("simpleText") or "").strip()
                        if author and txt:
                            raw_items.append((author, txt, _parse_compact_likes(likes_raw)))
                    for v in obj.values():
                        _walk_comments(v)
                elif isinstance(obj, list):
                    for x in obj:
                        _walk_comments(x)

            _walk_comments(jdata)
            for author, raw_txt, likes in raw_items:
                cleaned = _clean_and_validate_overseas_comment(raw_txt)
                if not cleaned:
                    continue
                akey = author.lower()
                tkey = cleaned[:50].lower()
                if akey in seen_authors or tkey in seen_texts:
                    continue
                seen_authors.add(akey)
                seen_texts.add(tkey)
                score = _score_overseas_comment(cleaned, likes)
                best_collected.append(
                    (
                        score,
                        {
                            "author": author,
                            "content": cleaned,
                            "likes": likes,
                            "source": "YouTube",
                        },
                    )
                )
        except Exception:
            continue

        if len(best_collected) >= min(2, limit):
            break

    best_collected.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in best_collected[:limit]], True


def _strip_basic_markdown(text: str) -> str:
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", str(text or ""))
    s = re.sub(r"[*_#>`~]+", "", s)
    return re.sub(r"\s+", " ", s).strip()


def _fetch_critiquebrainz_reviews(
    client: httpx.Client,
    artist: str,
    album: str,
    limit: int = 2,
) -> list[dict]:
    """轻量兜底：从 MusicBrainz/CritiqueBrainz 拉取英文乐迷短评。"""
    p_artist = _primary_artist(artist)
    p_album = _strip_edition(album) or album
    if not p_artist or not p_album:
        return []
    try:
        mb = client.get(
            "https://musicbrainz.org/ws/2/release-group/",
            params={
                "query": f'releasegroup:"{p_album}" AND artist:"{p_artist}"',
                "limit": 2,
                "fmt": "json",
            },
            headers={"User-Agent": "DopeMusicCN/1.0 (https://github.com/cuixuemeng2019-prog/rap-hunt)"},
            timeout=5.0,
        )
        if mb.status_code != 200:
            return []
        rgs = mb.json().get("release-groups") or []
        if not rgs:
            return []
        rg_id = rgs[0].get("id")
        if not rg_id:
            return []

        cb = client.get(
            "https://critiquebrainz.org/ws/1/review/",
            params={
                "entity_id": rg_id,
                "entity_type": "release_group",
                "language": "en",
                "limit": 5,
            },
            headers={"User-Agent": "DopeMusicCN/1.0 (https://github.com/cuixuemeng2019-prog/rap-hunt)"},
            timeout=6.0,
        )
        if cb.status_code != 200:
            return []
        revs = cb.json().get("reviews") or []
        picked: list[dict] = []
        for r in revs:
            user = r.get("user") or {}
            author = str(user.get("display_name") or user.get("musicbrainz_username") or "").strip().lstrip("@")
            raw = _strip_basic_markdown(r.get("text") or "")
            if not author or not raw:
                continue
            # 取前 1~2 句作为短评
            sentences = re.split(r"(?<=[.!?])\s+", raw)
            snippet = " ".join(sentences[:2]).strip()
            cleaned = _clean_and_validate_overseas_comment(snippet)
            if not cleaned:
                continue
            picked.append(
                {
                    "author": author,
                    "content": cleaned,
                    "likes": int(r.get("votes_positive_count") or 0),
                    "source": "CritiqueBrainz",
                }
            )
            if len(picked) >= limit:
                break
        return picked
    except Exception:
        return []


def find_overseas_album_comments(
    client: httpx.Client,
    artist: str,
    album: str,
    limit: int = 4,
) -> tuple[list[dict], bool]:
    """
    检索国外乐迷对该专辑的高质量英文短评（优先 YouTube，不足 2 条时补充 CritiqueBrainz）。
    返回 (comments, checked_ok)。
    """
    if not artist or not album:
        return [], False
    cache_key = ("overseas_comments", _norm(artist), _norm(album))
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    results, yt_ok = _fetch_youtube_album_comments(client, artist, album, limit=limit)
    if len(results) < 2:
        seen_authors = {str(r.get("author") or "").lower() for r in results}
        cb_items = _fetch_critiquebrainz_reviews(client, artist, album, limit=2)
        for item in cb_items:
            if len(results) >= limit:
                break
            akey = str(item.get("author") or "").lower()
            if akey and akey not in seen_authors:
                seen_authors.add(akey)
                results.append(item)

    out = (results[:limit], bool(yt_ok or results))
    _CACHE[cache_key] = out
    return out






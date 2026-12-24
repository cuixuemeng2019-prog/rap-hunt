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

import os
import re
import time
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


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (text or "").lower())


def _primary_artist(artist: str) -> str:
    s = (artist or "").strip()
    if not s:
        return ""
    s = re.sub(r"\([^)]*\)", " ", s).strip()
    primary = re.split(r"\s*(?:&|,|feat\.|ft\.|x|with)\s*", s, maxsplit=1, flags=re.I)[0].strip()
    return primary or s


def _strip_edition(album: str) -> str:
    s = (album or "").strip()
    if not s:
        return ""
    s = EDITION_BRACKET_RE.sub(" ", s)
    s = EDITION_TAIL_RE.sub(" ", s)
    s = re.sub(r"\s*[-–—:/|]+\s*$", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _artist_matches(target_artist: str, candidate_artist: str) -> bool:
    t_full = _norm(target_artist)
    t_prim = _norm(_primary_artist(target_artist))
    c_norm = _norm(candidate_artist)
    if not t_full:
        return True
    if not c_norm:
        return False
    if t_full in c_norm or c_norm in t_full:
        return True
    if t_prim and len(t_prim) >= 2 and (t_prim in c_norm or c_norm in t_prim):
        return True
    return False


def _album_matches(target_album: str, candidate_album: str) -> bool:
    t_full = _norm(target_album)
    t_base = _norm(_strip_edition(target_album))
    c_full = _norm(candidate_album)
    c_base = _norm(_strip_edition(candidate_album))
    if not t_full:
        return True
    if not c_full:
        return False
    if t_full in c_full or c_full in t_full:
        return True
    if t_base and len(t_base) >= 3:
        if t_base in c_full or (c_base and (t_base in c_base or c_base in t_base)):
            return True
    return False


def _query_variants(artist: str, album: str) -> list[tuple[str, str]]:
    """构造（完整标题 -> 去除版本后缀 -> 主艺人+基础专辑名）去重查询序列。"""
    a_clean = (artist or "").strip()
    b_clean = (album or "").strip()
    b_base = _strip_edition(b_clean)
    a_prim = _primary_artist(a_clean)

    candidates = [
        (a_clean, b_clean),
        (a_clean, b_base),
        (a_prim, b_base),
    ]
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for a, b in candidates:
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
                if name_norm == target and pic and "default" not in pic.lower():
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


def enrich_release_image(
    client: httpx.Client,
    artist: str,
    album: str,
    existing_image: Optional[str] = None,
    existing_image_type: str = "none",
    fallback_cover: Optional[str] = None,
) -> tuple[Optional[str], str]:
    """新音乐配图逻辑：Discogs/官方高清专辑封面 > 原站详情封面 > 已有封面 > 艺人真实照片 > None。"""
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
        seen_q: set[str] = set()
        for q in queries:
            if q in seen_q:
                continue
            seen_q.add(q)
            try:
                resp = client.get(
                    "https://api.spotify.com/v1/search",
                    params={"q": q, "type": "album", "limit": 8},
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

    for q_artist, q_album in _query_variants(artist, album):
        try:
            time.sleep(0.25)
            resp = client.post(
                "https://music.163.com/api/cloudsearch/pc",
                data={"s": f"{q_artist} {q_album}", "type": "10", "limit": "8", "offset": "0"},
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


def find_album_community_rating(client: httpx.Client, artist: str, album: str) -> Optional[dict]:
    """
    检索专辑真实社区评分并换算为 AOTY 风格百分制，返回：
    {"score": 86, "raw_avg": 4.3, "scale": 5, "count": 342, "source": "Discogs"}
    优先级：1. Discogs 官方 API（需 DISCOGS_TOKEN）；2. MusicBrainz release-group 评分（免 Key）。
    """
    if not artist or not album:
        return None
    cache_key = ("community_rating", _norm(artist), _norm(album))
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    # 1) Discogs Official API
    token = os.getenv("DISCOGS_TOKEN", "").strip()
    if token:
        headers = {
            "Authorization": f"Discogs token={token}",
            "User-Agent": "DopeMusicCN/1.0 (+https://github.com/cuixuemeng2019-prog/rap-hunt)",
        }
        for q_artist, q_album in _query_variants(artist, album):
            try:
                time.sleep(0.35)
                resp = client.get(
                    "https://api.discogs.com/database/search",
                    params={
                        "type": "release",
                        "artist": q_artist,
                        "release_title": q_album,
                        "per_page": 5,
                    },
                    headers=headers,
                    timeout=8.0,
                )
                if resp.status_code != 200:
                    continue
                for res in resp.json().get("results") or []:
                    title = res.get("title") or ""
                    rel_id = res.get("id")
                    if not rel_id:
                        continue
                    if not (_artist_matches(artist, title) and _album_matches(album, title)):
                        continue
                    r2 = client.get(
                        f"https://api.discogs.com/releases/{rel_id}",
                        headers=headers,
                        timeout=8.0,
                    )
                    if r2.status_code != 200:
                        continue
                    rating_obj = ((r2.json().get("community") or {}).get("rating")) or {}
                    avg = float(rating_obj.get("average") or 0)
                    cnt = int(rating_obj.get("count") or 0)
                    if avg > 0 and cnt >= 1:
                        out = {
                            "score": max(1, min(100, round(avg * 20))),
                            "raw_avg": round(avg, 2),
                            "scale": 5,
                            "count": cnt,
                            "source": "Discogs",
                        }
                        _CACHE[cache_key] = out
                        return out
                    break
            except Exception:
                continue

    # 2) MusicBrainz release-group ratings (free, no key)
    try:
        p_artist = _primary_artist(artist)
        p_album = _strip_edition(album) or album
        resp = client.get(
            "https://musicbrainz.org/ws/2/release-group/",
            params={
                "query": f'releasegroup:"{p_album}" AND artist:"{p_artist}"',
                "limit": 3,
                "fmt": "json",
            },
            headers={"User-Agent": "DopeMusicCN/1.0 (https://github.com/cuixuemeng2019-prog/rap-hunt)"},
            timeout=6.0,
        )
        if resp.status_code == 200:
            for rg in (resp.json().get("release-groups") or [])[:2]:
                rg_id = rg.get("id")
                if not rg_id:
                    continue
                r2 = client.get(
                    f"https://musicbrainz.org/ws/2/release-group/{rg_id}",
                    params={"inc": "ratings", "fmt": "json"},
                    headers={"User-Agent": "DopeMusicCN/1.0 (https://github.com/cuixuemeng2019-prog/rap-hunt)"},
                    timeout=6.0,
                )
                if r2.status_code != 200:
                    continue
                rating_obj = r2.json().get("rating") or {}
                val = float(rating_obj.get("value") or 0)
                cnt = int(rating_obj.get("votes-count") or 0)
                if val > 0 and cnt >= 1:
                    out = {
                        "score": max(1, min(100, round(val * 20))),
                        "raw_avg": round(val, 2),
                        "scale": 5,
                        "count": cnt,
                        "source": "MusicBrainz",
                    }
                    _CACHE[cache_key] = out
                    return out
    except Exception:
        pass

    _CACHE[cache_key] = None
    return None


_NETEASE_EMOJI_RE = re.compile(r"\[[^\]]{1,12}\]")
_NETEASE_SPAM_RE = re.compile(r"^(?:沙发|前排|第一|第二|打卡|来了|抢沙发|mark|nice|good|fire|goat|w|l|ok|first)[!！.。~～\s]*$", re.IGNORECASE)


def find_netease_album_comments(
    client: httpx.Client,
    netease_id: str,
    limit: int = 2,
) -> list[dict]:
    """抓取网易云音乐专辑下的真实乐迷热评/短评（最多 limit 条，自动过滤无意义水评）。"""
    nid = str(netease_id or "").strip()
    if not nid:
        return []
    cache_key = ("netease_comments", nid)
    if cache_key in _CACHE:
        return _CACHE[cache_key]

    try:
        time.sleep(0.2)
        resp = client.get(
            f"https://music.163.com/api/v1/resource/comments/R_AL_3_{nid}",
            params={"limit": 15, "offset": 0},
            headers={"Referer": "https://music.163.com/"},
            timeout=8.0,
        )
        if resp.status_code != 200:
            _CACHE[cache_key] = []
            return []
        data = resp.json()
        raw_list = list(data.get("hotComments") or []) + list(data.get("comments") or [])
        seen_ids: set[str] = set()
        picked: list[dict] = []

        for c in raw_list:
            cid = str(c.get("commentId") or "")
            if cid and cid in seen_ids:
                continue
            if cid:
                seen_ids.add(cid)

            author = ((c.get("user") or {}).get("nickname") or "").strip()
            raw_content = re.sub(r"\s+", " ", (c.get("content") or "")).strip()
            if not author or not raw_content:
                continue

            # 过滤纯表情、过短水评
            cleaned = _NETEASE_EMOJI_RE.sub("", raw_content).strip()
            alnum_or_cjk = re.findall(r"[A-Za-z0-9\u4e00-\u9fff]", cleaned)
            if len(alnum_or_cjk) < 8 or _NETEASE_SPAM_RE.match(cleaned):
                continue

            content = raw_content[:220] + ("…" if len(raw_content) > 220 else "")
            picked.append(
                {
                    "author": author,
                    "content": content,
                    "likes": int(c.get("likedCount") or 0),
                    "source": "网易云音乐",
                }
            )
            if len(picked) >= limit:
                break

        _CACHE[cache_key] = picked
        return picked
    except Exception:
        _CACHE[cache_key] = []
        return []





#!/usr/bin/env python3
"""
Incremental 24h concert & tour aggregator for DopeMusicCN「演出信息」.

Sources:
1. Ticketmaster Discovery API v2 (classificationId=KnvZfZ7vAv1) when TICKETMASTER_API_KEY is set
   across US, GB, CA, DE, FR, NL, IE, SE, AU.
2. Ticketmaster UK Hip-Hop Gig Guide (zero-key live HTML scrape) for verified UK/EU tours.
3. Official Rolling Loud festival pages + auto-expiring verified 2026-2027 US/EU tour baseline.
4. ShowStart (秀动) nationwide Hip-Hop live shows (cityCode=0, showStyle=6) for Chinese rap concerts.

Chinese editorial enhancement:
- Deterministic city/country translation, Beijing Time (UTC+8) conversion, and venue notes.
- Optional Gemini API batch enhancement (when GEMINI_API_KEY is set) for newly discovered
  international events to generate idiomatic Chinese tour intros & venue highlights.
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_FILE = ROOT_DIR / "data" / "concerts.json"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
HTTP_HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
}

TICKETMASTER_API_KEY = os.getenv("TICKETMASTER_API_KEY", "").strip()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
FALLBACK_GEMINI_MODELS = ("gemini-3.8-flash", "gemini-3.6-flash")

TM_HIPHOP_CLASSIFICATION_ID = "KnvZfZ7vAv1"
TM_COUNTRIES = ("US", "GB", "CA", "DE", "FR", "NL", "IE", "SE", "AU")

COUNTRY_META: dict[str, tuple[str, str]] = {
    "US": ("US", "美国"),
    "GB": ("UK", "英国"),
    "UK": ("UK", "英国"),
    "CA": ("US", "加拿大"),
    "DE": ("EU", "德国"),
    "FR": ("EU", "法国"),
    "NL": ("EU", "荷兰"),
    "IE": ("EU", "爱尔兰"),
    "SE": ("EU", "瑞典"),
    "BE": ("EU", "比利时"),
    "ES": ("EU", "西班牙"),
    "IT": ("EU", "意大利"),
    "CH": ("EU", "瑞士"),
    "NO": ("EU", "挪威"),
    "DK": ("EU", "丹麦"),
    "AT": ("EU", "奥地利"),
    "PL": ("EU", "波兰"),
    "CN": ("CN", "中国"),
    "HK": ("CN", "中国香港"),
    "TW": ("CN", "中国台湾"),
    "MO": ("CN", "中国澳门"),
    "JP": ("ASIA", "日本"),
    "KR": ("ASIA", "韩国"),
    "SG": ("ASIA", "新加坡"),
    "TH": ("ASIA", "泰国"),
    "AU": ("ASIA", "澳大利亚"),
    "NZ": ("ASIA", "新西兰"),
}

CITY_ZH_MAP: dict[str, str] = {
    "new york": "纽约",
    "brooklyn": "纽约布鲁克林",
    "los angeles": "洛杉矶",
    "hollywood": "洛杉矶好莱坞",
    "inglewood": "洛杉矶英格尔伍德",
    "chicago": "芝加哥",
    "atlanta": "亚特兰大",
    "miami": "迈阿密",
    "miami beach": "迈阿密海滩",
    "orlando": "奥兰多",
    "philadelphia": "费城",
    "houston": "休斯敦",
    "dallas": "达拉斯",
    "austin": "奥斯汀",
    "san francisco": "旧金山",
    "oakland": "奥克兰",
    "san diego": "圣迭戈",
    "san bernardino": "圣贝纳迪诺",
    "seattle": "西雅图",
    "las vegas": "拉斯维加斯",
    "phoenix": "菲尼克斯",
    "denver": "丹佛",
    "boston": "波士顿",
    "washington": "华盛顿",
    "detroit": "底特律",
    "minneapolis": "明尼阿波利斯",
    "memphis": "孟菲斯",
    "nashville": "纳什维尔",
    "new orleans": "新奥尔良",
    "toronto": "多伦多",
    "vancouver": "温哥华",
    "montreal": "蒙特利尔",
    "london": "伦敦",
    "manchester": "曼彻斯特",
    "birmingham": "伯明翰",
    "glasgow": "格拉斯哥",
    "bristol": "布里斯托",
    "leeds": "利兹",
    "cardiff": "加的夫",
    "belfast": "贝尔法斯特",
    "dublin": "都柏林",
    "paris": "巴黎",
    "berlin": "柏林",
    "munich": "慕尼黑",
    "hamburg": "汉堡",
    "frankfurt": "法兰克福",
    "cologne": "科隆",
    "amsterdam": "阿姆斯特丹",
    "rotterdam": "鹿特丹",
    "brussels": "布鲁塞尔",
    "antwerp": "安特卫普",
    "stockholm": "斯德哥尔摩",
    "johanneshov": "斯德哥尔摩",
    "oslo": "奥斯陆",
    "copenhagen": "哥本哈根",
    "zurich": "苏黎世",
    "madrid": "马德里",
    "barcelona": "巴塞罗那",
    "milan": "米兰",
    "sydney": "悉尼",
    "melbourne": "墨尔本",
    "tokyo": "东京",
    "seoul": "首尔",
    "singapore": "新加坡",
}

VENUE_NOTES: dict[str, str] = {
    "the o2": "伦敦标志性 2 万人级体育馆，地铁 Jubilee 线 North Greenwich 站直达。",
    "o2 arena": "伦敦标志性 2 万人级体育馆，地铁 Jubilee 线 North Greenwich 站直达。",
    "co-op live": "英国最大室内综合体育馆之一（可容纳 23,500 人），位于曼彻斯特 Etihad Campus。",
    "o2 ritz manchester": "曼彻斯特百年传奇 Livehouse，以极佳的近距离声场与说唱现场氛围闻名。",
    "o2 forum kentish town": "伦敦北部老牌剧院式 Live 场馆，众多欧美说唱歌手英国巡演必经地。",
    "eventim apollo": "伦敦 Hammersmith 经典演出剧院，音场层次出色、视野通透。",
    "troxy": "伦敦东区 Art Deco 风格历史剧场，常举办高规格说唱与电子音乐专场。",
    "camping world stadium": "佛罗里达奥兰多大型露天体育场，Rolling Loud Florida 2027 旗舰主场馆。",
    "nos events center": "南加州圣贝纳迪诺大型户外音乐节园区，Rolling Loud California 标志性场地。",
    "the salt shed": "芝加哥由百年盐仓改造的人气新地标场馆，工业风空间与顶级音响配置。",
    "the warfield": "旧金山历史悠久的黄金演出剧场，西海岸 Hip-Hop 经典现场圣地。",
    "hollywood palladium": "洛杉矶好莱坞日落大道传奇演出厅，西海岸说唱厂牌专场常客。",
    "madison square garden": "纽约曼哈顿世界级体育馆（MSG），全球说唱巨星巡演殿堂级地标。",
    "barclays center": "纽约布鲁克林万人室内体育馆，东海岸 Hip-Hop 大型巡演核心场馆。",
    "velodrom": "柏林东区大型室内体育馆，可容纳逾万人，欧洲大型说唱巡演柏林首选。",
    "columbiahalle": "柏林口碑极佳的中大型 Live 场馆，欧美与德语说唱热门专场聚集地。",
    "accor arena": "巴黎贝尔西大型体育馆（原 Bercy），法语及欧美一线说唱巨星巡演主场。",
    "mao livehouse": "国内极具代表性的连锁 Livehouse 品牌，声场与灯光配置稳定，说唱专场密集。",
    "瓦肆 vas": "上海人气独立音乐现场，常年承接中文说唱个人巡演与地下厂牌专场。",
    "福浪livehouse": "北京朝阳人气 Livehouse，舞美通透，是中文说唱巡演北京站热门场地。",
    "蛙厂rmmf": "连锁新锐现场演出空间，音响爆发力强，覆盖北京、上海等多城巡演。",
    "sdlivehouse": "广州知名老牌 Livehouse，华南说唱现场与巡演核心阵地。",
}

# Approximate UTC offsets (standard winter hours) for quick Beijing Time (UTC+8) hints
REGION_UTC_OFFSET: dict[str, int] = {
    "US": -5,
    "CA": -5,
    "GB": 0,
    "UK": 0,
    "IE": 0,
    "DE": 1,
    "FR": 1,
    "NL": 1,
    "SE": 1,
    "BE": 1,
    "ES": 1,
    "IT": 1,
    "CH": 1,
    "CN": 8,
    "HK": 8,
    "TW": 8,
    "JP": 9,
    "KR": 9,
    "AU": 11,
}

US_WEST_STATES = {"CA", "WA", "OR", "NV", "AZ"}
US_CENTRAL_STATES = {"IL", "TX", "MN", "MO", "LA", "TN", "WI"}
US_MOUNTAIN_STATES = {"CO", "UT", "NM"}

# Verified 2026-12 ~ 2027 public Ticketmaster / Rolling Loud US & EU Hip-Hop baseline.
# Automatically deduplicated against Ticketmaster API events and expired when date < today.
VERIFIED_INTERNATIONAL_BASELINE: list[dict[str, Any]] = [
    {
        "id": "rl-florida-2027",
        "artist": "Rolling Loud",
        "title": "Rolling Loud Florida 2027（奥兰多三日说唱音乐节）",
        "title_en": "Rolling Loud Florida 2027",
        "subtitle": "全球最具影响力的 Hip-Hop 旗舰音乐节回归奥兰多 Camping World Stadium，连演三天汇聚欧美顶流与新生代说唱全明星。",
        "date": "2027-05-07",
        "end_date": "2027-05-09",
        "time": "13:00",
        "city": "奥兰多",
        "city_en": "Orlando, FL",
        "country": "US",
        "venue": "Camping World Stadium",
        "address": "1 Citrus Bowl Pl, Orlando, FL, USA",
        "type": "festival",
        "status": "presale",
        "status_label": "阵容待公布 / 预售预约",
        "price_range": "$249+ (三日通票参考)",
        "support": "2027 完整阵容官宣中",
        "image": "https://www.campingworldstadium.com/assets/img/RollingLoud_2027_EDP-20fdba66bb.png",
        "url": "https://florida.rollingloud.com/",
        "source": "Rolling Loud 官方",
        "popularity": 99,
        "featured": True,
    },
    {
        "id": "rl-california-2027",
        "artist": "Rolling Loud",
        "title": "Rolling Loud California 2027（加州年度压轴说唱音乐节）",
        "title_en": "Rolling Loud California 2027",
        "subtitle": "西海岸最大规模 Hip-Hop 音乐节定档 2027 年 12 月，登陆南加州圣贝纳迪诺 NOS Events Center。",
        "date": "2027-12-10",
        "end_date": "2027-12-12",
        "time": "13:00",
        "city": "圣贝纳迪诺",
        "city_en": "San Bernardino, CA",
        "country": "US",
        "venue": "NOS Events Center",
        "address": "689 S E St, San Bernardino, CA, USA",
        "type": "festival",
        "status": "presale",
        "status_label": "定档预约中",
        "price_range": "待开票",
        "support": "2027 阵容待公布",
        "image": "",
        "url": "https://cali.rollingloud.com/",
        "source": "Rolling Loud 官方",
        "popularity": 96,
        "featured": False,
    },
    {
        "id": "tm-jeezy-20261230",
        "artist": "Jeezy",
        "title": "Jeezy: The Legend of The Snowman",
        "title_en": "Jeezy: The Legend of The Snowman",
        "subtitle": "亚特兰大 Trap 传奇人物跨年主题专场，重现 Snowman 经典金曲与交响编排现场。",
        "date": "2026-12-30",
        "time": "20:00",
        "city": "亚特兰大",
        "city_en": "Atlanta, GA",
        "country": "US",
        "venue": "Ticketmaster US Venue",
        "address": "Atlanta, GA, USA",
        "type": "tour",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "$65 起",
        "support": "",
        "image": "",
        "url": "https://www.ticketmaster.com/discover/concerts?classificationId=KnvZfZ7vAv1",
        "source": "Ticketmaster US",
        "popularity": 88,
    },
    {
        "id": "tm-lilbaby-miami-20261230",
        "artist": "Lil Baby",
        "title": "Lil Baby Live at LIV Nightclub Miami",
        "title_en": "Lil Baby",
        "subtitle": "亚特兰大顶流说唱歌手迈阿密海滩跨年狂欢夜主秀（21+）。",
        "date": "2026-12-30",
        "time": "23:30",
        "city": "迈阿密海滩",
        "city_en": "Miami Beach, FL",
        "country": "US",
        "venue": "LIV Nightclub Miami",
        "address": "4441 Collins Ave, Miami Beach, FL, USA",
        "type": "club",
        "status": "low",
        "status_label": "余票紧张",
        "price_range": "$95 起",
        "support": "",
        "image": "https://s1.ticketm.net/dam/a/413/19c30ff1-3683-434d-ae08-37cd167c5413_RETINA_PORTRAIT_3_2.jpg",
        "url": "https://www.ticketmaster.com/lil-baby-tickets/artist/2448079",
        "source": "Ticketmaster US",
        "popularity": 94,
    },
    {
        "id": "tm-deltron3030-sf-20261231",
        "artist": "Deltron 3030",
        "title": "Deltron 3030 w/ Prince Paul（旧金山跨年专场）",
        "title_en": "Deltron 3030 w/ Prince Paul",
        "subtitle": "Del the Funky Homosapien、Dan the Automator 与 Kid Koala 科幻概念说唱组合携手传奇制作人 Prince Paul 跨年献演。",
        "date": "2026-12-31",
        "time": "20:30",
        "city": "旧金山",
        "city_en": "San Francisco, CA",
        "country": "US",
        "venue": "The Warfield",
        "address": "982 Market St, San Francisco, CA, USA",
        "type": "club",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "$49 起",
        "support": "Prince Paul",
        "image": "",
        "url": "https://www.ticketmaster.com/discover/concerts?classificationId=KnvZfZ7vAv1",
        "source": "Ticketmaster US",
        "popularity": 85,
    },
    {
        "id": "tm-bonethugs-sd-20270102",
        "artist": "Bone Thugs-N-Harmony",
        "title": "Bone Thugs-N-Harmony 圣迭戈新年专场",
        "title_en": "Bone Thugs-N-Harmony",
        "subtitle": "克利夫兰传奇快嘴和声说唱组合 2027 开年演出，重温《E. 1999 Eternal》时代经典。",
        "date": "2027-01-02",
        "time": "19:00",
        "city": "圣迭戈",
        "city_en": "San Diego, CA",
        "country": "US",
        "venue": "The Observatory North Park",
        "address": "2891 University Ave, San Diego, CA, USA",
        "type": "tour",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "$52 起",
        "support": "",
        "image": "",
        "url": "https://www.ticketmaster.com/discover/concerts?classificationId=KnvZfZ7vAv1",
        "source": "Ticketmaster US",
        "popularity": 86,
    },
    {
        "id": "tm-hieroday-la-20270103",
        "artist": "Hieroglyphics",
        "title": "HIERO DAY L.A. 2027",
        "title_en": "HIERO DAY L.A. 2027",
        "subtitle": "西海岸传奇厂牌 Hieroglyphics 洛杉矶年度音乐节特别场，Souls of Mischief 等核心成员齐聚好莱坞。",
        "date": "2027-01-03",
        "time": "18:00",
        "city": "洛杉矶",
        "city_en": "Los Angeles, CA",
        "country": "US",
        "venue": "Hollywood Palladium",
        "address": "6215 Sunset Blvd, Los Angeles, CA, USA",
        "type": "festival",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "$45 起",
        "support": "Souls of Mischief & Friends",
        "image": "",
        "url": "https://www.ticketmaster.com/discover/los-angeles?categoryId=KZFzniwnSyZfZ7v7nJ&classificationId=KnvZfZ7vAv1",
        "source": "Ticketmaster US",
        "popularity": 82,
    },
    {
        "id": "tm-roots-chi-20270115",
        "artist": "The Roots",
        "title": "The Roots 芝加哥全编制乐队专场",
        "title_en": "The Roots",
        "subtitle": "费城殿堂级 Hip-Hop 现场乐队，Black Thought 与 Questlove 领衔登陆芝加哥人气新地标 The Salt Shed。",
        "date": "2027-01-15",
        "time": "20:00",
        "city": "芝加哥",
        "city_en": "Chicago, IL",
        "country": "US",
        "venue": "The Salt Shed Indoors",
        "address": "1357 N Elston Ave, Chicago, IL, USA",
        "type": "tour",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "$58 起",
        "support": "Full Live Band",
        "image": "",
        "url": "https://www.ticketmaster.com/discover/chicago?categoryId=KZFzniwnSyZfZ7v7nJ&classificationId=KnvZfZ7vAv1",
        "source": "Ticketmaster US",
        "popularity": 92,
        "featured": True,
    },
    {
        "id": "tm-sexyyred-phl-20270122",
        "artist": "Sexyy Red",
        "title": "Sexyy Red 费城专场",
        "title_en": "Sexyy Red",
        "subtitle": "圣路易斯人气女说唱歌手费城夜场热单专场，高能互动舞台。",
        "date": "2027-01-22",
        "time": "22:00",
        "city": "费城",
        "city_en": "Philadelphia, PA",
        "country": "US",
        "venue": "NOTO Philadelphia",
        "address": "1209 Vine St, Philadelphia, PA, USA",
        "type": "club",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "$45 起",
        "support": "",
        "image": "",
        "url": "https://www.ticketmaster.com/discover/philadelphia?categoryId=KZFzniwnSyZfZ7v7nJ&classificationId=KnvZfZ7vAv1",
        "source": "Ticketmaster US",
        "popularity": 87,
    },
    {
        "id": "tm-thegame-lon-20270402",
        "artist": "The Game",
        "title": "The Game — Documentary III 英国巡演（伦敦站）",
        "title_en": "The Game - Documentary III",
        "subtitle": "康普顿西海岸硬核传奇携《Documentary III》登陆伦敦 Troxy（4 月 13 日接档曼彻斯特 O2 Ritz）。",
        "date": "2027-04-02",
        "time": "19:00",
        "city": "伦敦",
        "city_en": "London",
        "country": "GB",
        "venue": "Troxy",
        "address": "490 Commercial Rd, London E1 0HX, UK",
        "type": "tour",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "£46 起",
        "support": "",
        "image": "https://media.ticketmaster.co.uk/tm/en-gb/dam/a/d53/20ececc4-d92a-4477-baf1-574ff4597d53_CUSTOM.jpg",
        "url": "https://www.ticketmaster.co.uk/the-game-tickets/artist/945450",
        "source": "Ticketmaster UK",
        "popularity": 91,
    },
    {
        "id": "tm-ogkeemo-ber-20270320",
        "artist": "OG Keemo",
        "title": "OG Keemo 柏林专场",
        "title_en": "OG Keemo Berlin",
        "subtitle": "德语说唱口碑天花板，以电影感叙事与 Funkvater Frank 硬核制作在欧洲乐迷圈极受推崇。",
        "date": "2027-03-20",
        "time": "20:00",
        "city": "柏林",
        "city_en": "Berlin",
        "country": "DE",
        "venue": "Columbiahalle",
        "address": "Columbiadamm 13-21, Berlin, Germany",
        "type": "tour",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "€48 起",
        "support": "Funkvater Frank",
        "image": "",
        "url": "https://www.ticketmaster.com/discover/concerts?classificationId=KnvZfZ7vAv1",
        "source": "Ticketmaster EU",
        "popularity": 83,
    },
    {
        "id": "tm-morad-ber-20270521",
        "artist": "Morad",
        "title": "Morad // EU/UK TOUR 2027（柏林站）",
        "title_en": "Morad // EU/UK TOUR 2027",
        "subtitle": "西班牙街头说唱与欧陆 Drill 顶流开启 2027 欧洲体育馆巡演，登陆柏林 Velodrom。",
        "date": "2027-05-21",
        "time": "20:00",
        "city": "柏林",
        "city_en": "Berlin",
        "country": "DE",
        "venue": "Velodrom",
        "address": "Paul-Heyse-Straße 26, Berlin, Germany",
        "type": "tour",
        "status": "onsale",
        "status_label": "在售",
        "price_range": "€54 起",
        "support": "",
        "image": "",
        "url": "https://www.ticketmaster.com/discover/concerts?classificationId=KnvZfZ7vAv1",
        "source": "Ticketmaster EU",
        "popularity": 88,
    },
]

# Known Chinese hip-hop artists/collectives for boosting popularity & filtering ShowStart
CN_TOP_ARTISTS = (
    "满舒克", "YoungJack", "C-BLOCK", "盛宇", "功夫胖", "刘聪", "马思唯", "KnowKnow",
    "Psy.P", "Melo", "更高兄弟", "Higher Brothers", "法老", "杨和苏", "GAI", "早安",
    "弹壳", "艾热", "派克特", "谢帝", "王以太", "沙一汀", "Capper", "邓典果", "VaVa",
    "于意", "小精灵", "KKECHO", "BOBBYNOPEACE", "JinJiBeWater", "TopBarry", "jackzebra",
    "陈嫺静", "陳嫺靜", "顽童", "MJ116", "热狗", "蛋堡", "国蛋", "ØZI", "揽佬",
    "张方钊", "沧桑", "三火", "CashTrippy", "黑麦", "斯威特", "连麻", "诺米", "黄旭",
    "那吾克热", "Tizzy T", "Jony J", "艾福杰尼", "AR刘夫阳", "小青龙", "辉子", "大傻",
    "Buzzy", "小李PISSY", "活死人", "Digi Ghetto", "CSC", "SUP", "种梦", "摩登天空",
)


def _http_get(url: str, timeout: int = 14) -> str:
    req = urllib.request.Request(url, headers=HTTP_HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _http_get_json(url: str, timeout: int = 14) -> dict[str, Any]:
    raw = _http_get(url, timeout=timeout)
    return json.loads(raw)


def _strip_tags(s: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


def _make_id(prefix: str, key: str) -> str:
    digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]
    return f"{prefix}_{digest}"


def _translate_city(city_en: str) -> str:
    c = (city_en or "").strip()
    if not c:
        return ""
    if re.search(r"[\u4e00-\u9fff]", c):
        return c
    base = c.split(",")[0].strip().lower()
    return CITY_ZH_MAP.get(base, c)


def _lookup_venue_note(venue: str) -> str:
    v = (venue or "").strip().lower()
    if not v:
        return ""
    for k, note in VENUE_NOTES.items():
        if k in v:
            return note
    return ""


def _compute_beijing_time(date_str: str, time_str: str, country: str, state_code: str = "") -> str:
    if not date_str or not re.match(r"^\d{4}-\d{2}-\d{2}$", date_str):
        return ""
    if country in ("CN", "HK", "TW", "MO"):
        return f"{date_str} {time_str} (北京时间)".strip()
    if not time_str or not re.match(r"^\d{2}:\d{2}", time_str):
        return ""
    try:
        hh, mm = [int(x) for x in time_str[:5].split(":")]
        dt = datetime.strptime(date_str, "%Y-%m-%d").replace(hour=hh, minute=mm)
        offset = REGION_UTC_OFFSET.get(country, 0)
        if country == "US":
            st = (state_code or "").upper()
            if st in US_WEST_STATES:
                offset = -8
            elif st in US_MOUNTAIN_STATES:
                offset = -7
            elif st in US_CENTRAL_STATES:
                offset = -6
            else:
                offset = -5
        bj = dt + timedelta(hours=8 - offset)
        return f"{bj.strftime('%Y-%m-%d %H:%M')} (北京时间)"
    except Exception:
        return ""


def _normalize_concert(raw: dict[str, Any]) -> dict[str, Any]:
    country = str(raw.get("country") or "US").upper()
    region, country_label = COUNTRY_META.get(country, ("EU", country))
    if raw.get("region") in ("CN", "US", "UK", "EU", "ASIA"):
        region = raw["region"]
    if raw.get("country_label"):
        country_label = str(raw["country_label"])

    city_en = str(raw.get("city_en") or "").strip()
    city = str(raw.get("city") or "").strip() or _translate_city(city_en)
    venue = str(raw.get("venue") or "").strip()
    date_str = str(raw.get("date") or "").strip()[:10]
    end_date = str(raw.get("end_date") or "").strip()[:10]
    time_str = str(raw.get("time") or "").strip()[:5]
    state_code = str(raw.get("state_code") or "").strip()

    ev_type = raw.get("type") if raw.get("type") in ("tour", "festival", "club") else "tour"
    type_label = raw.get("type_label") or {
        "tour": "巡演 / 专场",
        "festival": "大型音乐节",
        "club": "Livehouse / Club",
    }[ev_type]

    status = raw.get("status") if raw.get("status") in ("onsale", "low", "presale", "soldout") else "onsale"
    status_label = raw.get("status_label") or {
        "onsale": "在售",
        "low": "余票紧张",
        "presale": "即将开票",
        "soldout": "已售罄",
    }[status]

    venue_note = str(raw.get("venue_note") or "").strip() or _lookup_venue_note(venue)
    beijing_time = str(raw.get("beijing_time") or "").strip() or _compute_beijing_time(
        date_str, time_str, country, state_code
    )

    return {
        "id": str(raw.get("id") or _make_id("ev", f"{raw.get('artist')}|{raw.get('title')}|{date_str}|{city}")),
        "artist": str(raw.get("artist") or "").strip(),
        "title": str(raw.get("title") or "").strip()[:200],
        "title_en": str(raw.get("title_en") or "").strip()[:200],
        "subtitle": str(raw.get("subtitle") or "").strip()[:360],
        "venue_note": venue_note[:240],
        "date": date_str,
        "end_date": end_date if end_date and end_date >= date_str else "",
        "time": time_str,
        "beijing_time": beijing_time,
        "city": city,
        "city_en": city_en,
        "country": country,
        "region": region,
        "country_label": country_label,
        "venue": venue[:120],
        "address": str(raw.get("address") or "").strip()[:180],
        "type": ev_type,
        "type_label": type_label,
        "status": status,
        "status_label": status_label,
        "price_range": str(raw.get("price_range") or "以票务页为准").strip()[:60],
        "support": str(raw.get("support") or "").strip()[:160],
        "image": str(raw.get("image") or "").strip(),
        "url": str(raw.get("url") or "").strip(),
        "source": str(raw.get("source") or "Ticketmaster").strip()[:60],
        "popularity": int(raw.get("popularity") or 70),
        "featured": bool(raw.get("featured", False)),
        "zh_enhanced": bool(raw.get("zh_enhanced", False)),
    }


# ---------------------------------------------------------------------------
# Source 1: Ticketmaster Discovery API v2 (Official API when API key is set)
# ---------------------------------------------------------------------------
def _pick_tm_image(images: list[dict[str, Any]]) -> str:
    if not images:
        return ""
    ranked = sorted(
        (img for img in images if isinstance(img, dict) and img.get("url")),
        key=lambda x: (
            0 if x.get("ratio") in ("16_9", "3_2") else 1,
            abs(int(x.get("width") or 0) - 640),
        ),
    )
    return str(ranked[0].get("url", "")).strip() if ranked else ""


def fetch_ticketmaster_discovery_api(today: date) -> list[dict[str, Any]]:
    if not TICKETMASTER_API_KEY:
        print("[Ticketmaster API] TICKETMASTER_API_KEY not set; skipping API query.")
        return []

    start_iso = f"{today.isoformat()}T00:00:00Z"
    end_iso = f"{(today + timedelta(days=240)).isoformat()}T23:59:59Z"
    results: list[dict[str, Any]] = []

    for cc in TM_COUNTRIES:
        size = 45 if cc in ("US", "GB") else 15
        params = urllib.parse.urlencode(
            {
                "apikey": TICKETMASTER_API_KEY,
                "classificationId": TM_HIPHOP_CLASSIFICATION_ID,
                "countryCode": cc,
                "startDateTime": start_iso,
                "endDateTime": end_iso,
                "sort": "relevance,desc",
                "size": size,
            }
        )
        url = f"https://app.ticketmaster.com/discovery/v2/events.json?{params}"
        try:
            payload = _http_get_json(url, timeout=15)
        except Exception as exc:
            print(f"[Ticketmaster API] {cc} failed: {exc}")
            continue

        events = payload.get("_embedded", {}).get("events", [])
        for ev in events:
            name = str(ev.get("name") or "").strip()
            ev_url = str(ev.get("url") or "").strip()
            dates = ev.get("dates") or {}
            start = dates.get("start") or {}
            local_date = str(start.get("localDate") or "").strip()
            if not name or not local_date or not ev_url:
                continue
            local_time = str(start.get("localTime") or "")[:5]
            status_code = str((dates.get("status") or {}).get("code") or "onsale").lower()
            if status_code in ("cancelled", "canceled", "postponed"):
                continue

            venues = (ev.get("_embedded") or {}).get("venues") or []
            v0 = venues[0] if venues else {}
            venue_name = str(v0.get("name") or "").strip()
            city_en = str((v0.get("city") or {}).get("name") or "").strip()
            state_code = str((v0.get("state") or {}).get("stateCode") or "").strip()
            country_code = str((v0.get("country") or {}).get("countryCode") or cc).upper()
            addr_line = str((v0.get("address") or {}).get("line1") or "").strip()
            full_addr = ", ".join(p for p in [addr_line, city_en, state_code, country_code] if p)

            attractions = (ev.get("_embedded") or {}).get("attractions") or []
            artist = str(attractions[0].get("name") or "").strip() if attractions else name.split(" - ")[0].split(":")[0].strip()
            supports = [str(a.get("name") or "").strip() for a in attractions[1:4] if a.get("name")]

            pr_list = ev.get("priceRanges") or []
            price_str = "以票务页为准"
            if pr_list and isinstance(pr_list[0], dict):
                p0 = pr_list[0]
                cur = {"USD": "$", "GBP": "£", "EUR": "€", "CAD": "CA$", "AUD": "A$"}.get(
                    str(p0.get("currency") or "").upper(), str(p0.get("currency") or "")
                )
                pmin = p0.get("min")
                pmax = p0.get("max")
                if pmin and pmax and pmax > pmin:
                    price_str = f"{cur}{int(round(float(pmin)))} – {cur}{int(round(float(pmax)))}"
                elif pmin:
                    price_str = f"{cur}{int(round(float(pmin)))} 起"

            low_name = name.lower()
            ev_type = "festival" if ("festival" in low_name or "fest" in low_name) else (
                "club" if any(k in venue_name.lower() for k in ("club", "lounge", "bar", "basement")) else "tour"
            )
            city_display = f"{city_en}, {state_code}" if (country_code == "US" and state_code) else city_en
            city_zh = _translate_city(city_en)

            results.append(
                _normalize_concert(
                    {
                        "id": f"tm_{ev.get('id') or _make_id('tm', ev_url)}",
                        "artist": artist,
                        "title": name,
                        "title_en": name,
                        "subtitle": f"{artist} 将于 {local_date} 登陆{city_zh or city_en} {venue_name}，官方票务由 Ticketmaster 发售。",
                        "date": local_date,
                        "time": local_time,
                        "state_code": state_code,
                        "city": city_zh or city_en,
                        "city_en": city_display,
                        "country": country_code,
                        "venue": venue_name,
                        "address": full_addr,
                        "type": ev_type,
                        "status": "presale" if status_code == "offsale" else "onsale",
                        "status_label": "即将开票 / 待售" if status_code == "offsale" else "在售",
                        "price_range": price_str,
                        "support": ", ".join(supports),
                        "image": _pick_tm_image(ev.get("images") or []),
                        "url": ev_url,
                        "source": f"Ticketmaster {country_code}",
                        "popularity": 90 if ev_type == "festival" else 84,
                        "zh_enhanced": False,
                    }
                )
            )
        time.sleep(0.25)

    print(f"[Ticketmaster API] fetched {len(results)} events.")
    return results


# ---------------------------------------------------------------------------
# Source 2: Ticketmaster UK Hip-Hop Guide (Zero-Key Live Scraper)
# ---------------------------------------------------------------------------
def _parse_uk_date_range(date_text: str, today: date) -> tuple[str, str]:
    txt = html.unescape(date_text or "").strip()
    # Matches dd/mm/yyyy or dd/mm
    matches = re.findall(r"(\d{1,2})/(\d{1,2})(?:/(\d{4}))?", txt)
    if not matches:
        # Try "March 2027" etc.
        m_month = re.search(
            r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})\b",
            txt,
            re.I,
        )
        if m_month:
            dt = datetime.strptime(f"1 {m_month.group(1)} {m_month.group(2)}", "%d %B %Y").date()
            return dt.isoformat(), ""
        return "", ""

    parsed: list[date] = []
    # Find explicit year if any
    explicit_year = next((int(y) for _, _, y in matches if y), None)
    for d_s, m_s, y_s in matches[:2]:
        d_i, m_i = int(d_s), int(m_s)
        y_i = int(y_s) if y_s else (explicit_year or today.year)
        try:
            cand = date(y_i, m_i, d_i)
            if not y_s and not explicit_year and cand < today - timedelta(days=30):
                cand = date(y_i + 1, m_i, d_i)
            parsed.append(cand)
        except ValueError:
            continue
    if not parsed:
        return "", ""
    start = parsed[0].isoformat()
    end = parsed[1].isoformat() if len(parsed) > 1 and parsed[1] > parsed[0] else ""
    return start, end


def fetch_ticketmaster_uk_guide(today: date) -> list[dict[str, Any]]:
    url = "https://guides.ticketmaster.co.uk/concerts-and-tours-guide/hip-hop-guide/"
    try:
        page = _http_get(url, timeout=15)
    except Exception as exc:
        print(f"[TM UK Guide] fetch failed: {exc}")
        return []

    # Slice to the main artist roster section so top news/featured teasers never cross-match
    anchor = page.find("Catch your favourite artists live")
    section = page[anchor:] if anchor != -1 else page
    raw_chunks = re.split(r'(?=<div class="details">)', section)

    items: list[dict[str, Any]] = []
    blocks: list[tuple[str, str, str, str, str, str]] = []
    for chunk in raw_chunks[1:]:
        m_h3 = re.search(r"<h3[^>]*>(.*?)</h3>", chunk, re.S)
        m_date = re.search(r'<p class="date">(.*?)</p>', chunk, re.S)
        m_venue = re.search(r'<p class="venue">(.*?)</p>', chunk, re.S)
        m_desc = re.search(r'<div class="description">(.*?)</div>', chunk, re.S)
        m_link = re.search(r'<a href="(https://www\.ticketmaster\.co\.uk/[^"]+)"', chunk, re.S)
        if not (m_h3 and m_date and m_link):
            continue
        img_candidates = re.findall(r'<img[^>]+src="([^"]+)"', chunk, re.S)
        chosen_img = next(
            (u for u in img_candidates if "/themes/" not in u and not u.lower().endswith(".svg")),
            "",
        )
        blocks.append(
            (
                chosen_img,
                m_h3.group(1),
                m_date.group(1),
                m_venue.group(1) if m_venue else "",
                m_desc.group(1) if m_desc else "",
                m_link.group(1),
            )
        )

    known_uk_zh: dict[str, tuple[str, str, int, bool]] = {
        "a boogie wit da hoodie": (
            "纽约布朗克斯旋律说唱代表庆祝首专《Artist》十周年英国巡演，特邀 Cash Cobain 助阵伦敦 The O2 与曼彻斯特 Co-op Live。",
            "£55 起",
            97,
            True,
        ),
        "westside gunn": (
            "Griselda 厂牌核心人物携新专辑《HEELMATIC》登陆英国，特邀 Smoke DZA、Brother Tom Sos 与 DJ RellyRell 同台。",
            "£40 起",
            96,
            True,
        ),
        "isaiah rashad": (
            "TDE 实力派说唱歌手英国专场巡演（伦敦 O2 Forum Kentish Town / 曼彻斯特 O2 Ritz），献唱经典神专曲目。",
            "£38 起",
            93,
            False,
        ),
        "jpegmafia": (
            "实验说唱鬼才 JPEGMAFIA 带来 2027「Experimental Rap」英国巡演，以极致工业失真鼓点与高能现场著称。",
            "£34 起",
            94,
            False,
        ),
        "saint levant": (
            "多语种跨界说唱新锐 AFANDI WORLD TOUR 登陆伦敦 Eventim Apollo 与曼彻斯特 O2 Victoria Warehouse。",
            "£36 起",
            88,
            False,
        ),
        "lancey foux": (
            "伦敦先锋迷幻 Trap 代表人物 2027 英国专场巡演，融合英式地下说唱与前卫视觉美学。",
            "£32 起",
            86,
            False,
        ),
        "eve": (
            "费城传奇女说唱巨星 EVE 携《Scorpion》主题巡演登陆伦敦 O2 Forum Kentish Town。",
            "£45 起",
            89,
            False,
        ),
        "n-dubz": (
            "英国经典 Hip-Hop / Grime 组合 N-Dubz 开启 2027《The Legacy Tour》全英体育馆巡演（含伦敦 The O2、曼彻斯特 Co-op Live）。",
            "£48 起",
            90,
            False,
        ),
        "night lovell": (
            "加拿大暗黑说唱代表 Night Lovell 登陆伦敦与曼彻斯特双城专场，低频暗涌现场。",
            "£30 起",
            85,
            False,
        ),
        "pa salieu": (
            "英国考文垂 Afro-Swing 与硬核说唱实力新星 2027 英国多城巡演。",
            "£28 起",
            84,
            False,
        ),
        "sampa the great": (
            "赞比亚裔澳洲说唱才女领衔伦敦 Village Underground 专场，融合非洲律动与意识说唱。",
            "£28 起",
            83,
            False,
        ),
        "sarkodie": (
            "非洲说唱天王 Sarkodie 领衔伦敦 The O2 万人场馆「Rapperholic 2027」特别专场。",
            "£50 起",
            85,
            False,
        ),
    }

    for img_src, h3_raw, date_raw, venue_raw, desc_raw, ticket_url in blocks:
        artist = _strip_tags(h3_raw)
        if not artist:
            continue
        date_text = _strip_tags(date_raw)
        venue_text = _strip_tags(venue_raw)
        desc_text = _strip_tags(desc_raw)
        start_d, end_d = _parse_uk_date_range(date_text or desc_text, today)
        if not start_d:
            continue
        if end_d and end_d < today.isoformat():
            continue
        if not end_d and start_d < (today - timedelta(days=1)).isoformat():
            continue

        low = artist.lower()
        city_en = "London" if "london" in (venue_text + " " + desc_text).lower() else (
            "Manchester" if "manchester" in (venue_text + " " + desc_text).lower() else "UK Multi-City"
        )
        city_zh = "伦敦" if city_en == "London" else ("曼彻斯特" if city_en == "Manchester" else "英国多城")

        meta = known_uk_zh.get(low)
        if meta:
            subtitle, price_str, pop, is_feat = meta
            zh_done = True
        else:
            subtitle = f"{artist} 2027 英国巡演（{venue_text or '英国多城'}）。{desc_text[:120]}"
            price_str = "以票务页为准"
            pop = 80
            is_feat = False
            zh_done = False

        # Keep real artist photos (including .avif which /api/img converts to WebP), skip theme icons
        clean_img = img_src.strip()
        if clean_img.endswith(".svg") or "/themes/" in clean_img:
            clean_img = ""

        items.append(
            _normalize_concert(
                {
                    "id": _make_id("tmuk", f"{artist}|{start_d}|{ticket_url}"),
                    "artist": artist,
                    "title": f"{artist} · 2027 英国巡演",
                    "title_en": f"{artist} UK Tour 2027",
                    "subtitle": subtitle,
                    "date": start_d,
                    "end_date": end_d,
                    "time": "19:00",
                    "city": city_zh,
                    "city_en": city_en,
                    "country": "GB",
                    "venue": venue_text or "Various Venues, UK",
                    "address": f"{venue_text or 'London'}, United Kingdom",
                    "type": "festival" if "festival" in (venue_text + desc_text).lower() else "tour",
                    "status": "onsale",
                    "status_label": "火热在售" if pop >= 93 else "在售",
                    "price_range": price_str,
                    "support": "Cash Cobain" if "boogie" in low else ("Smoke DZA, Brother Tom Sos" if "westside gunn" in low else ""),
                    "image": clean_img,
                    "url": ticket_url,
                    "source": "Ticketmaster UK",
                    "popularity": pop,
                    "featured": is_feat,
                    "zh_enhanced": zh_done,
                }
            )
        )

    print(f"[TM UK Guide] parsed {len(items)} UK/EU tours.")
    return items


# ---------------------------------------------------------------------------
# Source 3: ShowStart (秀动) Nationwide Chinese Hip-Hop Concerts
# ---------------------------------------------------------------------------
def _fetch_showstart_poster(event_url: str) -> str:
    try:
        page = _http_get(event_url, timeout=10)
    except Exception:
        return ""
    # Prefer direct 640x thumbnail or first high-res poster from __NUXT__
    m_direct = re.search(r'https://s\d\.showstart\.com/img/[^"\'\s<>]+\.(?:jpg|jpeg|png|webp)', page)
    if m_direct:
        return m_direct.group(0).split("\\")[0]
    m_esc = re.search(r'https?:\\u002F\\u002Fs\d\.showstart\.com\\u002Fimg\\u002F[^"\'\s<>]+\.(?:jpg|jpeg|png|webp)', page)
    if m_esc:
        return m_esc.group(0).replace("\\u002F", "/").replace("http://", "https://")
    return ""


def _parse_showstart_datetime(time_str: str) -> tuple[str, str]:
    # Examples: "时间：2026/12/30 20:00", "时间：2027/01/16 20:00", "时间：2027.01.10"
    m = re.search(r"(20\d{2})[/.-](\d{1,2})[/.-](\d{1,2})(?:\s+(\d{1,2}:\d{2}))?", time_str or "")
    if not m:
        return "", ""
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    hm = m.group(4) or "20:00"
    if len(hm) == 4:
        hm = "0" + hm
    return f"{y:04d}-{mo:02d}-{d:02d}", hm


def fetch_showstart_cn(today: date, existing_by_url: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    detail_fetches = 0
    max_detail_fetches = 18

    for page_no in (1, 2, 3):
        list_url = f"https://www.showstart.com/event/list?pageNo={page_no}&pageSize=30&cityCode=0&showStyle=6"
        try:
            page = _http_get(list_url, timeout=14)
        except Exception as exc:
            print(f"[ShowStart] page {page_no} failed: {exc}")
            break

        cards = re.findall(r'<a[^>]+href="(/event/\d+)"[^>]*>(.*?)</a>', page, re.S)
        if not cards:
            break

        for href, body in cards:
            ev_url = f"https://www.showstart.com{href}"
            if ev_url in seen_urls:
                continue
            seen_urls.add(ev_url)

            m_title = re.search(r'<div class="title">(.*?)</div>', body, re.S)
            m_artist = re.search(r'<div class="artist">(.*?)</div>', body, re.S)
            m_price = re.search(r'<div class="price">(.*?)</div>', body, re.S)
            m_time = re.search(r'<div class="time">(.*?)</div>', body, re.S)
            m_addr = re.search(r'<div class="addr">(.*?)</div>', body, re.S)

            title = _strip_tags(m_title.group(1)) if m_title else ""
            if not title:
                continue
            # Filter out obvious K-Pop-only or non-hiphop hotel parties with no rap artist
            artist_raw = _strip_tags(m_artist.group(1)) if m_artist else ""
            artist_clean = re.sub(r"^艺人[:：]\s*", "", artist_raw).strip()
            low_title = title.lower()
            if not artist_clean and any(k in low_title for k in ("kpop", "艾迪逊酒店", "酒水", "夜店派对")):
                continue

            date_str, hm = _parse_showstart_datetime(_strip_tags(m_time.group(1)) if m_time else "")
            if not date_str or date_str < today.isoformat():
                continue

            addr_raw = _strip_tags(m_addr.group(1)) if m_addr else ""
            cm = re.match(r"^\[([^\]]+)\]\s*(.*)$", addr_raw)
            city = cm.group(1).strip() if cm else "中国"
            venue = cm.group(2).strip() if cm else addr_raw

            price_raw = _strip_tags(m_price.group(1)) if m_price else ""
            price_clean = re.sub(r"^价格[:：]\s*", "", price_raw).strip() or "以秀动票务为准"

            # Extract primary artist name
            if artist_clean:
                parts = [p.strip() for p in re.split(r"[/、,&，]+", artist_clean) if p.strip()]
                primary_artist = parts[0] if parts else artist_clean
                support_str = " / ".join(parts[1:5]) if len(parts) > 1 else ""
            else:
                primary_artist = re.split(r"[「『【\-—|｜\s]", title)[0].strip() or title[:18]
                support_str = ""

            is_fest = any(k in title for k in ("音乐节", "嘉年华", "跨年专场", "烟火"))
            is_tour = any(k in title for k in ("巡演", "专场", "演唱会", "TOUR", "Tour"))
            ev_type = "festival" if is_fest else ("tour" if is_tour else "club")

            hay = f"{title} {artist_clean}"
            is_top = any(a.lower() in hay.lower() for a in CN_TOP_ARTISTS)
            pop = 92 if is_top else (82 if is_tour else 74)

            # Reuse cached poster or fetch detail page cleanly (bounded)
            cached = existing_by_url.get(ev_url)
            poster = str(cached.get("image") or "") if cached else ""
            if not poster and detail_fetches < max_detail_fetches and (is_top or len(items) < 16):
                poster = _fetch_showstart_poster(ev_url)
                detail_fetches += 1
                time.sleep(0.2)

            if artist_clean:
                subtitle = f"阵容：{artist_clean} · 登陆{city} {venue}，秀动官方在线售票。"
            else:
                subtitle = f"中国说唱现场演出，登陆{city} {venue}，秀动官方在线售票。"

            items.append(
                _normalize_concert(
                    {
                        "id": _make_id("ss", ev_url),
                        "artist": primary_artist[:48],
                        "title": title,
                        "title_en": "",
                        "subtitle": subtitle,
                        "date": date_str,
                        "time": hm,
                        "city": city,
                        "city_en": "",
                        "country": "CN",
                        "region": "CN",
                        "country_label": "中国",
                        "venue": venue or f"{city} Livehouse",
                        "address": f"{city} · {venue}" if venue else city,
                        "type": ev_type,
                        "type_label": "音乐节 / 拼盘" if ev_type == "festival" else ("巡演 / 专场" if ev_type == "tour" else "Livehouse"),
                        "status": "onsale",
                        "status_label": "在售",
                        "price_range": price_clean,
                        "support": support_str,
                        "image": poster,
                        "url": ev_url,
                        "source": "秀动 ShowStart",
                        "popularity": pop,
                        "featured": is_top and len([x for x in items if x.get("featured")]) < 2,
                        "zh_enhanced": True,
                    }
                )
            )
        time.sleep(0.35)

    # Sort CN shows by popularity + date, keep top 36 freshest & highest-signal shows
    items.sort(key=lambda x: (-x["popularity"], x["date"]))
    kept = items[:36]
    print(f"[ShowStart CN] parsed {len(items)} shows, kept top {len(kept)} (detail posters fetched: {detail_fetches}).")
    return kept


# ---------------------------------------------------------------------------
# Optional Gemini Chinese Editorial Enhancement (for new international events)
# ---------------------------------------------------------------------------
def _call_gemini_enhance(batch: list[dict[str, Any]]) -> list[dict[str, Any]] | None:
    if not GEMINI_API_KEY or not batch:
        return None
    prompt_items = [
        {
            "id": x["id"],
            "artist": x["artist"],
            "title": x["title_en"] or x["title"],
            "city": x["city"],
            "country": x["country_label"],
            "venue": x["venue"],
            "date": x["date"],
            "support": x["support"],
            "raw_desc": x["subtitle"],
        }
        for x in batch
    ]
    sys_prompt = (
        "你是 DopeMusicCN 的资深说唱音乐演出编辑。根据输入的欧美 Hip-Hop/Rap 演出 JSON 数组，"
        "为每场演出生成简短、地道、信息密度高的简体中文介绍，严格返回等长 JSON 数组（字段：id, title_zh, subtitle_zh, venue_note_zh）：\n"
        "1. 艺人名、厂牌名、专辑名、场馆英文名保持原文，不要硬译。\n"
        "2. title_zh：简洁有吸引力的中文/双语场次标题（<=48字）。\n"
        "3. subtitle_zh：1~2句中文导语（<=90字），点出艺人风格、巡演主题或嘉宾看点，严禁编造事实。\n"
        "4. venue_note_zh：1句简短场馆或观演说明（<=60字，如不确定场馆细节可简述所在城市与入场提示）。\n"
        "5. 仅输出合法 JSON 数组，不要 Markdown 代码块。"
    )
    body = {
        "systemInstruction": {"parts": [{"text": sys_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": json.dumps(prompt_items, ensure_ascii=False)}]}],
        "generationConfig": {
            "temperature": 0.25,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {
                        "id": {"type": "STRING"},
                        "title_zh": {"type": "STRING"},
                        "subtitle_zh": {"type": "STRING"},
                        "venue_note_zh": {"type": "STRING"},
                    },
                    "required": ["id", "title_zh", "subtitle_zh", "venue_note_zh"],
                },
            },
        },
    }
    models = [GEMINI_MODEL] + [m for m in FALLBACK_GEMINI_MODELS if m != GEMINI_MODEL]
    for model in models:
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={GEMINI_API_KEY}"
        for attempt in range(2):
            try:
                req = urllib.request.Request(
                    endpoint,
                    data=json.dumps(body).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=30) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                text = data["candidates"][0]["content"]["parts"][0]["text"]
                parsed = json.loads(text)
                if isinstance(parsed, list):
                    return parsed
            except urllib.error.HTTPError as he:
                if he.code == 429 and attempt == 0:
                    time.sleep(2.5)
                    continue
                break
            except Exception:
                break
    return None


def enhance_international_with_gemini(items: list[dict[str, Any]], max_items: int = 24) -> int:
    if not GEMINI_API_KEY:
        return 0
    pending = [x for x in items if x["region"] != "CN" and not x.get("zh_enhanced")]
    pending.sort(key=lambda x: (-x["popularity"], x["date"]))
    pending = pending[:max_items]
    if not pending:
        return 0

    by_id = {x["id"]: x for x in items}
    updated = 0
    for i in range(0, len(pending), 8):
        chunk = pending[i : i + 8]
        out = _call_gemini_enhance(chunk)
        if not out:
            continue
        for row in out:
            target = by_id.get(row.get("id"))
            if not target:
                continue
            if row.get("title_zh"):
                target["title"] = str(row["title_zh"]).strip()[:200]
            if row.get("subtitle_zh"):
                target["subtitle"] = str(row["subtitle_zh"]).strip()[:360]
            if row.get("venue_note_zh") and not target.get("venue_note"):
                target["venue_note"] = str(row["venue_note_zh"]).strip()[:240]
            target["zh_enhanced"] = True
            updated += 1
        time.sleep(0.7)
    print(f"[Gemini] Chinese-enhanced {updated}/{len(pending)} international concerts.")
    return updated


def _dedupe_key(item: dict[str, Any]) -> str:
    artist = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", item.get("artist", "").lower())
    city = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", item.get("city", "").lower())
    return f"{artist}|{item.get('date', '')}|{city}"


def main() -> None:
    today = datetime.now(timezone.utc).date()
    cutoff = (today - timedelta(days=1)).isoformat()

    existing_items: list[dict[str, Any]] = []
    if DATA_FILE.exists():
        try:
            old_data = json.loads(DATA_FILE.read_text(encoding="utf-8"))
            existing_items = old_data.get("items", []) if isinstance(old_data, dict) else []
        except Exception:
            existing_items = []

    existing_by_id = {x.get("id"): x for x in existing_items if isinstance(x, dict) and x.get("id")}
    existing_by_url = {x.get("url"): x for x in existing_items if isinstance(x, dict) and x.get("url")}

    tm_api_items = fetch_ticketmaster_discovery_api(today)
    tm_uk_items = fetch_ticketmaster_uk_guide(today)
    baseline_items = [
        _normalize_concert(dict(b, zh_enhanced=True))
        for b in VERIFIED_INTERNATIONAL_BASELINE
        if (b.get("end_date") or b.get("date", "")) >= cutoff
    ]
    cn_items = fetch_showstart_cn(today, existing_by_url)

    # Merge priority: Ticketmaster Discovery API > Ticketmaster UK Guide > Verified Baseline > ShowStart CN
    merged: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    seen_urls: set[str] = set()

    for bucket in (tm_api_items, tm_uk_items, baseline_items, cn_items):
        for item in bucket:
            eff_end = item.get("end_date") or item.get("date") or ""
            if not eff_end or eff_end < cutoff:
                continue
            dk = _dedupe_key(item)
            u = item.get("url", "")
            if dk in seen_keys:
                continue
            if u and u in seen_urls and "classificationId=KnvZfZ7vAv1" not in u:
                continue

            # Preserve previous Gemini Chinese enhancement if same ID already enhanced
            prev = existing_by_id.get(item["id"])
            if prev and prev.get("zh_enhanced") and not item.get("zh_enhanced"):
                item["title"] = prev.get("title") or item["title"]
                item["subtitle"] = prev.get("subtitle") or item["subtitle"]
                item["venue_note"] = prev.get("venue_note") or item["venue_note"]
                item["zh_enhanced"] = True
            if prev and prev.get("image") and not item.get("image"):
                item["image"] = prev["image"]

            seen_keys.add(dk)
            if u:
                seen_urls.add(u)
            merged.append(item)

    # Optional Gemini Chinese enhancement for newly scraped international events
    enhance_international_with_gemini(merged)

    # Sort chronologically (nearest upcoming first), ties broken by popularity
    merged.sort(key=lambda x: (x.get("date") or "9999-12-31", -int(x.get("popularity") or 0)))

    payload = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sources": {
            "ticketmaster_api": bool(TICKETMASTER_API_KEY),
            "ticketmaster_api_count": len(tm_api_items),
            "ticketmaster_uk_count": len(tm_uk_items),
            "us_eu_featured_count": len(baseline_items),
            "showstart_cn_count": len(cn_items),
        },
        "total": len(merged),
        "items": merged,
    }

    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    DATA_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[fetch_concerts] Saved {len(merged)} upcoming concerts to {DATA_FILE}")


if __name__ == "__main__":
    main()

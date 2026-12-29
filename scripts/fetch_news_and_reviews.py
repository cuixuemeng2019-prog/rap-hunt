import json
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Optional

import feedparser
import httpx
from bs4 import BeautifulSoup

from fetch_x_news import fetch_x_news
from media_finder import find_album_cover, find_artist_photo, find_embedded_music_card
from translator import translate_items

DATA_DIR = Path("data")
DATA_DIR.mkdir(exist_ok=True)

MAX_SAVED_ITEMS = 60

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}

# hiphop_only=True 表示该源本身垂直聚焦说唱/Hip-Hop/R&B；False 表示综合音乐媒体，需经说唱相关性过滤
NEWS_FEEDS = [
    {"name": "HipHopMagz", "url": "https://hiphopmagz.com/feed/", "hiphop_only": True},
    {"name": "HipHopDX", "url": "https://hiphopdx.com/rss/news.xml", "hiphop_only": True},
    {"name": "XXL Mag", "url": "https://www.xxlmag.com/feed/", "hiphop_only": True},
    {"name": "AllHipHop", "url": "https://allhiphop.com/feed/", "hiphop_only": True},
    {"name": "Black America Web", "url": "https://blackamericaweb.com/category/entertainment/music/feed/", "hiphop_only": True},
    {"name": "Rap-Up", "url": "https://www.rap-up.com/feed/", "hiphop_only": True},
    {"name": "Uproxx Hip-Hop", "url": "https://uproxx.com/music/hip-hop/feed/", "hiphop_only": True},
    {"name": "Rolling Stone", "url": "https://www.rollingstone.com/music/music-news/feed/", "hiphop_only": False},
    {"name": "Uproxx", "url": "https://uproxx.com/music/feed/", "hiphop_only": False},
]

NEWS_HTML_SOURCES = [
    {"name": "HotNewHipHop", "url": "https://www.hotnewhiphop.com/articles/music", "hiphop_only": True},
    {"name": "REVOLT", "url": "https://www.revolt.tv/category/news", "sitemap_url": "https://www.revolt.tv/sitemap-article-1.xml", "hiphop_only": True},
    {"name": "HipHopMagz", "url": "https://hiphopmagz.com/", "hiphop_only": True},
]

REVIEW_FEEDS = [
    {"name": "RapReviews", "url": "https://www.rapreviews.com/category/review/feed/", "hiphop_only": True},
    {"name": "UndergroundHipHopBlog", "url": "https://undergroundhiphopblog.com/category/reviews/feed/", "hiphop_only": True},
    {"name": "Shatter The Standards", "url": "https://www.shatterthestandards.com/feed", "hiphop_only": True},
    {"name": "Pitchfork", "url": "https://pitchfork.com/feed/feed-album-reviews/rss", "hiphop_only": False},
    {"name": "Rolling Stone", "url": "https://www.rollingstone.com/music/music-album-reviews/feed/", "hiphop_only": False},
]

# 说唱 / Hip-Hop 主题关键词（避免常见英文单词如 future / common / logic / bars 导致误判）
HIPHOP_KEYWORDS_RE = re.compile(
    r"\b("
    r"hip[- ]?hop|rap|rapper|rappers|emcee|mixtape|freestyle|cypher|boom[- ]?bap|"
    r"trap music|uk drill|chicago drill|ny drill|grime|cloud rap|rage rap|pluggn?b|g[- ]?funk|"
    r"chopped and screwed|diss track|beatmaker|turntablist|spit(?:ting)? bars|16 bars|"
    r"roc nation|def jam|top dawg|tde|pgLang|dreamville|griselda|cactus jack|"
    r"young money|cash money|death row|bad boy records|aftermath|shady records|quality control|"
    r"stones throw|rhymesayers|brainfeeder|mass appeal|maybach music|ovo sound|"
    r"backwoodz|mello music|10k\.global|"
    r"kendrick lamar|drake|j\.?\s*cole|kanye west|jay-?z|eminem|lil wayne|"
    r"travis scott|metro boomin|playboi carti|tyler,?\s*the creator|"
    r"a\$ap rocky|asap rocky|asap ferg|nicki minaj|cardi b|megan thee stallion|"
    r"doja cat|glorilla|sexxy red|ice spice|doechii|little simz|noname|rapsody|"
    r"snoop dogg|dr\.?\s*dre|50 cent|lloyd banks|raekwon|ghostface killah|wu-?tang|"
    r"mf doom|madlib|j dilla|the alchemist|conductor williams|hit-?boy|"
    r"pharrell|timbaland|swizz beatz|dj premier|pete rock|9th wonder|kaytranada|"
    r"21 savage|young thug|gunna|lil baby|lil durk|lil uzi vert|kodak black|"
    r"nba youngboy|rod wave|polo g|baby keem|denzel curry|freddie gibbs|"
    r"benny the butcher|westside gunn|conway the machine|boldy james|rome streetz|"
    r"billy woods|armand hammer|earl sweatshirt|navy blue|mach-?hommy|"
    r"action bronson|joey bada\$\$|flatbush zombies|meechy darko|underachievers|"
    r"pusha t|clipse|killer mike|run the jewels|danny brown|jpegmafia|"
    r"schoolboy q|ab-?soul|jay rock|vince staples|isaiah rashad|big k\.?r\.?i\.?t\.?|lupe fiasco|"
    r"mos def|yasiin bey|talib kweli|black thought|the roots|outkast|andre 3000|"
    r"missy elliott|lauryn hill|busta rhymes|redman|method man|rakim|ice cube|"
    r"tupac|2pac|notorious b\.?i\.?g\.?|biggie|mac miller|nipsey hussle|pop smoke|"
    r"juice wrld|xxxtentacion|chief keef|gucci mane|rick ross|meek mill|big sean|"
    r"wiz khalifa|kid cudi|jack harlow|central cee|stormzy|skepta|"
    r"yeat|ken carson|destroy lonely|xaviersobased|nettspend|osamason|bigxthaplug|"
    r"don toliver|quavo|offset|takeoff|migos|rae sremmurd|swae lee|ty dolla|"
    r"vic spencer|don trip|ill bill|bishop lamont|max b|french montana|fabolous|"
    r"jadakiss|cam'?ron|jim jones|dipset|g-?unit|bone thugs|three 6 mafia|juicy j|"
    r"project pat|bun b|geto boys|curren\$y|larry june|dom kennedy|"
    r"sza|frank ocean|the weeknd|brent faiyaz|summer walker|kehlani|joyce wrice|beyonc[eé]|"
    r"dababy|boosie|g herbo|6lack|joe budden|kash doll|davido|bow wow|nick cannon|2 chainz|"
    r"plies|dmx|jid|fivio foreign|yfn lucci|ja rule|fat joe|dj akademiks|the-dream|thundercat|"
    r"yeezy|sexyy red|doja kitty|lil yachty|carti|rapping|freestyling|"
    r"music video|new album|new single|album of the year|no skips|soundcloud|spotify|apple music|"
    r"billboard|grammy|grammys|rolling loud|genius lyrics|hip hop|r&b|rnb|studio session"
    r")\b|(?<![a-z])t\.i\.(?![a-z])|(?:说唱|专辑|新歌|单曲|音乐录影带|巡演|音乐节)",
    re.I,
)

JUNK_IMAGE_RE = re.compile(
    r"(\.svg(\?|$)|/assets/src/|/wp-content/themes/|google-preferred|"
    r"townsquare\.media/wp-content/uploads/|(?:www\.)?xxlmag\.png|"
    r"/xxl(?:-trimmed-spacing|bgmobile\d*|-fb-image\d*)?\.(?:png|jpe?g|webp)|"
    r"logo|avatar|icon|sprite|pixel|1x1|spacer|placeholder|badge|button|share|newsletter|"
    r"gravatar\.com|doubleclick|googlesyndication|facebook\.com/tr)",
    re.I,
)

JUNK_IMAGE_ALT_RE = re.compile(
    r"\b(?:xxl\s*logo|site\s*logo|brand\s*logo|magazine\s*logo|app\s*icon|mobile\s*app)\b|^\s*logo\s*$",
    re.I,
)

JUNK_TEXT_RE = re.compile(
    r"^("
    r"no score yet,?\s*be the first to add\.?|"
    r"view this post on instagram|a post shared by|"
    r"subscribe|sign up|read more|follow us|copyright|all rights reserved|cookie|"
    r"advertisement|sponsored|trending stories|most popular|recommended for you|"
    r"related(?: stories| articles| news)?|get the latest|join our newsletter|"
    r"share this article|share on pinterest|pin it|leave a comment|leave a reply|reader interactions|"
    r"分享到\s*pinterest|在\s*pinterest\s*上分享|"
    r"comments?|loading\.\.\.|more from\b|more on\b|editor['’]?s picks|"
    r"in this article|click here|watch now|listen now"
    r")",
    re.I,
)

# 遇到以下标题/文本时说明正文已结束（评论区、读者互动、延展阅读等），立即截断后续节点
STOP_SECTION_RE = re.compile(
    r"^("
    r"reader interactions|leave a reply(?:\s+cancel reply)?|"
    r"\d+\s+thoughts?\s+on\b|"
    r"related(?:\s+(?:news|stories|articles|posts|content))?\s*:?$|"
    r"more\s+(?:from|on|in)\b|"
    r"recommended(?:\s+for\s+you)?\s*:?$|"
    r"trending(?:\s+(?:stories|now))?\s*:?$|"
    r"popular(?:\s+(?:stories|now))?\s*:?$|"
    r"you\s+may\s+also\s+like\b|"
    r"read\s+next\s*:?$|read\s+more\s*:?$|"
    r"in\s+this\s+article\s*:?$|comments?\s*:?$"
    r")",
    re.I,
)

# 纯外部链接文本行（如 https://www.youtube.com/... / https://instagram.com/...）
BARE_URL_RE = re.compile(r"^https?://\S+$", re.I)

# XXL Mag / HipHopDX 等站点的外链媒体/图集引导标题与引导语
EXTERNAL_MEDIA_HEADING_RE = re.compile(
    r"^(?:watch|listen(?:\s+to)?|see|check\s+out|stream|read\s+more|view)\b",
    re.I,
)
EMBED_LEADIN_RE = re.compile(
    r"^(?:check\s+out|watch|listen\s+to|see|stream|view)\b.{0,140}\bbelow[.!?:]?\s*$",
    re.I,
)

# 敏感事件过滤（暴乱、犯罪、暴力、毒品、刑事案件、冲突抗议等）；避免误伤正常音乐作品/艺人名（如 ghostwriter、Tragedy Khadafi、Christmas Trees）
SENSITIVE_EVENT_EN_RE = re.compile(
    r"(?:"
    # Riots, protests & civil unrest / mass violence
    r"\b(?:riot|riots|rioting|rioter|looting|mob\s+violence|civil\s+unrest|mass\s+shooting|terroris[mt]|bomb\s+threat|arson|stabbing|stabbed|"
    r"protest(?:s|ers|ing)?|demonstration(?:s|rs)?|pro-palestinian|pro-israel|political\s+rally|riot\s+police|clashes?\s+with\s+police)\b"
    # Violent crimes, fights & weapons
    r"|\b(?:murder|murdered|homicide|manslaughter|convicted\s+killer|killed\s+in\s+a\s+shooting|fatal\s+shooting|shot\s+dead|"
    r"being\s+shot|been\s+shot|was\s+shot|were\s+shot|got\s+shot|gets\s+shot|"
    r"shooting\s+(?:case|incident|victim|suspect)|drive-by|gunfire|gunshot|gun\s+threat|gun\s+charge|weapon\s+charge|"
    r"firearm\s+charge|illegal\s+gun|kidnap(?:ping|ped)?|abduct(?:ion|ed)?|armed\s+robbery|robbery\s+(?:case|charge|suspect)|"
    r"burglary|carjacking|breaking\s+into\s+(?:a\s+|an\s+|the\s+)?(?:school|house|home|store|building|bank|car|apartment|gym|business)|"
    r"broke\s+into\s+(?:a\s+|an\s+|the\s+)?(?:school|house|home|store|building|bank|car|apartment|gym|business)|trespassing|"
    r"assault\s+charge|aggravated\s+assault|battery\s+(?:case|charge)|domestic\s+violence|death\s+threat|"
    r"fist\s*fight|brawl|brawling|are\s+fighting|jumped\s+by|beats?\s+up|beaten\s+up|"
    r"extortion|racketeering|rico\s+(?:case|trial|indictment|charge)|gang\s+(?:violence|shooting|war|indictment))\b"
    # Arrests, jail, prison & criminal trials
    r"|\b(?:arrested|booked\s+into\s+jail|out\s+of\s+jail|sent\s+to\s+jail|behind\s+bars|"
    r"prison\s+(?:menu|cell|life|time|inmate|guard|sentence)|jailed|imprisoned|"
    r"sentenced\s+to\s+\d+|felony|indicted|indictment|mugshot|bail\s+denied|criminal\s+charge|criminal\s+trial|"
    r"murder\s+trial|retrial|convicted\s+of|pleads?\s+guilty|guilty\s+verdict|parole|probation\s+violation|police\s+custody|"
    r"warrant\s+for\s+arrest|fbi\s+raid|federal\s+raid|homeland\s+security\s+raid|freed\s+after\s+(?:nearly\s+)?\d+\s+years|"
    r"pardon\s+lifts|pardon(?:ed)?\s+after)\b"
    # Sexual crimes & trafficking
    r"|\b(?:sexual\s+assault|sexual\s+battery|sexual\s+abuse|sexual\s+misconduct|sexual\s+demands?|sex\s+trafficking|"
    r"human\s+trafficking|rape|raped|child\s+abuse|pedophil|grooming\s+allegations?)\b"
    # Drugs & narcotics
    r"|\b(?:drug\s+(?:trafficking|possession|charge|arrest|bust|ring|cartel|smuggling|conviction|offense|case)|anti-drug|"
    r"narcotics|fentanyl|cocaine|heroin|methamphetamine|meth\s+lab|opioid|overdose|overdosed|"
    r"marijuana\s+(?:arrest|charge|bust|possession)|weed\s+(?:arrest|charge|bust)|cannabis\s+(?:arrest|charge|bust)|"
    r"dui\s+arrest|dwi\s+arrest)\b"
    r")",
    re.I,
)

# 仅匹配标题/摘要的敏感词（防止在回顾传记类音乐文章正文中误伤如 "10 Essential Tragedy Khadafi Songs"）
SENSITIVE_HEAD_ONLY_EN_RE = re.compile(r"\b(?:in\s+jail|in\s+prison)\b", re.I)

SENSITIVE_EVENT_ZH_RE = re.compile(
    r"(?:暴乱|骚乱|暴动|打砸抢|恐怖袭击|游行|示威|抗议活动|爆发冲突|打架|斗殴|潜入|非法闯入|"
    r"枪击|枪杀|持枪|涉枪|枪支威胁|枪支指控|谋杀|杀人犯|凶杀|命案|"
    r"绑架|劫持|持械抢劫|入室盗窃|殴打指控|蓄意伤害|家庭暴力|家暴|死亡威胁|性侵|强奸|性骚扰|性要求|"
    r"人口贩卖|性交易|毒品|贩毒|吸毒|涉毒|禁毒|藏毒|海洛因|可卡因|芬太尼|冰毒|药物过量|"
    r"被捕|入狱|出狱|狱中|监狱|看守所|判刑|监禁|重罪|刑事指控|保释|通缉|联邦突袭|谋杀重审|冤狱|重审|赦免)"
)

# 拳击格斗、体育赛事与博彩（老虎机/赌球）过滤（仅匹配标题/摘要/引用推文，保留音乐节演出现场及歌词/曲名中顺带提及词汇的音乐稿件）
OFFTOPIC_SPORTS_GAMBLING_EN_RE = re.compile(
    r"(?:"
    # Boxing / MMA / Combat Sports
    r"\b(?:boxing|boxer|heavyweight|middleweight|lightweight|welterweight|featherweight|"
    r"knocked\s+out|gets?\s+ko['’]?d|ko['’]?d|tko|ufc|mma|wwe|kickboxing|"
    r"title\s+fight|comeback\s+fight|boxing\s+match|boxing\s+bout|fight\s+night|"
    r"round\s+\d+\s+(?:ko|knockout|tko|stoppage)|in\s+round\s+\d+|"
    r"jake\s+paul|logan\s+paul|floyd\s+mayweather|c[eé]dric\s+doumb[eé]|anthony\s+joshua|"
    r"tyson\s+fury|canelo|gervonta\s+davis|ryan\s+garcia|conor\s+mcgregor|dana\s+white)\b"
    # Sports Events / Leagues / Teams / Non-Music Athlete News
    r"|\b(?:nfl|mlb|nhl|ncaa|fifa|uefa|mls|wnba|premier\s+league|champions\s+league|world\s+cup|olympics|olympic\s+games|"
    r"super\s+bowl\s+(?:game|win|loss|odds|bet|champ|matchup)|"
    r"nba\s+(?:game|finals|playoffs|season|christmas|draft|trade|star|player|team|league|mvp|rookie|coach)|"
    r"youth\s+basketball|basketball\s+(?:league|game|team|player|coach|court)|"
    r"football\s+(?:game|team|player|coach|season|league)|baseball\s+(?:game|team|player|league)|"
    r"soccer\s+(?:game|match|team|player|league)|tennis\s+(?:match|open|tournament)|golf\s+(?:tournament|open)|"
    r"formula\s*1|f1\s+(?:race|grand\s+prix)|"
    r"76ers|lakers|celtics|warriors|knicks|bucks|nuggets|mavericks|clippers|chiefs|eagles|cowboys|49ers|yankees|dodgers|"
    r"lebron\s+james|bronny\s+james|kevin\s+durant|jaylen\s+brown|steph(?:en)?\s+curry|shohei\s+ohtani|lionel\s+messi|cristiano\s+ronaldo|"
    r"playoffs?|quarterback|touchdown|home\s+run|shooting\s+hoops|christmas\s+day\s+game|father-son\s+duo\s+to\s+play\s+against)\b"
    # Gambling / Casino / Slots / Sports Betting
    r"|\b(?:slot\s+machines?|playing\s+slots|online\s+slots|slots|casino|casinos|gambling|gamble|gambler|"
    r"sportsbook|sports\s+betting|betting\s+on|placed\s+a\s+bet|places?\s+a\s+bet|bets?\s+\$[\d,.]+|"
    r"bet\s+on\s+(?:the\s+)?(?:fight|game|match)|parlay|parlays|blackjack|roulette|"
    r"poker\s+(?:game|tournament|table|room)|jackpot|wager(?:ed|ing|s)?|bookmaker|betting\s+odds|"
    r"rainbet|stake\.com|stake\s+casino|roobet|draftkings|fanduel|prizepicks|betmgm|caesars\s+sportsbook|bovada|polymarket|kalshi)\b"
    r")",
    re.I,
)

OFFTOPIC_SPORTS_GAMBLING_ZH_RE = re.compile(
    r"(?:"
    r"拳击|拳王|拳赛|拳手|综合格斗|自由搏击|惨遭\s*KO|被\s*KO|回合\s*KO|第\d+回合|击倒|梅威瑟|杰克·保罗|重量级拳|金腰带"
    r"|体育赛事|篮球联赛|青年篮球|圣诞大战|季后赛|总决赛|常规赛|锦标赛|世界杯|欧洲杯|欧冠|英超|西甲|意甲|奥运会|奥运短跑|"
    r"网球公开赛|高尔夫公开赛|棒球联赛|橄榄球赛|冰球联赛|NBA\s*球员|NBA\s*球星|76人|湖人队|凯尔特人|勇士队|"
    r"勒布朗·詹姆斯|詹姆斯父子|凯文·杜兰特|杰伦·布朗|体育馆投篮"
    r"|老虎机|博彩|赌博|赌场|押注|下注|赌球|盘口|赔率|赌注|筹码|百家乐|德州扑克|轮盘赌|买球|竞猜输赢|菠菜平台"
    r")"
)

OFFTOPIC_POLITICS_SOCIAL_EN_RE = re.compile(
    r"(?:"
    r"\b(?:white\s+house|pentagon|u\.?s\.?\s+troops|u\.?s\.?\s+military|military\s+(?:base|strike|drill|exercise|action|operation|conflict|tension|force|forces|aid|budget)|"
    r"armed\s+forces|air\s+defense|air\s+force|navy\s+ship|warship|aircraft\s+carrier|missile\s+(?:strike|defense|launch|test)|"
    r"airstrike|drone\s+strike|artillery|troop\s+deployment|nuclear\s+(?:weapon|weapons|deal|program|threat)|"
    r"defense\s+(?:deal|ministry|minister|secretary|department|drill)|security\s+pact|bilateral\s+deal|"
    r"foreign\s+(?:policy|ministry|minister|affairs)|secretary\s+of\s+state|diplomatic|diplomacy|geopolitic\w*|"
    r"congress|congressman|congresswoman|senate|senator|house\s+of\s+representatives|capitol\s+hill|supreme\s+court|"
    r"presidential\s+(?:election|campaign|debate|race)|midterm\s+election|general\s+election|"
    r"democrat(?:s|ic)?\s+party|republican(?:s)?\s+party|gop|political\s+(?:party|crisis|tension|conflict|rally)|"
    r"(?:trump|biden)\s+administration|tariff(?:s)?|trade\s+war|sanction(?:s|ed)?|embargo|"
    r"nato|united\s+nations|security\s+council|ceasefire|peace\s+talks|border\s+wall|immigration\s+policy|deportation|"
    r"federal\s+reserve|inflation\s+rate|governor|prime\s+minister|parliament|legislation|executive\s+order|impeach\w*)\b"
    r"|\b(?:united\s+airlines|american\s+airlines|delta\s+air\s+lines|southwest\s+airlines|"
    r"flight\s+attendant|co-?pilot|cockpit|emergency\s+landing|airline\s+passenger|"
    r"police\s+chase|high-?speed\s+chase|semi-?truck|highway\s+patrol|state\s+trooper|"
    r"little\s+caesars|fast\s+food\s+worker|food\s+prep\s+counter|health\s+inspector|"
    r"florida\s+police|dallas\s+church|single\s+mom|olympic\s+sprinter|200m\s+record|"
    r"avengers:\s*(?:secret\s+wars|doomsday)|russo\s+brothers|spider-?man|macaulay\s+culkin|home\s+alone|"
    r"bing\s+crosby|ultimate\s+christmas|(?:black\s+)?christmas\s+movies?|holiday\s+movies?|"
    r"movies?\s+to\s+watch|tv\s+shows?\s+to\s+watch|gift\s+guide|holiday\s+recipes?)\b"
    r")",
    re.I,
)

OFFTOPIC_POLITICS_SOCIAL_ZH_RE = re.compile(
    r"(?:"
    r"美军|军演|防空演习|防空系统|防空警报|军事打击|军事演习|军事行动|军事冲突|军事协议|军事基地|军事威胁|军事部署|"
    r"武装冲突|武装部队|防务协议|国防部|五角大楼|导弹|空袭|无人机袭击|战舰|航母|核武器|核试验|停火协议|"
    r"白宫|美国国会|参议院|众议院|最高法院|总统大选|中期选举|民主党|共和党|政党|政局|政治危机|"
    r"外交政策|外交部|外交关系|地缘政治|美古关系|中美关系|美俄关系|俄乌|中东局势|关税|贸易战|经济制裁|禁运|"
    r"北约|联合国|移民政策|驱逐出境|美联储|通货膨胀|行政命令|弹劾|首相|议会|州长|时政"
    r"|美联航|达美航空|航班副驾驶|乘务员|驾驶舱|紧急迫降|安全降落|半挂车|追逐战|高速追捕|"
    r"食品准备台|光脚坐|单亲妈妈|佛罗里达州警察|教堂.*礼物|隔着监狱|复仇者联盟|蜘蛛侠|小鬼当家|"
    r"圣诞电影|圣诞片单|节日电影|必看电影|送礼指南|平·克劳斯贝|Bing\s*Crosby"
    r")"
)


def _collect_filter_texts(
    title: str,
    summary: str = "",
    content_blocks: Optional[list[dict]] = None,
    title_en: str = "",
    summary_en: str = "",
    quote_text: str = "",
) -> tuple[str, str]:
    head_text = " ".join(str(x or "") for x in (title, title_en, summary, summary_en, quote_text)).strip()
    body_text = ""
    if content_blocks:
        body_parts: list[str] = []
        total_len = 0
        for b in content_blocks:
            if not isinstance(b, dict) or b.get("type") not in ("text", "heading"):
                continue
            for key in ("content", "content_en"):
                txt = str(b.get(key) or "").strip()
                if txt:
                    body_parts.append(txt)
                    total_len += len(txt)
            if len(body_parts) >= 6 or total_len >= 2500:
                break
        body_text = " ".join(body_parts)[:2500]
    return head_text, body_text


def is_sensitive_event(
    title: str,
    summary: str = "",
    content_blocks: Optional[list[dict]] = None,
    title_en: str = "",
    summary_en: str = "",
    quote_text: str = "",
) -> bool:
    """过滤暴乱、犯罪、暴力、枪支、毒品、性侵、抗议冲突及刑事案件等敏感事件。"""
    head_text, body_text = _collect_filter_texts(
        title, summary, content_blocks, title_en, summary_en, quote_text
    )
    if (
        SENSITIVE_EVENT_EN_RE.search(head_text)
        or SENSITIVE_EVENT_ZH_RE.search(head_text)
        or SENSITIVE_HEAD_ONLY_EN_RE.search(head_text)
    ):
        return True
    if body_text and (SENSITIVE_EVENT_EN_RE.search(body_text) or SENSITIVE_EVENT_ZH_RE.search(body_text)):
        return True
    return False


def is_excluded_content(
    title: str,
    summary: str = "",
    content_blocks: Optional[list[dict]] = None,
    title_en: str = "",
    summary_en: str = "",
    quote_text: str = "",
) -> bool:
    """统一过滤敏感事件、时政/社会/非音乐娱乐新闻及拳击、体育赛事、博彩等非音乐内容。"""
    head_text, body_text = _collect_filter_texts(
        title, summary, content_blocks, title_en, summary_en, quote_text
    )
    if (
        SENSITIVE_EVENT_EN_RE.search(head_text)
        or SENSITIVE_EVENT_ZH_RE.search(head_text)
        or SENSITIVE_HEAD_ONLY_EN_RE.search(head_text)
        or OFFTOPIC_SPORTS_GAMBLING_EN_RE.search(head_text)
        or OFFTOPIC_SPORTS_GAMBLING_ZH_RE.search(head_text)
        or OFFTOPIC_POLITICS_SOCIAL_EN_RE.search(head_text)
        or OFFTOPIC_POLITICS_SOCIAL_ZH_RE.search(head_text)
    ):
        return True
    if body_text and (SENSITIVE_EVENT_EN_RE.search(body_text) or SENSITIVE_EVENT_ZH_RE.search(body_text)):
        return True
    return False


def is_excluded_item(item: dict) -> bool:
    if not isinstance(item, dict):
        return False
    quote_obj = item.get("quote") if isinstance(item.get("quote"), dict) else {}
    return is_excluded_content(
        item.get("title", ""),
        item.get("summary", ""),
        content_blocks=item.get("raw_en_blocks") or item.get("content_blocks"),
        title_en=item.get("title_en", ""),
        summary_en=item.get("summary_en", ""),
        quote_text=str(quote_obj.get("text") or ""),
    )




def parse_iso_timestamp(iso_str: str) -> float:
    if not iso_str:
        return 0.0
    try:
        dt = datetime.fromisoformat(str(iso_str).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        return 0.0


def normalize_datetime_str(raw: str) -> str:
    """将 ISO-8601 / RFC2822 / 常见日期字符串规范化为 UTC ISO-8601；解析失败返回空串。"""
    s = str(raw or "").strip()
    if not s:
        return ""
    now_ts = datetime.now(timezone.utc).timestamp()
    candidates = [s]
    # 兼容 "2026-12-24 12:00:00" 或带毫秒/Z 格式
    if re.match(r"^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2})?$", s):
        candidates.insert(0, s.replace(" ", "T", 1))
    dt = None
    for cand in candidates:
        try:
            dt = datetime.fromisoformat(cand.replace("Z", "+00:00"))
            break
        except Exception:
            pass
    if dt is None:
        try:
            dt = parsedate_to_datetime(s)
        except Exception:
            dt = None
    if dt is None:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    dt_utc = dt.astimezone(timezone.utc)
    if dt_utc.year < 1990 or dt_utc.timestamp() > now_ts + 86400:
        return ""
    return dt_utc.isoformat()


def normalize_time(entry) -> str:
    raw = entry.get("published") or entry.get("updated")
    parsed = normalize_datetime_str(raw)
    if parsed:
        return parsed
    return datetime.now(timezone.utc).isoformat()


def clean_text(text: str, max_len: Optional[int] = None) -> str:
    if not text:
        return ""
    plain = BeautifulSoup(text, "html.parser").get_text(" ", strip=True)
    plain = re.sub(r"\s+", " ", plain).strip()
    if max_len and len(plain) > max_len:
        return plain[:max_len] + "..."
    return plain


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


def is_valid_image_url(url: str, alt: str = "") -> bool:
    if not url or not url.startswith("http"):
        return False
    if JUNK_IMAGE_RE.search(url):
        return False
    if alt and JUNK_IMAGE_ALT_RE.search(alt):
        return False
    return True


def extract_img_src(img_tag, base_url: str) -> str:
    alt = clean_text(img_tag.get("alt", ""))
    if alt and JUNK_IMAGE_ALT_RE.search(alt):
        return ""
    for attr in ("data-src", "data-lazy-src", "data-original", "src"):
        val = (img_tag.get(attr) or "").strip()
        if val and not val.startswith("data:"):
            resolved = resolve_url(val, base_url)
            if is_valid_image_url(resolved, alt=alt):
                return resolved
    srcset = (img_tag.get("srcset") or img_tag.get("data-srcset") or "").strip()
    if srcset:
        parts = [p.strip().split(" ")[0] for p in srcset.split(",") if p.strip()]
        for cand in reversed(parts):
            resolved = resolve_url(cand, base_url)
            if is_valid_image_url(resolved, alt=alt):
                return resolved
    return ""


def extract_image_from_entry(entry, base_url: str = "") -> Optional[str]:
    if entry.get("media_content"):
        for m in entry.media_content:
            url = resolve_url(m.get("url", ""), base_url)
            if is_valid_image_url(url):
                return url
    if entry.get("media_thumbnail"):
        for m in entry.media_thumbnail:
            url = resolve_url(m.get("url", ""), base_url)
            if is_valid_image_url(url):
                return url
    if entry.get("enclosures"):
        for enc in entry.enclosures:
            if enc.get("type", "").startswith("image/") and enc.get("href"):
                url = resolve_url(enc["href"], base_url)
                if is_valid_image_url(url):
                    return url
    html_blob = ""
    if entry.get("content"):
        html_blob = entry.content[0].get("value", "")
    elif entry.get("summary"):
        html_blob = entry.get("summary", "")
    if html_blob:
        soup = BeautifulSoup(html_blob, "html.parser")
        for img in soup.find_all("img"):
            url = extract_img_src(img, base_url)
            if url:
                return url
    return None


def _normalize_rating_value(val: float, scale: float = 10.0) -> Optional[float]:
    if scale <= 0:
        return None
    if scale == 5.0 and 0 <= val <= 5:
        return round(val * 2.0, 1)
    if scale == 10.0 and 0 <= val <= 10:
        return round(val, 1)
    if scale == 100.0 and 0 <= val <= 100:
        return round(val / 10.0, 1)
    return None


def extract_rating_from_text(text: str) -> Optional[float]:
    if not text:
        return None
    m10 = re.search(r"\b([0-9](?:\.\d{1,2})?|10(?:\.0)?)\s*(?:/|out of)\s*10\b", text, re.I)
    if m10:
        return _normalize_rating_value(float(m10.group(1)), 10.0)
    m5 = re.search(r"\b([0-5](?:\.\d)?)\s*(?:/|out of)\s*5(?:\s*stars?)?\b", text, re.I)
    if m5:
        return _normalize_rating_value(float(m5.group(1)), 5.0)
    m_star = re.search(r"(?:rating|score)\s*[:：]\s*([0-9](?:\.\d{1,2})?|10(?:\.0)?)\b", text, re.I)
    if m_star:
        val = float(m_star.group(1))
        if val <= 10:
            return round(val, 1)
    return None


def extract_page_metadata(soup: BeautifulSoup, source_name: str = "") -> dict:
    """从文章 HTML 的 JSON-LD、meta 和乐评评分节点提取评分、流派、发布时间、Best New Music 等元信息。"""
    meta = {
        "rating": None,
        "genres": [],
        "artist": "",
        "is_bnm": False,
        "published_at": "",
    }

    # 1) JSON-LD 结构化数据（Pitchfork / Rolling Stone / HipHopDX / HotNewHipHop 等常见）
    for script in soup.find_all("script", type="application/ld+json"):
        raw = script.string or script.get_text() or ""
        if not raw.strip():
            continue
        try:
            parsed = json.loads(raw)
        except Exception:
            continue
        objs = parsed if isinstance(parsed, list) else [parsed]
        expanded = []
        for obj in objs:
            if isinstance(obj, dict):
                expanded.append(obj)
                if isinstance(obj.get("@graph"), list):
                    expanded.extend(g for g in obj["@graph"] if isinstance(g, dict))
        for obj in expanded:
            if not meta["published_at"]:
                obj_type = obj.get("@type") or ""
                if isinstance(obj_type, list):
                    obj_type = " ".join(str(t) for t in obj_type)
                if "Comment" not in str(obj_type):
                    for dk in ("datePublished", "dateCreated", "uploadDate"):
                        if obj.get(dk):
                            norm = normalize_datetime_str(obj.get(dk))
                            if norm:
                                meta["published_at"] = norm
                                break
            rr = obj.get("reviewRating")
            if isinstance(rr, dict) and rr.get("ratingValue") is not None and meta["rating"] is None:
                try:
                    rv = float(rr["ratingValue"])
                    best = float(rr.get("bestRating", 10))
                    meta["rating"] = _normalize_rating_value(rv, best)
                except Exception:
                    pass
            genre = obj.get("genre") or obj.get("articleSection")
            if isinstance(genre, str):
                meta["genres"].append(genre)
            elif isinstance(genre, list):
                meta["genres"].extend(str(g) for g in genre if g)
            item_rev = obj.get("itemReviewed")
            if isinstance(item_rev, dict) and not meta["artist"]:
                by_artist = item_rev.get("byArtist")
                if isinstance(by_artist, dict) and by_artist.get("name"):
                    meta["artist"] = str(by_artist["name"]).strip()
                elif isinstance(by_artist, list) and by_artist and isinstance(by_artist[0], dict):
                    meta["artist"] = str(by_artist[0].get("name", "")).strip()

    # 1.5) Meta / <time> 发布时间兜底
    if not meta["published_at"]:
        for sel in (
            "meta[property='article:published_time']",
            "meta[name='article:published_time']",
            "meta[property='og:published_time']",
            "meta[name='pubdate']",
            "meta[name='publish-date']",
            "meta[itemprop='datePublished']",
        ):
            el = soup.select_one(sel)
            if el and el.get("content"):
                norm = normalize_datetime_str(el.get("content"))
                if norm:
                    meta["published_at"] = norm
                    break
    if not meta["published_at"]:
        for sel in (
            "time.client-timestamp",
            "article time[datetime]",
            "main time[datetime]",
            "time[itemprop='datePublished']",
            "time[datetime]",
            "time[data-date]",
        ):
            el = soup.select_one(sel)
            if el:
                raw_dt = el.get("datetime") or el.get("data-date") or ""
                norm = normalize_datetime_str(raw_dt)
                if norm:
                    meta["published_at"] = norm
                    break

    # 2) Pitchfork DOM 评分节点兜底
    if meta["rating"] is None and source_name == "Pitchfork":
        for sel in (
            "[class*='ScoreCircle'] p",
            "[class*='ScoreCircle']",
            "[class*='Rating-']",
            "[data-testid='ScoreCircle']",
        ):
            el = soup.select_one(sel)
            if el:
                txt = el.get_text(" ", strip=True)
                m = re.match(r"^([0-9](?:\.\d)?|10(?:\.0)?)$", txt)
                if m:
                    meta["rating"] = round(float(m.group(1)), 1)
                    break

    # 3) 页面流派标签与 Best New Music 检测
    page_text_head = clean_text(soup.get_text(" ", strip=True))[:1200]
    if source_name == "Pitchfork":
        if re.search(r"\bBest New (?:Music|Album|Reissue)\b", page_text_head, re.I):
            meta["is_bnm"] = True
        for el in soup.select("[class*='Genre'] a, [class*='InfoSlice'] a, meta[name='parsely-tags'], meta[name='keywords']"):
            val = el.get("content") if el.name == "meta" else el.get_text(" ", strip=True)
            if val:
                meta["genres"].extend(v.strip() for v in str(val).split(",") if v.strip())

    return meta


def is_hiphop_related(
    title: str,
    summary: str = "",
    tags_text: str = "",
    genres: Optional[list[str]] = None,
    blocks: Optional[list[dict]] = None,
) -> bool:
    """判断来自综合音乐媒体的内容是否与说唱 / Hip-Hop / R&B 强相关。"""
    genre_blob = " ".join(genres or [])
    if re.search(r"\b(rap|hip[- ]?hop|trap|drill|grime|r&b|rnb)\b", f"{tags_text} {genre_blob}", re.I):
        return True
    head_text = f"{title} {summary}"
    if HIPHOP_KEYWORDS_RE.search(head_text):
        return True
    # 检查正文前 3 段，要求命中至少 2 次说唱关键词以防偶然提及
    if blocks:
        body_sample = " ".join(
            b.get("content", "")
            for b in blocks[:5]
            if b.get("type") in ("text", "heading")
        )
        matches = HIPHOP_KEYWORDS_RE.findall(body_sample)
        if len(set(m.lower() for m in matches)) >= 2:
            return True
    return False


def infer_tags(
    title: str,
    summary: str = "",
    category: str = "news",
    rating: Optional[float] = None,
    is_bnm: bool = False,
    genres: Optional[list[str]] = None,
) -> list[str]:
    blob = f"{title} {summary} {' '.join(genres or [])}"
    tags: list[str] = []

    if is_bnm or (rating is not None and rating >= 8.2):
        tags.append("高分推荐")
    if re.search(r"\bmixtape\b", blob, re.I):
        tags.append("Mixtape")
    elif re.search(r"\bep\b", blob, re.I):
        tags.append("EP")
    elif re.search(r"\balbum\b", blob, re.I):
        tags.append("Album")
    elif re.search(r"\b(single|new song|drops new track|music video)\b", blob, re.I):
        tags.append("Single")

    if re.search(r"\b(roundup|best albums|best songs|list)\b", blob, re.I):
        tags.append("盘点")
    if re.search(r"\b(tour|festival|concert|halftime|performance|live)\b", blob, re.I):
        tags.append("现场")
    if re.search(r"\b(beef|diss|feud|lawsuit|arrest|court)\b", blob, re.I):
        tags.append("热点")
    if re.search(r"\b(interview|cover story|talks|opens up|podcast)\b", blob, re.I):
        tags.append("专访")
    if re.search(r"\b(underground|abstract|drumless|boom[- ]?bap|griselda|backwoodz)\b", blob, re.I):
        tags.append("Underground")
    if re.search(r"\b(r&b|rnb|neo[- ]?soul)\b", blob, re.I):
        tags.append("R&B")
    if re.search(r"\b(reissue|anniversary|classic|retrospective)\b", blob, re.I):
        tags.append("经典回顾")

    if not tags:
        tags.append("乐评" if category == "review" else "资讯")

    # 去重并最多保留 3 个
    deduped = []
    for t in tags:
        if t not in deduped:
            deduped.append(t)
    return deduped[:3]


def infer_artist_from_title(title: str) -> str:
    m = re.search(r"\bby\s+([A-Za-z0-9$&\s'.-]+?)(?:\s*[\(|—–:]|$)", title)
    if m:
        return m.group(1).strip()
    if " - " in title:
        left = title.split(" - ", 1)[0].strip()
        if 1 < len(left) <= 45:
            return left
    return ""


SOURCE_BODY_SELECTORS = {
    "AllHipHop": [".entry-content", ".post-content", "[itemprop='articleBody']"],
    "XXL Mag": [".pod-content", ".article-body", ".article-content", ".entry-content", "[itemprop='articleBody']"],
    "Rolling Stone": [".pmc-paywall", ".a-content", "[itemprop='articleBody']", ".article-content"],
    "HipHopDX": [".entry-content", ".article-content", ".article-body", ".post-content", "[itemprop='articleBody']"],
    "RapReviews": ["[itemprop='reviewBody']", ".entry-content", ".cb-entry-content", ".post-content"],
    "UndergroundHipHopBlog": [".entry-content", ".td-post-content", ".post-content", "[itemprop='articleBody']"],
}

SPECIFIC_BODY_SELECTORS = [
    "[itemprop='articleBody']",
    ".pmc-paywall",
    ".a-content",
    ".pod-content",
    ".article-body",
    ".article-content",
    ".post-content",
    ".entry-content",
    ".c-entry-content",
    ".story-body",
    ".body__inner-container",
]

BASE_JUNK_SELECTORS = (
    "script, style, noscript, nav, footer, aside, form, iframe, svg, "
    "#comments, #respond, .comments, .comments-area, .comment-list, .comment-respond, "
    ".entry-comments, .reader-interactions, .after-entry, .entry-footer, "
    ".ad, .ads, .advertisement, .related, .related-posts, .related-content, "
    ".newsletter, .share, .social, .pmc-adm, .c-related-links, "
    ".twitter-tweet, .instagram-media, .wp-block-embed, .wp-block-gallery, "
    "[class*='branded-app' i], [class*='logo-wrap' i], "
    "[class*='comment' i], [id*='comment' i], [class*='respond' i], [id*='respond' i], "
    "[class*='Recirc'], [class*='recirc'], [class*='Newsletter'], "
    "[class*='Related'], [class*='related'], [class*='Trending'], [class*='trending'], "
    "[class*='MoreFrom'], [class*='more-from'], [class*='Recommended'], [class*='recommended'], "
    "[class*='Popular'], [class*='popular'], [class*='Outbrain'], [class*='outbrain'], "
    "[class*='Taboola'], [class*='taboola'], [class*='Paywall'], "
    "[class*='byline'], [class*='Byline'], [class*='author-bio'], [class*='AuthorBio'], "
    "[data-testid*='Related'], [data-testid*='Newsletter']"
)

SOURCE_EXTRA_JUNK_SELECTORS = {
    "AllHipHop": (
        "header, .entry-header, .post-header, .article-header, .entry-meta, .post-meta, "
        ".entry-excerpt, .post-excerpt, .subheadline, .standfirst, "
        "[class*='interaction' i], [class*='reply' i], [class*='after-entry' i]"
    ),
    "XXL Mag": (
        ".gallery, .branded-app-shortcode-inarticle, [class*='branded-app' i], "
        "[class*='logo-wrap' i], [class*='app-promo' i], "
        "[class*='gallery' i], [class*='video' i], [class*='embed' i], "
        "[class*='external' i], [class*='listicle' i], [class*='promo' i], [class*='card' i]"
    ),
    "Rolling Stone": (
        "[class*='editor' i], [class*='card' i], [class*='story-list' i], "
        "[class*='article-grid__related' i], .pmc-fallback-related, .lrv-a-unstyle-list"
    ),
    "HipHopDX": (
        "[class*='embed' i], [class*='video' i], [class*='gallery' i], "
        "[class*='promo' i], [class*='more-news' i], [class*='read-more' i], [class*='card' i]"
    ),
}

# AllHipHop 正文顶部固定出现的“作者 • 发布时间”署名行（其上方为与摘要重复的副标题导语）
ALLHIPHOP_BYLINE_RE = re.compile(
    r"^.{2,50}\s*[•·]\s*(?:"
    r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},\s+\d{4}"
    r"|\d{4}年\d{1,2}月\d{1,2}日"
    r")",
    re.I,
)


def _select_article_container(soup: BeautifulSoup, source_name: str = ""):
    """优先命中精确的正文容器，避免退化为包含评论区与延展阅读的 <main>/<article>。"""
    ordered: list[str] = []
    for sel in SOURCE_BODY_SELECTORS.get(source_name, []) + SPECIFIC_BODY_SELECTORS:
        if sel not in ordered:
            ordered.append(sel)

    for sel in ordered:
        cand = soup.select_one(sel)
        if cand is None:
            continue
        p_texts = [clean_text(p.get_text(" ", strip=True)) for p in cand.find_all("p")]
        long_ps = [t for t in p_texts if len(t) >= 30]
        if len(long_ps) >= 2 or (len(long_ps) >= 1 and sum(len(t) for t in long_ps) >= 120):
            return cand

    for fallback_sel in ("article", "main"):
        cand = soup.select_one(fallback_sel)
        if cand is not None:
            return cand
    return None


def _is_link_only_node(node, text: str) -> bool:
    """判断标题或列表项是否本质上是一个指向其它文章/外链的纯链接卡片。"""
    links = node.find_all("a", href=True)
    if not links:
        return False
    link_len = sum(len(clean_text(a.get_text(" ", strip=True))) for a in links)
    return bool(text) and (link_len / max(len(text), 1)) >= 0.8


def _is_likely_byline_heading(text: str) -> bool:
    """识别 Rolling Stone 等媒体正文顶部被抓进来的纯作者署名标题（如 Charisma Madarang）。"""
    if re.search(r"[.!?:;，。！？：；“”\"'()0-9]", text):
        return False
    words = text.split()
    return 2 <= len(words) <= 3 and all(w[0].isupper() for w in words if w)


def clean_article_blocks(blocks: list[dict], source_name: str = "") -> list[dict]:
    """对已提取的图文块做二次净化：移除评论/互动、外链及其上方标题、延展阅读集群与尾随悬空标题。"""
    if not blocks:
        return blocks

    is_xxl = source_name == "XXL Mag"
    is_rs = source_name == "Rolling Stone"
    is_dx = source_name == "HipHopDX"
    is_ahh = source_name == "AllHipHop"

    # 0) AllHipHop：去掉正文顶部与导读重复的副标题导语 + “作者 • 发布时间”署名行
    if is_ahh:
        byline_idx = -1
        for i, b in enumerate(blocks[:4]):
            if not isinstance(b, dict) or b.get("type") not in ("text", "heading"):
                continue
            probe_en = (b.get("content_en") or "").strip()
            probe_zh = (b.get("content") or "").strip()
            if ALLHIPHOP_BYLINE_RE.match(probe_en) or ALLHIPHOP_BYLINE_RE.match(probe_zh):
                byline_idx = i
                break
        if byline_idx != -1:
            blocks = blocks[byline_idx + 1 :]

    cleaned: list[dict] = []
    for idx, b in enumerate(blocks):
        if not isinstance(b, dict):
            continue
        btype = b.get("type")
        if btype == "image":
            if is_valid_image_url(str(b.get("url") or ""), alt=str(b.get("alt") or "")):
                cleaned.append(b)
            continue
        if btype == "music_embed":
            if b.get("platform") in ("netease", "spotify") and b.get("id") and b.get("url"):
                cleaned.append(b)
            continue

        raw_en = (b.get("content_en") or "").strip()
        raw_cur = (b.get("content") or "").strip()
        probe = raw_en or raw_cur
        if not probe:
            continue

        # 1) 硬截断边界：读者互动 / 评论区 / 底部延展阅读开始处
        if (
            STOP_SECTION_RE.search(probe)
            or re.match(r"^(?:读者互动|发表回复|发表评论(?:\s*取消回复)?|延展阅读|延伸阅读)\s*[:：]?$", raw_cur)
        ):
            break

        # 2) 纯外部 URL 段落（YouTube / Instagram / X 链接等），同时移除紧邻其上方的外链引导标题
        if BARE_URL_RE.match(probe) or BARE_URL_RE.match(raw_cur):
            if (is_xxl or is_dx or is_ahh) and cleaned and cleaned[-1].get("type") == "heading":
                cleaned.pop()
            continue

        # 3) 通用垃圾文案（含 Rolling Stone 正文中间插入的“编辑精选”等）
        if JUNK_TEXT_RE.search(probe) or re.match(r"^(?:编辑精选|编辑推荐|热门文章|热门故事)\s*[:：]?$", raw_cur):
            continue

        # 4) XXL Mag & HipHopDX：过滤外链媒体/图集标题及 “Check out ... below.” 引导句
        if is_xxl or is_dx:
            if btype == "heading" and EXTERNAL_MEDIA_HEADING_RE.search(probe):
                continue
            if btype == "text" and EMBED_LEADIN_RE.search(probe):
                continue
            if is_dx and re.search(r"\bReply\s*$", probe):
                continue

        # 5) Rolling Stone：过滤顶部作者署名标题与插播的 Editor's picks
        if is_rs and btype == "heading":
            if len(cleaned) <= 1 and _is_likely_byline_heading(probe):
                continue
            if re.match(r"^editor['’]?s\s+picks?$", probe, re.I):
                continue

        cleaned.append(b)

    # 6) Rolling Stone：清除插在正文中间或末尾的连续 3+ 条纯标题推荐位（如 Trending Stories / Editor's picks）
    if is_rs and cleaned:
        filtered_rs: list[dict] = []
        i = 0
        n = len(cleaned)
        while i < n:
            if cleaned[i].get("type") == "heading":
                j = i
                heading_count = 0
                while j < n and cleaned[j].get("type") in ("heading", "image"):
                    if cleaned[j].get("type") == "heading":
                        heading_count += 1
                    j += 1
                if heading_count >= 3:
                    i = j
                    continue
            filtered_rs.append(cleaned[i])
            i += 1
        cleaned = filtered_rs

    # 7) 清除末尾悬空的无正文标题（如外链嵌入或延伸阅读模块上方的孤立标题）
    while cleaned and cleaned[-1].get("type") == "heading":
        if is_dx and "—" in (cleaned[-1].get("content_en") or cleaned[-1].get("content") or ""):
            break
        cleaned.pop()

    return cleaned


def fetch_article_blocks(
    client: httpx.Client,
    url: str,
    fallback_text: str = "",
    source_name: str = "",
) -> tuple[list[dict], Optional[str], dict]:
    blocks: list[dict] = []
    og_image: Optional[str] = None
    page_meta = {"rating": None, "genres": [], "artist": "", "is_bnm": False}

    try:
        resp = client.get(url, timeout=15.0, follow_redirects=True)
        if resp.status_code == 200:
            soup = BeautifulSoup(resp.text, "html.parser")
            page_meta = extract_page_metadata(soup, source_name=source_name)

            meta_og = (
                soup.find("meta", property="og:image")
                or soup.find("meta", attrs={"name": "og:image"})
                or soup.find("meta", attrs={"name": "twitter:image"})
            )
            if meta_og:
                cand = resolve_url(str(meta_og.get("content", "")), url)
                if is_valid_image_url(cand):
                    og_image = re.sub(
                        r"^(https?://(?:www\.)?hotnewhiphop\.com)/i/v1/\d+x\d+-[^/]+/",
                        r"\1/imgprst/2292x1200-fit-81-auto/",
                        cand,
                        flags=re.I,
                    )

            container = _select_article_container(soup, source_name=source_name)

            if container:
                extract_music_embeds = source_name in (
                    "RapReviews",
                    "UndergroundHipHopBlog",
                    "Shatter The Standards",
                    "Pitchfork",
                    "Rolling Stone",
                )
                default_embed_artist = (page_meta.get("artist") or "").strip()
                if not default_embed_artist:
                    h1 = soup.find("h1")
                    h1_txt = clean_text(h1.get_text(" ", strip=True)) if h1 else ""
                    if "::" in h1_txt:
                        default_embed_artist = h1_txt.split("::", 1)[0].strip()
                    else:
                        default_embed_artist = infer_artist_from_title(h1_txt)

                if extract_music_embeds:
                    for iframe in list(container.find_all("iframe")):
                        isrc = str(iframe.get("src") or iframe.get("data-src") or "").strip()
                        if not re.search(r"(?:youtube\.com/embed/|youtu\.be/|open\.spotify\.com/embed/|bandcamp\.com/EmbeddedPlayer)", isrc, re.I):
                            continue
                        ititle = clean_text(str(iframe.get("title") or ""))
                        placeholder = soup.new_tag("div")
                        placeholder["data-music-embed-src"] = isrc
                        placeholder["data-music-embed-title"] = ititle
                        embed_fig = iframe.find_parent(
                            lambda t: t.name == "figure" and "wp-block-embed" in (t.get("class") or [])
                        )
                        if embed_fig is not None:
                            embed_fig.replace_with(placeholder)
                        else:
                            iframe.replace_with(placeholder)

                junk_selector = BASE_JUNK_SELECTORS
                extra_sel = SOURCE_EXTRA_JUNK_SELECTORS.get(source_name)
                if extra_sel:
                    junk_selector = f"{junk_selector}, {extra_sel}"

                for junk in container.select(junk_selector):
                    junk.decompose()

                seen_imgs = set()
                seen_texts = set()
                seen_embeds = set()
                embed_count = 0
                skip_link_headings = source_name in ("XXL Mag", "Rolling Stone", "HipHopDX", "AllHipHop")

                for node in container.find_all(["p", "h2", "h3", "figure", "img", "blockquote", "li", "div"]):
                    if node.name == "div":
                        embed_src = str(node.get("data-music-embed-src") or "").strip()
                        if not embed_src or embed_count >= 5:
                            continue
                        embed_title = str(node.get("data-music-embed-title") or "").strip()
                        card = find_embedded_music_card(
                            client,
                            raw_title=embed_title,
                            default_artist=default_embed_artist,
                            embed_src=embed_src,
                        )
                        if card:
                            ekey = (card["platform"], card["kind"], card["id"])
                            if ekey not in seen_embeds:
                                seen_embeds.add(ekey)
                                blocks.append(card)
                                embed_count += 1
                        continue
                    if node.name == "img":
                        if node.find_parent("figure"):
                            continue
                        src = extract_img_src(node, url)
                        if src and src not in seen_imgs:
                            seen_imgs.add(src)
                            blocks.append({"type": "image", "url": src, "alt": clean_text(node.get("alt", ""))})
                    elif node.name == "figure":
                        img = node.find("img")
                        if not img:
                            continue
                        src = extract_img_src(img, url)
                        caption = clean_text(
                            node.find("figcaption").get_text(" ", strip=True) if node.find("figcaption") else ""
                        )
                        if src and src not in seen_imgs and is_valid_image_url(src, alt=caption):
                            seen_imgs.add(src)
                            blocks.append({"type": "image", "url": src, "alt": caption})
                    else:
                        text = clean_text(node.get_text(" ", strip=True))
                        if not text:
                            continue
                        if STOP_SECTION_RE.search(text):
                            break
                        if BARE_URL_RE.match(text):
                            if source_name in ("XXL Mag", "HipHopDX", "AllHipHop") and blocks and blocks[-1].get("type") == "heading":
                                blocks.pop()
                            continue
                        if skip_link_headings and node.name in ("h2", "h3", "li") and _is_link_only_node(node, text):
                            continue
                        min_len = 8 if node.name in ("h2", "h3", "blockquote") else 18
                        if len(text) < min_len or text in seen_texts:
                            continue
                        if JUNK_TEXT_RE.search(text):
                            continue
                        seen_texts.add(text)
                        blocks.append({
                            "type": "heading" if node.name in ("h2", "h3") else "text",
                            "content": text,
                        })
                        if len(blocks) >= 55:
                            break
    except Exception as e:
        print(f"  [WARN] article fetch failed ({url}): {e}")

    blocks = clean_article_blocks(blocks, source_name=source_name)

    if not any(b.get("type") in ("text", "heading") for b in blocks) and fallback_text:
        for para in re.split(r"(?<=[.!?])\s+|\n+", clean_text(fallback_text)):
            para = para.strip()
            if len(para) >= 14 and not JUNK_TEXT_RE.search(para) and not BARE_URL_RE.match(para):
                blocks.append({"type": "text", "content": para})

    return blocks, og_image, page_meta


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
        hiphop_only = feed_cfg.get("hiphop_only", False)
        print(f"Fetching [{category}] {source_name} -> {feed_url}")
        try:
            resp = client.get(feed_url, timeout=12.0, follow_redirects=True)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.text)
        except Exception as e:
            print(f"  [SKIP] {source_name} failed: {e}")
            continue

        count = 0
        skipped_non_hiphop = 0
        skipped_sensitive = 0
        # 对非垂直媒体多扫描几条 RSS，确保过滤后依然有足够说唱条目
        scan_limit = limit_per_source * 4 if (not hiphop_only or category == "news") else limit_per_source * 2

        for entry in parsed.entries[:scan_limit]:
            if count >= limit_per_source:
                break
            title = clean_text(entry.get("title") or "")
            link = (entry.get("link") or "").strip()
            if not title or not link:
                continue

            tags_text = " ".join(t.get("term", "") for t in entry.get("tags", []))
            if source_name == "Shatter The Standards":
                t_low = f"{tags_text} {title}".lower()
                if not any(k in t_low for k in ("review", "album", "mixtape", "roundup", "ep")):
                    continue

            summary = clean_text(entry.get("summary") or entry.get("description") or "", max_len=240)
            if category == "news" and is_excluded_content(title, summary):
                skipped_sensitive += 1
                continue
            # 先基于标题/摘要/RSS tags 快速过滤明显的非说唱条目，减少不必要的全文抓取请求
            if not hiphop_only and category == "news":
                if not is_hiphop_related(title, summary, tags_text):
                    skipped_non_hiphop += 1
                    continue

            image_url = extract_image_from_entry(entry, base_url=link)
            raw_body = (
                (entry.get("content")[0].get("value") if entry.get("content") else "")
                or entry.get("summary")
                or entry.get("description")
                or ""
            )
            content_blocks, og_img, page_meta = fetch_article_blocks(
                client, link, fallback_text=raw_body, source_name=source_name
            )
            if not image_url and og_img:
                image_url = og_img

            if category == "news" and is_excluded_content(title, summary, content_blocks=content_blocks):
                skipped_sensitive += 1
                continue

            if not hiphop_only:
                if not is_hiphop_related(
                    title,
                    summary,
                    tags_text,
                    genres=page_meta.get("genres"),
                    blocks=content_blocks,
                ):
                    skipped_non_hiphop += 1
                    continue

            rating = None
            if category == "review":
                rating = page_meta.get("rating")
                if rating is None:
                    rating = extract_rating_from_text(f"{title} {summary}")
                if rating is None and content_blocks:
                    body_join = " ".join(
                        b.get("content", "") for b in content_blocks if b.get("type") in ("text", "heading")
                    )
                    rating = extract_rating_from_text(body_join)

            artist = page_meta.get("artist") or infer_artist_from_title(title)
            tags = infer_tags(
                title=title,
                summary=summary,
                category=category,
                rating=rating,
                is_bnm=page_meta.get("is_bnm", False),
                genres=page_meta.get("genres"),
            )

            item = {
                "id": entry.get("id") or link,
                "title": title,
                "url": link,
                "source": source_name,
                "published_at": normalize_time(entry),
                "summary": summary,
                "image": image_url,
                "content_blocks": content_blocks,
                "category": category,
                "tags": tags,
            }
            if artist:
                item["artist"] = artist
            if category == "review":
                item["rating"] = rating
            results.append(item)
            count += 1
        print(
            f"  [OK] {source_name}: {count} items (filtered non-hiphop: {skipped_non_hiphop}, excluded: {skipped_sensitive})"
        )
    return results


def _fetch_sitemap_news_source(
    client: httpx.Client,
    name: str,
    sitemap_url: str,
    limit_per_source: int = 8,
) -> list[dict]:
    """解析文章 Sitemap XML（如 REVOLT AEM 站点），抓取最新新闻正文与高清封面。"""
    print(f"Fetching [news-sitemap] {name} -> {sitemap_url}")
    try:
        resp = client.get(sitemap_url, timeout=14.0, follow_redirects=True)
        resp.raise_for_status()
        xml_text = resp.text
    except Exception as e:
        print(f"  [SKIP] {name} sitemap failed: {e}")
        return []

    url_blocks = re.findall(r"<url>(.*?)</url>", xml_text, flags=re.S | re.I)
    candidates: list[tuple[str, str]] = []
    for blk in url_blocks:
        m_loc = re.search(r"<loc>\s*([^<\s]+)\s*</loc>", blk, flags=re.I)
        if not m_loc:
            continue
        loc = m_loc.group(1).strip()
        if not loc.startswith("http"):
            continue
        if re.search(r"/(tag|category|author|login|about|contact|privacy|terms|search|video|ally-all-access)(/|$)", loc, re.I):
            continue
        m_mod = re.search(r"<lastmod>\s*([^<\s]+)\s*</lastmod>", blk, flags=re.I)
        lastmod = m_mod.group(1).strip() if m_mod else ""
        candidates.append((loc, lastmod))

    # 按 lastmod 倒序，取最新条目
    candidates.sort(key=lambda x: x[1], reverse=True)

    results: list[dict] = []
    seen_links: set[str] = set()
    skipped_sensitive = 0
    for href, lastmod in candidates[: limit_per_source * 3]:
        if len(results) >= limit_per_source:
            break
        if href in seen_links:
            continue
        try:
            art_resp = client.get(href, timeout=12.0, follow_redirects=True)
            if art_resp.status_code != 200 or not art_resp.text:
                continue
            art_soup = BeautifulSoup(art_resp.text, "html.parser")
            title = ""
            og_t = art_soup.find("meta", attrs={"property": "og:title"})
            if og_t and og_t.get("content"):
                title = clean_text(og_t["content"], max_len=140)
            if not title:
                h1 = art_soup.find("h1")
                if h1:
                    title = clean_text(h1.get_text(" ", strip=True), max_len=140)
            title = re.sub(r"\s*\|\s*REVOLT\s*$", "", title, flags=re.I).strip()
            if not title or len(title) < 12:
                continue
            if is_excluded_content(title):
                skipped_sensitive += 1
                continue

            content_blocks, og_img, page_meta = fetch_article_blocks(
                client, href, fallback_text=title, source_name=name
            )
            img_url = og_img
            if img_url and "default-meta-image" in img_url.lower():
                img_url = None

            summary = ""
            for b in content_blocks:
                if b.get("type") == "text":
                    summary = clean_text(b.get("content", ""), max_len=200)
                    break
            if not summary:
                og_d = art_soup.find("meta", attrs={"property": "og:description"}) or art_soup.find("meta", attrs={"name": "description"})
                if og_d and og_d.get("content"):
                    summary = clean_text(og_d["content"], max_len=200)

            if is_excluded_content(title, summary, content_blocks=content_blocks):
                skipped_sensitive += 1
                continue

            pub_iso = datetime.now(timezone.utc).isoformat()
            raw_pub = lastmod or ""
            if raw_pub:
                try:
                    dt = datetime.fromisoformat(raw_pub.replace("Z", "+00:00"))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    pub_iso = dt.astimezone(timezone.utc).isoformat()
                except Exception:
                    pass

            seen_links.add(href)
            tags = infer_tags(title=title, summary=summary, category="news", genres=page_meta.get("genres"))
            results.append({
                "id": href,
                "title": title,
                "url": href,
                "source": name,
                "published_at": pub_iso,
                "summary": summary,
                "image": img_url,
                "content_blocks": content_blocks,
                "category": "news",
                "tags": tags,
            })
        except Exception:
            continue

    print(f"  [OK] {name}: {len(results)} items (filtered excluded: {skipped_sensitive})")
    return results


def fetch_html_news(
    client: httpx.Client,
    sources: list[dict],
    limit_per_source: int = 8,
    existing_sources: Optional[set[str]] = None,
) -> list[dict]:
    results = []
    existing_sources = existing_sources or set()
    for src in sources:
        name = src["name"]
        if name in existing_sources:
            continue
        sitemap_url = (src.get("sitemap_url") or "").strip()
        if sitemap_url:
            results.extend(_fetch_sitemap_news_source(client, name, sitemap_url, limit_per_source=limit_per_source))
            continue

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
        skipped_sensitive = 0
        anchors = list(
            soup.select("article a[href], h2 a[href], h3 a[href], [class*='card'] a[href], [class*='post'] a[href]")
        )
        # 兼容 HotNewHipHop 等 Astro/Next 站点：按数字 slug 补充候选链接
        if "hotnewhiphop.com" in url.lower():
            for a in soup.find_all("a", href=True):
                if re.search(r"/\d{5,}-[a-z0-9-]+", a.get("href") or "", re.I):
                    anchors.append(a)

        for a in anchors:
            if count >= limit_per_source:
                break
            title = clean_text(a.get_text(" ", strip=True), max_len=140)
            href = resolve_url(a.get("href") or "", url)
            if not title or len(title) < 14 or not href or href in seen_links:
                continue
            if re.search(r"/(tag|category|author|login|about|contact|privacy|terms|search|video|articles)(/|$)", href, re.I):
                continue
            if is_excluded_content(title):
                skipped_sensitive += 1
                continue

            container = a.find_parent(["article", "div", "li"])
            img_url = None
            if container:
                img = container.find("img")
                if img:
                    cand = extract_img_src(img, url)
                    if cand:
                        img_url = cand

            content_blocks, og_img, page_meta = fetch_article_blocks(
                client, href, fallback_text=title, source_name=name
            )
            # 优先使用文章详情页的高清 og:image，避免列表页小缩略图（如 HotNewHipHop 228x152）模糊
            if og_img:
                img_url = og_img
            if img_url:
                img_url = re.sub(
                    r"^(https?://(?:www\.)?hotnewhiphop\.com)/i/v1/\d+x\d+-[^/]+/",
                    r"\1/imgprst/2292x1200-fit-81-auto/",
                    img_url,
                    flags=re.I,
                )
            for b in content_blocks:
                if b.get("type") == "image" and b.get("url"):
                    b["url"] = re.sub(
                        r"^(https?://(?:www\.)?hotnewhiphop\.com)/i/v1/\d+x\d+-[^/]+/",
                        r"\1/imgprst/2292x1200-fit-81-auto/",
                        b["url"],
                        flags=re.I,
                    )

            summary = ""
            for b in content_blocks:
                if b.get("type") == "text":
                    summary = clean_text(b.get("content", ""), max_len=200)
                    break

            if is_excluded_content(title, summary, content_blocks=content_blocks):
                skipped_sensitive += 1
                continue

            seen_links.add(href)
            tags = infer_tags(title=title, summary=summary, category="news", genres=page_meta.get("genres"))
            real_pub = page_meta.get("published_at") or ""
            results.append({
                "id": href,
                "title": title,
                "url": href,
                "source": name,
                "published_at": real_pub or datetime.now(timezone.utc).isoformat(),
                "_published_at_is_fallback": not bool(real_pub),
                "summary": summary,
                "image": img_url,
                "content_blocks": content_blocks,
                "category": "news",
                "tags": tags,
            })
            count += 1
        print(f"  [OK] {name}: {count} items (filtered excluded: {skipped_sensitive})")
    return results


def is_x_item(item: dict) -> bool:
    if not isinstance(item, dict):
        return False
    if item.get("source_type") == "x" or item.get("category") == "flash":
        return True
    src = str(item.get("source") or "").strip()
    url = str(item.get("url") or "").strip()
    tags = item.get("tags") or []
    return (
        src.startswith("@")
        or bool(re.match(r"^https?://(?:www\.)?(?:x|twitter)\.com/", url, re.I))
        or "X快讯" in tags
    )


def merge_with_existing(
    out_path: Path,
    fresh_items: list[dict],
    max_items: int = MAX_SAVED_ITEMS,
    keep_x_only: bool = False,
    exclude_x: bool = False,
    legacy_fallback_path: Optional[Path] = None,
) -> list[dict]:
    """将新抓条目与历史 JSON 按 URL 去重合并，防止个别抓取源临时故障导致页面清空。"""
    existing: list[dict] = []
    if out_path.exists():
        try:
            loaded = json.loads(out_path.read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                existing = loaded
        except Exception:
            existing = []
    elif legacy_fallback_path and legacy_fallback_path.exists() and keep_x_only:
        try:
            loaded = json.loads(legacy_fallback_path.read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                existing = [it for it in loaded if is_x_item(it)]
        except Exception:
            existing = []

    apply_content_filter = exclude_x or keep_x_only
    merged_by_url: dict[str, dict] = {}
    purged_excluded = 0
    for item in existing:
        if not item.get("url"):
            continue
        if keep_x_only and not is_x_item(item):
            continue
        if exclude_x and is_x_item(item):
            continue
        if apply_content_filter and is_excluded_item(item):
            purged_excluded += 1
            continue
        merged_by_url[item["url"]] = item
    for item in fresh_items:
        if not item.get("url"):
            continue
        if keep_x_only:
            item["category"] = "flash"
            item["source_type"] = "x"
        elif exclude_x and is_x_item(item):
            continue
        if apply_content_filter and is_excluded_item(item):
            purged_excluded += 1
            continue
        is_fallback_ts = bool(item.pop("_published_at_is_fallback", False))
        prev = merged_by_url.get(item["url"])
        if prev and is_fallback_ts and prev.get("published_at"):
            item["published_at"] = prev["published_at"]
        merged_by_url[item["url"]] = item

    if purged_excluded:
        print(f"  [Filter] 已从 {out_path.name} 剔除 {purged_excluded} 条敏感/拳击/体育/博彩条目")

    unique_items = list(merged_by_url.values())
    for item in unique_items:
        item.pop("_published_at_is_fallback", None)
        if isinstance(item.get("content_blocks"), list):
            item["content_blocks"] = clean_article_blocks(
                item["content_blocks"], source_name=item.get("source", "")
            )
    unique_items.sort(key=lambda x: parse_iso_timestamp(x.get("published_at", "")), reverse=True)
    return unique_items[:max_items]


_DEDUPE_STOPWORDS = frozenset({
    "the", "a", "an", "to", "of", "in", "on", "for", "with", "and", "or", "is", "are", "was", "were",
    "has", "have", "had", "his", "her", "its", "their", "our", "your", "my", "after", "from", "over",
    "about", "into", "since", "this", "that", "these", "those", "just", "all", "by", "at", "as", "be",
    "been", "being", "will", "would", "can", "could", "out", "up", "off", "more", "than", "not", "no",
    "who", "what", "when", "where", "why", "how", "says", "said", "gets", "got", "new", "first", "one",
    "two", "day", "hours", "years", "ago", "today", "now", "via", "exclusive", "official", "report",
    "reports", "video", "watch", "listen", "check", "drop", "drops", "dropped", "release", "releases",
    "released", "shares", "shared", "reveals", "revealed", "announces", "announced", "s", "t", "it",
})


def _story_tokens(item: dict) -> set[str]:
    raw = str(item.get("title_en") or item.get("title") or "").lower()
    raw = re.sub(r"['’`]", "", raw)
    raw = re.sub(r"\bgirl\s+junk\b", "girljunk", raw)
    raw = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", raw)
    return {t for t in raw.split() if len(t) >= 2 and t not in _DEDUPE_STOPWORDS}


def _story_quality_score(item: dict) -> tuple[int, int, int, float]:
    has_img = 1 if item.get("image") else 0
    blocks = len(item.get("content_blocks") or [])
    summary_len = len(str(item.get("summary") or ""))
    try:
        ts = parse_iso_dt(item.get("published_at")).timestamp()
    except Exception:
        ts = 0.0
    return (has_img, min(blocks, 10), min(summary_len, 400), ts)


def dedupe_near_duplicate_stories(items: list[dict], window_hours: int = 72) -> list[dict]:
    """Deduplicate near-identical stories/tweets within window_hours, keeping the richest version."""
    kept: list[tuple[dict, set[str], float]] = []
    window_sec = window_hours * 3600

    for item in items:
        toks = _story_tokens(item)
        if len(toks) < 3:
            kept.append((item, toks, 0.0))
            continue
        try:
            ts = parse_iso_dt(item.get("published_at")).timestamp()
        except Exception:
            ts = 0.0

        dup_idx = -1
        for idx, (k_item, k_toks, k_ts) in enumerate(kept):
            if len(k_toks) < 3:
                continue
            if ts and k_ts and abs(ts - k_ts) > window_sec:
                continue
            inter = toks & k_toks
            if len(inter) < 3:
                continue
            union = toks | k_toks
            jaccard = len(inter) / len(union)
            overlap = len(inter) / min(len(toks), len(k_toks))
            if jaccard >= 0.45 or (overlap >= 0.62 and len(inter) >= 3):
                dup_idx = idx
                break

        if dup_idx >= 0:
            if _story_quality_score(item) > _story_quality_score(kept[dup_idx][0]):
                kept[dup_idx] = (item, toks, ts)
        else:
            kept.append((item, toks, ts))

    return [k[0] for k in kept]


def dedupe_sort_translate(
    filename: str,
    items: list[dict],
    *,
    max_items: int = MAX_SAVED_ITEMS,
    keep_x_only: bool = False,
    exclude_x: bool = False,
    legacy_fallback_path: Optional[Path] = None,
) -> None:
    seen = set()
    unique_items = []
    for item in items:
        if item["url"] in seen:
            continue
        seen.add(item["url"])
        unique_items.append(item)

    out_path = DATA_DIR / filename
    unique_items = merge_with_existing(
        out_path,
        unique_items,
        max_items=max_items,
        keep_x_only=keep_x_only,
        exclude_x=exclude_x,
        legacy_fallback_path=legacy_fallback_path,
    )
    if filename in ("news.json", "flash.json"):
        unique_items = dedupe_near_duplicate_stories(unique_items, window_hours=72)[:max_items]
    if not unique_items:
        if out_path.exists():
            print(f"  [WARN] 本次未抓取到 {filename} 新条目，保留历史数据")
        else:
            out_path.write_text("[]\n", encoding="utf-8")
            print(f"=> Saved 0 items to {out_path}\n")
        return

    cache_source = out_path if out_path.exists() else legacy_fallback_path
    translate_items(unique_items, cache_path=cache_source)
    if filename == "reviews.json":
        normalize_review_titles(unique_items)

    out_path.write_text(json.dumps(unique_items, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=> Saved {len(unique_items)} items to {out_path}\n")


def enrich_missing_article_images(client: httpx.Client, items: list[dict]) -> None:
    """若资讯/乐评原站无配图但明确涉及某位艺人，则仅检索该艺人真实高清照片，绝不虚构图片。"""
    for item in items:
        if item.get("image"):
            item.setdefault("image_type", "article")
            continue
        artist = (item.get("artist") or "").strip()
        if not artist:
            m = HIPHOP_KEYWORDS_RE.search(item.get("title", ""))
            if m:
                cand = (m.group(0) or "").strip()
                if cand and cand.lower() not in ("hip hop", "hip-hop", "rap", "rapper", "rappers", "mixtape", "freestyle", "grime", "boom-bap"):
                    artist = cand
        if artist:
            photo_url, img_type = find_artist_photo(client, artist)
            if photo_url:
                item["image"] = photo_url
                item["image_type"] = img_type
                continue
        item.setdefault("image_type", "none")


_REVIEW_BY_RE = re.compile(
    r"(?:album|mixtape|ep|single|track|lp)\s+review\s*:\s*(.+?)\s+by\s+(.+)$",
    re.IGNORECASE,
)
_REVIEW_ON_QUOTED_RE = re.compile(
    r"^([A-Z0-9][A-Za-z0-9$.&'’\-\s]{1,35}?)\s+(?:makes|finds|delivers|brings|turns|keeps|gets|drops|returns|explores|faces|stays|shows|stands|goes|takes|proves|reclaims|unleashes|channels|crafts)\b.*?\bon\s+[‘'\"“]([^’'\"”]{2,70})[’'\"”]",
    re.IGNORECASE,
)
_REVIEW_DASH_RE = re.compile(r"^([^:–—\-]{2,42}?)\s*[-–—]\s*[‘'\"“]?([^’'\"”|]{2,75})[’'\"”]?(?:\s*(?:album|mixtape|ep)?\s*review)?$", re.IGNORECASE)
_PITCHFORK_SLUG_RE = re.compile(r"/reviews/albums/([^/]+)/?", re.IGNORECASE)


def extract_review_artist_album(item: dict) -> tuple[str, str]:
    """从音乐评论标题/摘要/URL 中提取 (artist, album)，用于精准检索专辑封面或艺人照片。"""
    title_raw = (item.get("title_en") or item.get("title") or "").strip()
    artist = (item.get("artist") or "").strip()
    album = ""

    # 0) RapReviews "<Artist> :: <Album>"
    if "::" in title_raw:
        left, right = title_raw.split("::", 1)
        if left.strip() and right.strip():
            return left.strip(" '‘’\"“”"), right.strip(" '‘’\"“”")

    # 1) "Album Review: <Album> by <Artist>" / "Mixtape Review: <Album> by <Artist>"
    m = _REVIEW_BY_RE.search(title_raw)
    if m:
        album = m.group(1).strip(" '‘’\"“”")
        artist = m.group(2).strip(" '‘’\"“”.")
        return artist, album

    # 2) "<Artist> Makes ... on ‘<Album>’" (Rolling Stone style)
    m = _REVIEW_ON_QUOTED_RE.search(title_raw)
    if m:
        artist = m.group(1).strip(" '‘’\"“”")
        album = m.group(2).strip(" '‘’\"“”")
        return artist, album

    # 2b) UndergroundHipHopBlog style: ... “<Album>” (EP/Album Review)
    qm = re.search(r"[“\"]([^”\"]{2,65})[”\"]", title_raw)
    if qm and re.search(r"\b(?:ep|album|mixtape)\s+review\b", title_raw, re.I):
        album = qm.group(1).strip(" '‘’\"“”")
        if not artist:
            prefix = title_raw[: qm.start()].strip()
            km = HIPHOP_KEYWORDS_RE.search(prefix) or HIPHOP_KEYWORDS_RE.search(title_raw)
            if km and km.group(1):
                artist = km.group(1).strip()
        if artist and album:
            return artist, album

    # 3) Pitchfork URL slug: /reviews/albums/<artist-album>/
    url = str(item.get("url") or "")
    pm = _PITCHFORK_SLUG_RE.search(url)
    if pm and title_raw:
        slug = pm.group(1).lower()
        album_clean = re.sub(r"\s+(?:ep|lp|album|mixtape)$", "", title_raw, flags=re.IGNORECASE).strip()
        album_slug = re.sub(r"[^a-z0-9]+", "-", album_clean.lower()).strip("-")
        if album_slug and slug.endswith(album_slug) and len(slug) > len(album_slug) + 1:
            artist_slug = slug[: -(len(album_slug))].strip("-")
            if artist_slug:
                artist = artist_slug.replace("-", " ").title()
                album = title_raw
                return artist, album
        return artist, title_raw

    # 4) "<Artist> - <Album>"
    m = _REVIEW_DASH_RE.match(title_raw)
    if m and "review" not in m.group(1).lower():
        artist = m.group(1).strip()
        album = re.sub(r"\s*(?:album|mixtape|ep)?\s*review$", "", m.group(2), flags=re.IGNORECASE).strip(" '‘’\"“”")
        return artist, album

    # 5) 兜底：从标题/摘要中提取已知 Hip-Hop 艺人名
    if not artist:
        for text in (title_raw, item.get("summary_en") or "", item.get("summary") or ""):
            km = HIPHOP_KEYWORDS_RE.search(text)
            if km:
                cand = (km.group(0) or "").strip()
                if cand and cand.lower() not in (
                    "hip hop", "hip-hop", "rap", "rapper", "rappers",
                    "mixtape", "freestyle", "grime", "boom-bap", "trap",
                ):
                    artist = cand
                    break

    return artist, album


_NON_ARTIST_KW = {
    "hip hop", "hip-hop", "rap", "rapper", "rappers", "emcee",
    "mixtape", "freestyle", "grime", "boom-bap", "trap", "trap music",
    "r&b", "rnb", "album", "new album", "new single", "music video",
    "soundcloud", "spotify", "apple music", "billboard", "grammy", "grammys",
    "rolling loud", "genius lyrics", "studio session", "no skips", "rapping",
    "album of the year", "diss track", "beatmaker", "cypher", "uk drill",
    "chicago drill", "ny drill", "cloud rap", "rage rap", "g-funk",
}


def normalize_review_titles(items: list[dict]) -> None:
    """规范化 UndergroundHipHopBlog 等乐评标题：若为乐评文章，统一以“乐评：”开头并去掉冗余后缀。"""
    for item in items:
        if not isinstance(item, dict):
            continue
        if item.get("source") != "UndergroundHipHopBlog":
            continue
        title_en = str(item.get("title_en") or "").strip()
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        is_review = bool(
            re.search(r"\breview\b", title_en, re.I)
            or re.search(r"乐评|评测", title)
            or item.get("category") == "reviews"
        )
        if not is_review:
            continue
        cleaned = re.sub(
            r"[\s（(\[]*(?:专辑|EP|单曲|混音带|Mixtape)?\s*(?:乐评|评测|评论|Review)[\s）)\]]*$",
            "",
            title,
            flags=re.I,
        ).strip()
        cleaned = re.sub(r"^(?:乐评|专辑乐评|EP\s*乐评)\s*[:：]\s*", "", cleaned).strip()
        if cleaned:
            item["title"] = f"乐评：{cleaned}"


def enrich_review_images(client: httpx.Client, items: list[dict]) -> None:
    """乐评配图策略：优先使用原文自带的专辑封面/配图；若原文无配图，则按艺人+专辑检索官方专辑封面，最后兜底艺人照片。"""
    for item in items:
        cur_img = str(item.get("image") or "").strip()
        cur_type = str(item.get("image_type") or "")
        if "/artist//" in cur_img.lower():
            item["image"] = None
            cur_img = ""
            cur_type = ""

        # 1) 若正文里自带原站封面图（如 UndergroundHipHopBlog 首张专辑封面），优先作为主图并去重
        body_img_url = ""
        blocks = item.get("content_blocks") or []
        for b in blocks:
            if isinstance(b, dict) and b.get("type") == "image" and b.get("url"):
                cand_url = str(b["url"]).strip()
                if is_valid_image_url(cand_url):
                    body_img_url = cand_url
                    break

        if item.get("source") in ("UndergroundHipHopBlog", "RapReviews") and body_img_url:
            if not cur_img or cur_type == "artist_photo":
                item["image"] = body_img_url
                item["image_type"] = "cover"
                continue

        if cur_img and cur_type in ("cover", "article"):
            continue

        artist, album = extract_review_artist_album(item)
        if artist and artist.lower() in _NON_ARTIST_KW:
            artist = ""
        if artist and not item.get("artist"):
            item["artist"] = artist

        if artist and album:
            cover_url, _ = find_album_cover(client, artist, album)
            if cover_url:
                item["image"] = cover_url
                item["image_type"] = "cover"
                continue

        if artist:
            photo_url, img_type = find_artist_photo(client, artist)
            if photo_url:
                item["image"] = photo_url
                item["image_type"] = img_type
                continue

        if item.get("image"):
            item.setdefault("image_type", "article")
        else:
            item.setdefault("image_type", "none")


def main():
    with httpx.Client(headers=HEADERS) as client:
        # 1) X 博主推文单独归入快讯 data/flash.json，与官方媒体资讯区分
        x_news = fetch_x_news(
            client,
            hiphop_filter=is_hiphop_related,
            exclude_filter=is_excluded_item,
        )
        for it in x_news:
            it["category"] = "flash"
            it["source_type"] = "x"
        enrich_missing_article_images(client, x_news)
        dedupe_sort_translate(
            "flash.json",
            x_news,
            max_items=120,
            keep_x_only=True,
            legacy_fallback_path=DATA_DIR / "news.json",
        )

        # 2) 官方媒体（网站）资讯写入 data/news.json
        news_rss = fetch_feed_group(client, NEWS_FEEDS, category="news", limit_per_source=8)
        rss_sources_with_data = {item["source"] for item in news_rss}
        news_html = fetch_html_news(
            client,
            NEWS_HTML_SOURCES,
            limit_per_source=8,
            existing_sources=rss_sources_with_data,
        )
        official_news = news_rss + news_html
        for it in official_news:
            it.setdefault("source_type", "media")
        enrich_missing_article_images(client, official_news)
        dedupe_sort_translate("news.json", official_news, exclude_x=True)

        # 3) 音乐评论写入 data/reviews.json（优先音乐封面，无封面则歌手近期照片）
        review_items = fetch_feed_group(client, REVIEW_FEEDS, category="review", limit_per_source=8)
        enrich_review_images(client, review_items)
        dedupe_sort_translate("reviews.json", review_items)
        reviews_path = DATA_DIR / "reviews.json"
        if reviews_path.exists():
            try:
                saved_reviews = json.loads(reviews_path.read_text(encoding="utf-8"))
                before_imgs = [r.get("image") for r in saved_reviews]
                enrich_review_images(client, saved_reviews)
                if [r.get("image") for r in saved_reviews] != before_imgs:
                    reviews_path.write_text(json.dumps(saved_reviews, ensure_ascii=False, indent=2), encoding="utf-8")
                    print(f"=> Enriched review cover/artist images in {reviews_path}")
            except Exception as e:
                print(f"  [WARN] review cover enrich skipped: {e}")


if __name__ == "__main__":
    main()

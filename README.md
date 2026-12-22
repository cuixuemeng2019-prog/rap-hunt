# RAP HUNT / 说唱日报

纯静态说唱资讯、新音乐发行与权威乐评聚合站，支持 GitHub Actions 自动抓取、Gemini 中英双语全文整理及 GitHub Pages 一键发布。

## 功能与信息源

1. **音乐资讯（`data/news.json`）**
   - **X (Twitter) 关注的音乐博主**：通过 `scripts/fetch_x_news.py` 与 `config/x_accounts.json` 支持三种接入方式（见下方配置）。
   - **说唱与音乐媒体**：HotNewHipHop、HipHopMagz、Revolt、HipHopDX、XXL Mag、AllHipHop、Rap-Up、Uproxx Hip-Hop、Rolling Stone（综合媒体自动进行说唱主题过滤）。
2. **新音乐发行（`data/releases.json`）**
   - 来源：Drop-Watch、HotNewHipHop New、Respecta。
   - 真实配图策略（`scripts/media_finder.py`）：优先使用官方封面；若原站无封面，依次通过 Apple iTunes 检索官方高清封面 → Deezer / Wikipedia 检索音乐人真实高清照片替代；严禁虚构配图，无匹配则保持无图。
3. **音乐评论（`data/reviews.json`）**
   - 来源：Shatter The Standards、Pitchfork、Rolling Stone、HipHopDX Reviews。
   - 自动解析评分（JSON-LD / 页面评分节点 / 正文评分归一化为 10 分制）并过滤非说唱/R&B 专辑。
4. **阅读体验（`index.html` + `styles.css` + `app.js`）**
   - 全文图文抽屉阅读、开头内容摘要、`中文 / 双语 / 原文` 切换、`A+` 大号字体、上下篇快捷键（`←` / `→`）、底部保留完整来源网址。

---

## GitHub Actions 环境变量配置

在仓库的 **Settings → Secrets and variables → Actions** 中按需配置：

### 1. 中文翻译与摘要整理（推荐）
- Secret: `GEMINI_API_KEY` — Gemini API Key（未配置时自动保留英文原文；已翻译内容会自动复用缓存，避免重复消耗配额）。
- Variable（可选）: `GEMINI_MODEL` — 默认 `gemini-2.5-flash`。

### 2. 接入你 X (Twitter) 关注的音乐博主（三选一）
- **方式 A（授权你本人 X 账号 Following 列表）**：
  - Secret: `X_USER_ACCESS_TOKEN`（OAuth 2.0 User Context Token，需包含 `tweet.read`、`users.read`、`follows.read` 权限）
  - Secret: `X_USER_ID`（你的 X 数字用户 ID）
- **方式 B（按博主清单抓取）**：
  - Secret: `X_BEARER_TOKEN`（X Developer App Bearer Token）
  - 编辑 `config/x_accounts.json` 中的 `handles` 列表为你关注的博主用户名。
- **方式 C（免 X API 费用：RSSHub / 自定义 RSS 桥接）**：
  - Variable: `RSSHUB_BASE_URL`（如自建 RSSHub 地址），或在 `config/x_accounts.json` 的 `rss_feeds` 中填入订阅链接。

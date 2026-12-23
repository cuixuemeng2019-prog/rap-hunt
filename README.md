# RAP HUNT / 说唱日报

纯静态说唱资讯、新音乐发行与权威乐评聚合站，支持 GitHub Actions 自动抓取、Gemini 中英双语全文整理及 GitHub Pages 一键发布。

## 功能与信息源

1. **音乐资讯（`data/news.json`）**
   - **X (Twitter) 关注的音乐博主**：通过 `scripts/fetch_x_news.py` 与 `config/x_accounts.json` 支持三种接入方式（见下方配置）。
   - **说唱与音乐媒体**：HotNewHipHop、HipHopMagz、Revolt、HipHopDX、XXL Mag、AllHipHop、Rap-Up、Uproxx Hip-Hop、Rolling Stone（综合媒体自动进行说唱主题过滤）。
2. **新音乐发行（`data/releases.json`）**
   - 来源：HipHopa（`hiphopa.net`）、HotNewHipHop New、Respecta。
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

### 2. 接入你 X (Twitter) 关注的音乐博主（零 API 费用方案）

> 说明：公共 Nitter / XCancel 和 RSS.app 均已停服 X 抓取，当前稳定免费的零 API 费用方案主要有下面两种（均已内置支持）：

- **方案 1（零服务器、最省事，推荐先用）— FxTwitter 免费 RSS + 完整推文补全**：
  1. 直接编辑 [config/x_accounts.json](config/x_accounts.json)：
     - 纯说唱/音乐博主填进 `handles`（去掉 `@`），全部推文直接收录；
     - 平时也会发非音乐内容的综合博主填进 `mixed_handles`，系统自动过滤只保留说唱/音乐相关推文。
  2. 保持 `"use_fxtwitter_fallback": true` 和 `"enrich_via_fxtwitter_api": true`（已默认开启），无需任何 API Key 或服务器，GitHub Actions 会自动抓取 `https://fxtwitter.com/<用户名>/feed.xml`（失败回退 `feed.atom.xml`），并通过免费接口 `https://api.fxtwitter.com/<用户名>/status/<id>` 补全完整正文、引用推文、长文与高清多图，最后统一还原为 `https://x.com/...` 来源链接。

- **方案 2（直接同步你的 X List 列表或整个 Following 关注流）— 自建 RSSHub**：
  1. 在 X 上新建一个「说唱音乐」**List（列表）**，把关注的音乐博主拉进去，记下网址 `https://x.com/i/lists/<列表ID>` 里的数字 ID（或直接同步完整关注流）。
  2. 使用 Vercel / Zeabur / Render / Docker 免费部署一个私人 [RSSHub](https://github.com/DIYgod/RSSHub)，在 RSSHub 环境变量中填入你已登录 X 账号的 `TWITTER_AUTH_TOKEN` Cookie。
  3. 在本仓库 **Settings → Secrets and variables → Actions → Variables** 中新建 `RSSHUB_BASE_URL`（填你的 RSSHub 域名，如 `https://your-rsshub.vercel.app`）。
  4. 在 [config/x_accounts.json](config/x_accounts.json) 中：
     - 同步专属音乐列表：将数字 ID 填入 `"list_ids": ["你的列表ID"]`；
     - 同步整个 Following 关注流（自动过滤非说唱推文）：将 `"include_home_timeline"` 改为 `true`。

- *（如日后改用 X 官方按量计费 API，也支持配置 `X_USER_ACCESS_TOKEN` + `X_USER_ID` 或 `X_BEARER_TOKEN`。）*

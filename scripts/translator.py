import json
import os
import re
import time
from pathlib import Path
from typing import Optional

import httpx

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
FALLBACK_GEMINI_MODELS = ("gemini-3.8-flash", "gemini-3.6-flash")

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL

MAX_PARAGRAPHS_PER_REQUEST = 12

CJK_RE = re.compile(r"[\u4e00-\u9fff]")
LATIN_WORD_RE = re.compile(r"[A-Za-z]{2,}")
STRIP_TOKENS_RE = re.compile(r"(?:https?://\S+|@[A-Za-z0-9_]+|#[A-Za-z0-9_]+)")
REVIEW_SENTENCE_HINT_RE = re.compile(
    r"(?::|\b(?:review|roundup|roundups|best|album|mixtape|why|how|makes|drops|reveals|says|calls|gets|still|matters|new|the|on|in|to|for|with|from|after|about)\b)",
    re.I,
)

SYSTEM_PROMPT = """你是资深说唱音乐编辑与专业英译中译者。请将输入 JSON 数组中的每条新闻、X 快讯、乐评或新音乐条目完整、忠实、地道地翻译为简体中文。
严格遵守以下规则：
1. 所有人名（艺人、制作人、组合、厂牌）、专辑名、Mixtape 名、EP 名、单曲名、歌曲名和英文媒体名保留英文原文，不要硬译。
2. 保留数字、评分（如 7.8/10）、年份、常见缩写与专有名词。
3. 除明确标注 keep_title_en=true 的条目外，title_zh 必须翻译为自然流畅的简体中文标题（仅保留其中的艺人名、专辑/单曲名等专有名词为英文），严禁整句照抄英文标题！
4. 当条目为 X 快讯（is_x_flash=true）时：title_zh 请根据推文内容提炼一句简洁明了的中文标题；summary_zh 与 paragraphs_zh 请直接忠实翻译推文原文内容，不要添加“详细内容请点击链接查看”等无关套话。
5. 当输入提供 summary 且 need_summary=true 时，summary_zh 必须结合标题与正文提炼 2~3 句精炼简体中文导读摘要；若 need_summary=false 则原样返回输入 summary。
6. paragraphs_zh 的数组长度必须与输入 paragraphs 完全一致，按顺序逐段完整翻译为简体中文，严禁省略、合并、返回空数组或原样照抄英文句子。
7. 仅返回合法的 JSON 数组，数组长度和顺序必须与输入完全一致，不要输出任何 Markdown 代码块或解释文字。
"""

REPAIR_SYSTEM_PROMPT = """你是专业英译中说唱音乐编辑。输入 JSON 中包含之前遗漏未翻译的英文标题、摘要或正文段落。
请务必将所有非空待翻译字段完整翻译为地道简体中文：
1. 仅保留艺人名、专辑名、单曲名、厂牌名与英文媒体名为英文，其余英文句子和短语必须全部翻译成简体中文，绝不能照抄原文。
2. paragraphs_zh 数组长度必须与输入 paragraphs 完全一致。
3. 仅返回合法的 JSON 对象，包含 title_zh、summary_zh、paragraphs_zh 三个字段。
"""

BATCH_RESPONSE_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "title_zh": {"type": "STRING"},
            "summary_zh": {"type": "STRING"},
            "paragraphs_zh": {
                "type": "ARRAY",
                "items": {"type": "STRING"},
            },
        },
        "required": ["title_zh", "summary_zh", "paragraphs_zh"],
    },
}

REPAIR_RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "title_zh": {"type": "STRING"},
        "summary_zh": {"type": "STRING"},
        "paragraphs_zh": {
            "type": "ARRAY",
            "items": {"type": "STRING"},
        },
    },
    "required": ["title_zh", "summary_zh", "paragraphs_zh"],
}


def _has_chinese(text: str) -> bool:
    return bool(CJK_RE.search(text or ""))


def _needs_chinese_translation(text: str) -> bool:
    s = (text or "").strip()
    if not s or _has_chinese(s):
        return False
    prose = STRIP_TOKENS_RE.sub(" ", s)
    prose = re.sub(r"\s+", " ", prose).strip()
    if not prose:
        return False
    words = LATIN_WORD_RE.findall(prose)
    return len(words) >= 2 or (len(words) >= 1 and len(prose) >= 12)


def _should_keep_title_english(item: dict) -> bool:
    category = (item.get("category") or "").lower()
    if category in ("releases", "release"):
        return True
    title = (item.get("title") or "").strip()
    if category in ("review", "reviews"):
        # Pitchfork 等纯专辑名标题（如 "NITROUS"、"MACHIKO"、"nowhere else to be"）保持原文
        words = title.split()
        if len(words) <= 4 and not REVIEW_SENTENCE_HINT_RE.search(title):
            return True
    return False


def _sanitize_item_translations(item: dict) -> None:
    """清理历史脏缓存：若译文字段不含中文且保留了 *_en，则回滚为干净英文原文等待重新翻译。"""
    if item.get("title_en") and not _has_chinese(item.get("title", "")):
        item["title"] = item.pop("title_en")
    if item.get("summary_en") and not _has_chinese(item.get("summary", "")):
        item["summary"] = item.pop("summary_en")
    for b in item.get("content_blocks") or []:
        if isinstance(b, dict) and b.get("content_en") and not _has_chinese(b.get("content", "")):
            b["content"] = b.pop("content_en")


def _get_untranslated_block_indices(item: dict) -> list[int]:
    indices: list[int] = []
    for idx, b in enumerate(item.get("content_blocks") or []):
        if not isinstance(b, dict) or b.get("type") not in ("text", "heading"):
            continue
        if _needs_chinese_translation(b.get("content", "")):
            indices.append(idx)
    return indices


def _inspect_pending_fields(item: dict) -> tuple[bool, bool, list[int]]:
    need_title = (not _should_keep_title_english(item)) and _needs_chinese_translation(item.get("title", ""))
    need_summary = _needs_chinese_translation(item.get("summary", ""))
    untranslated_blocks = _get_untranslated_block_indices(item)
    return need_title, need_summary, untranslated_blocks


EDITORIAL_VERSION = "distilled_v1"
NEWS_EDITORIAL_BATCH_SIZE = 3

NEWS_EDITORIAL_SYSTEM_PROMPT = """你是资深说唱音乐中文编辑，负责将英文 Hip-Hop 媒体新闻**整理提炼**为精炼、清晰、有条理的中文原创式编译稿，而不是逐段硬翻译或搬运水词。
严格遵守以下规则：
1. 严禁虚构事实，所有时间、数字、人物关系、作品信息与引述核心观点必须忠实于原文；删除寒暄、重复背景、广告引导、社媒嵌帖提示语等废话。
2. 所有人名（艺人、制作人、组合、厂牌）、专辑名、Mixtape 名、EP 名、单曲名和英文媒体名保留英文原文。
3. title_zh：简洁有力的简体中文新闻标题。
4. summary_zh：1~2 句精炼简体中文摘要（仅用于列表卡片预览）。
5. sections：根据原文信息量整理为 1~4 个结构化小节（每节含 heading 与 body）：
   - 短讯（原文 1~2 段）可输出 1~2 节，heading 可为空字符串或简短主题标题。
   - 常规/长篇新闻请提炼为 2~4 节（如“事件核心”、“关键细节”、“背景与动态”或更贴切的具体小标题），body 用流畅自然、信息密度高的简体中文段落重组表达，避免生硬直译腔。
6. 仅返回合法的 JSON 数组，数组长度和顺序必须与输入完全一致，不要输出 Markdown 或额外解释。
"""

NEWS_EDITORIAL_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "title_zh": {"type": "STRING"},
            "summary_zh": {"type": "STRING"},
            "sections": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {
                        "heading": {"type": "STRING"},
                        "body": {"type": "STRING"},
                    },
                    "required": ["heading", "body"],
                },
            },
        },
        "required": ["title_zh", "summary_zh", "sections"],
    },
}


def _is_editorial_news_item(item: dict) -> bool:
    if not isinstance(item, dict):
        return False
    cat = str(item.get("category") or "").lower()
    src = str(item.get("source") or "").strip()
    return cat == "news" and item.get("source_type") != "x" and not src.startswith("@")


def _extract_editorial_source_blocks(item: dict) -> list[dict]:
    """提取用于编译整理与“原文”切换的英文原始正文段落（过滤垃圾与重复图片）。"""
    existing_raw = item.get("raw_en_blocks")
    if isinstance(existing_raw, list) and existing_raw:
        return [
            {"type": b.get("type", "text"), "content": str(b.get("content") or "").strip()}
            for b in existing_raw
            if isinstance(b, dict) and b.get("type") in ("text", "heading") and str(b.get("content") or "").strip()
        ]
    out: list[dict] = []
    for b in item.get("content_blocks") or []:
        if not isinstance(b, dict) or b.get("type") not in ("text", "heading"):
            continue
        raw_txt = str(b.get("content_en") or b.get("content") or "").strip()
        if raw_txt:
            out.append({"type": b["type"], "content": raw_txt})
    return out


def _apply_editorial_result(item: dict, res: dict) -> bool:
    """将整理提炼后的新闻结构写回 item，同时保留 raw_en_blocks 与原图。"""
    t_zh = str(res.get("title_zh") or "").strip()
    s_zh = str(res.get("summary_zh") or "").strip()
    sections = res.get("sections") or []
    clean_sections = []
    for sec in sections:
        if not isinstance(sec, dict):
            continue
        heading = str(sec.get("heading") or "").strip()
        body = str(sec.get("body") or "").strip()
        if body and _has_chinese(body):
            clean_sections.append((heading, body))
    if not clean_sections:
        return False

    orig_title = str(item.get("title_en") or item.get("title") or "").strip()
    orig_summary = str(item.get("summary_en") or item.get("summary") or "").strip()
    raw_en_blocks = _extract_editorial_source_blocks(item)
    image_blocks = [
        b for b in (item.get("content_blocks") or []) if isinstance(b, dict) and b.get("type") == "image" and b.get("url")
    ]
    hero_url = item.get("image") or ""
    extra_imgs = [b for b in image_blocks if b.get("url") != hero_url]

    if orig_title and t_zh and _has_chinese(t_zh):
        item["title_en"] = orig_title
        item["title"] = t_zh
    if orig_summary and s_zh and _has_chinese(s_zh):
        item["summary_en"] = orig_summary
        item["summary"] = s_zh
    elif s_zh and _has_chinese(s_zh):
        item["summary"] = s_zh

    new_blocks: list[dict] = []
    img_inserted = False
    for idx, (heading, body) in enumerate(clean_sections):
        if heading:
            new_blocks.append({"type": "heading", "content": heading})
        for para in [p.strip() for p in re.split(r"\n{2,}", body) if p.strip()]:
            new_blocks.append({"type": "text", "content": para})
        if idx == 0 and extra_imgs and not img_inserted:
            new_blocks.append(extra_imgs[0])
            img_inserted = True
    if extra_imgs:
        for img in extra_imgs[1 if img_inserted else 0 :]:
            new_blocks.append(img)

    if raw_en_blocks:
        item["raw_en_blocks"] = raw_en_blocks[:40]
    item["content_blocks"] = new_blocks
    item["editorial_mode"] = EDITORIAL_VERSION
    return True


def _request_editorial_batch(
    client: httpx.Client,
    model_candidates: list[str],
    api_key: str,
    batch_items: list[dict],
    max_retries: int = 3,
) -> Optional[list]:
    payload_input = []
    for it in batch_items:
        raw_blocks = _extract_editorial_source_blocks(it)
        collected: list[str] = []
        total_chars = 0
        for b in raw_blocks[:35]:
            txt = b["content"]
            if total_chars + len(txt) > 7800:
                break
            collected.append(txt)
            total_chars += len(txt)
        payload_input.append(
            {
                "source": it.get("source", ""),
                "title": it.get("title_en") or it.get("title", ""),
                "summary": it.get("summary_en") or it.get("summary", ""),
                "paragraphs": collected,
            }
        )

    text = _post_gemini_json(
        client=client,
        model_candidates=model_candidates,
        api_key=api_key,
        system_prompt=NEWS_EDITORIAL_SYSTEM_PROMPT,
        user_payload=payload_input,
        response_schema=NEWS_EDITORIAL_SCHEMA,
        max_retries=max_retries,
    )
    if not text:
        return None
    parsed = _extract_json_array(text)
    if isinstance(parsed, list) and len(parsed) == len(batch_items):
        return parsed
    active = model_candidates[0] if model_candidates else "none"
    print(
        f"  [Translator] 编译整理条数不匹配 ({active}, expected={len(batch_items)}, got={len(parsed) if isinstance(parsed, list) else 'invalid'})"
    )
    return None


def _is_item_fully_translated(item: dict) -> bool:
    if _is_editorial_news_item(item):
        return item.get("editorial_mode") == EDITORIAL_VERSION
    need_title, need_summary, untranslated_blocks = _inspect_pending_fields(item)
    return not need_title and not need_summary and not untranslated_blocks


def load_translation_cache(json_path: Path) -> dict[str, dict]:
    """从已有数据 JSON 中加载已翻译字段，避免重复消耗 API 额度。"""
    if not json_path.exists():
        return {}
    try:
        raw = json.loads(json_path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return {}
        cache: dict[str, dict] = {}
        for item in raw:
            if not isinstance(item, dict):
                continue
            url = item.get("url")
            if not url:
                continue
            if item.get("editorial_mode") == EDITORIAL_VERSION:
                cache[url] = item
                continue
            _sanitize_item_translations(item)
            has_block_zh = any(
                b.get("content_en") and _has_chinese(b.get("content", ""))
                for b in (item.get("content_blocks") or [])
                if isinstance(b, dict)
            )
            has_title_zh = bool(item.get("title_en") and _has_chinese(item.get("title", "")))
            has_summary_zh = bool(item.get("summary_en") and _has_chinese(item.get("summary", "")))
            if has_title_zh or has_summary_zh or has_block_zh:
                cache[url] = item
        return cache
    except Exception as e:
        print(f"  [Translator] 读取翻译缓存失败 ({json_path}): {e}")
        return {}


def _apply_cached_translation(item: dict, cached: dict) -> bool:
    """将缓存中已成功翻译的中文部分回填到条目上，仅当全部字段翻译完整时返回 True。"""
    if _is_editorial_news_item(item):
        if cached.get("editorial_mode") == EDITORIAL_VERSION:
            for key in ("title", "title_en", "summary", "summary_en", "content_blocks", "raw_en_blocks", "editorial_mode"):
                if key in cached and cached[key] is not None:
                    item[key] = cached[key]
            return True
        return False

    _sanitize_item_translations(item)

    if cached.get("title_en") and _has_chinese(cached.get("title", "")) and not _has_chinese(item.get("title", "")):
        item["title_en"] = item.get("title", "") or cached["title_en"]
        item["title"] = cached["title"]

    if cached.get("summary_en") and _has_chinese(cached.get("summary", "")) and not _has_chinese(item.get("summary", "")):
        item["summary_en"] = item.get("summary", "") or cached["summary_en"]
        item["summary"] = cached["summary"]

    cached_blocks = cached.get("content_blocks") or []
    cached_text_map = {
        b["content_en"]: b["content"]
        for b in cached_blocks
        if isinstance(b, dict) and b.get("content_en") and _has_chinese(b.get("content", ""))
    }
    blocks = item.get("content_blocks") or []
    if blocks and cached_text_map:
        for b in blocks:
            if isinstance(b, dict) and b.get("type") in ("text", "heading"):
                orig = b.get("content", "")
                if orig in cached_text_map and not _has_chinese(orig):
                    b["content_en"] = orig
                    b["content"] = cached_text_map[orig]

    return _is_item_fully_translated(item)


def _extract_json_value(raw_text: str):
    """容错解析 Gemini 返回的 JSON 数组或对象（兼容 Markdown 代码块）。"""
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.I)
        text = re.sub(r"\s*```$", "", text)
        text = text.strip()

    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    for open_ch, close_ch in (("[", "]"), ("{", "}")):
        start = text.find(open_ch)
        end = text.rfind(close_ch)
        if start != -1 and end > start:
            try:
                return json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                continue
    return None


def _extract_json_array(raw_text: str) -> Optional[list]:
    parsed = _extract_json_value(raw_text)
    if isinstance(parsed, list):
        return parsed
    if isinstance(parsed, dict):
        for key in ("items", "results", "data", "translations"):
            if isinstance(parsed.get(key), list):
                return parsed[key]
    return None


def _apply_translation_result(
    item: dict,
    tr: dict,
    block_indices: list[int],
    apply_title: bool = True,
    apply_summary: bool = True,
) -> None:
    t_zh = str(tr.get("title_zh") or "").strip()
    s_zh = str(tr.get("summary_zh") or "").strip()
    p_zh = tr.get("paragraphs_zh") or []

    if apply_title and t_zh and t_zh != item.get("title", ""):
        if _has_chinese(t_zh) or _should_keep_title_english(item):
            item.setdefault("title_en", item.get("title", ""))
            item["title"] = t_zh

    if apply_summary and s_zh and s_zh != item.get("summary", ""):
        if _has_chinese(s_zh):
            item.setdefault("summary_en", item.get("summary", ""))
            item["summary"] = s_zh

    blocks = item.get("content_blocks") or []
    for pos, blk_idx in enumerate(block_indices):
        if pos >= len(p_zh) or blk_idx >= len(blocks):
            break
        b = blocks[blk_idx]
        if not isinstance(b, dict):
            continue
        zh_val = str(p_zh[pos] or "").strip()
        orig = b.get("content", "")
        if zh_val and zh_val != orig and (_has_chinese(zh_val) or not _needs_chinese_translation(orig)):
            b.setdefault("content_en", orig)
            b["content"] = zh_val


def _build_model_url(model: str) -> str:
    return f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"


def _build_model_candidates(primary_model: str) -> list[str]:
    candidates: list[str] = []
    for m in (primary_model, *FALLBACK_GEMINI_MODELS):
        name = m.strip()
        if name and name not in candidates:
            candidates.append(name)
    return candidates


_LAST_GEMINI_CALL_TS = 0.0
_MIN_GEMINI_CALL_INTERVAL = 0.6


def _post_gemini_json(
    client: httpx.Client,
    model_candidates: list[str],
    api_key: str,
    system_prompt: str,
    user_payload,
    response_schema: dict,
    max_retries: int = 3,
):
    global _LAST_GEMINI_CALL_TS
    body = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [
            {
                "role": "user",
                "parts": [{"text": json.dumps(user_payload, ensure_ascii=False)}],
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": response_schema,
        },
    }

    # Iterate through all candidate models; permanently drop only 404 models,
    # while falling back to the next model on persistent 429 / 5xx / timeout.
    idx = 0
    while idx < len(model_candidates):
        current_model = model_candidates[idx]
        url = _build_model_url(current_model)
        model_not_found = False
        should_fallback = False

        for attempt in range(1, max_retries + 1):
            elapsed = time.monotonic() - _LAST_GEMINI_CALL_TS
            if elapsed < _MIN_GEMINI_CALL_INTERVAL:
                time.sleep(_MIN_GEMINI_CALL_INTERVAL - elapsed)
            _LAST_GEMINI_CALL_TS = time.monotonic()

            try:
                resp = client.post(
                    url,
                    params={"key": api_key},
                    headers={"Content-Type": "application/json"},
                    json=body,
                )
                if resp.status_code == 404:
                    model_not_found = True
                    break
                if resp.status_code in (429, 500, 502, 503, 504):
                    if attempt < max_retries:
                        retry_after = 0.0
                        try:
                            retry_after = float(resp.headers.get("retry-after") or 0)
                        except ValueError:
                            retry_after = 0.0
                        if resp.status_code == 429:
                            wait = max(retry_after, 5.0 * attempt)
                            wait = min(wait, 20.0)
                        else:
                            wait = 2.0 * attempt
                        print(
                            f"  [Translator] HTTP {resp.status_code} ({current_model})，{wait:.0f}s 后重试 ({attempt}/{max_retries})"
                        )
                        time.sleep(wait)
                        continue
                    print(
                        f"  [Translator] HTTP {resp.status_code} ({current_model}) 重试耗尽，尝试切换备用模型"
                    )
                    should_fallback = True
                    break
                resp.raise_for_status()
                data = resp.json()
                candidates = data.get("candidates") or []
                if not candidates:
                    return None
                parts = candidates[0].get("content", {}).get("parts") or []
                if not parts:
                    return None
                return parts[0].get("text", "")
            except httpx.TimeoutException:
                if attempt < max_retries:
                    wait = 2.0 * attempt
                    print(
                        f"  [Translator] 请求超时 ({current_model})，{wait:.0f}s 后重试 ({attempt}/{max_retries})"
                    )
                    time.sleep(wait)
                    continue
                print(f"  [Translator] 请求多次超时 ({current_model})，尝试切换备用模型")
                should_fallback = True
                break
            except Exception as e:
                print(f"  [Translator] 请求异常 ({current_model}): {e}")
                return None

        if model_not_found:
            model_candidates.pop(idx)
            if idx < len(model_candidates):
                print(
                    f"  [Translator] 模型 {current_model} 返回 HTTP 404，自动回退到 {model_candidates[idx]}"
                )
                continue
            print(f"  [Translator] 模型 {current_model} 返回 HTTP 404，已无可用回退模型")
            return None

        if should_fallback:
            idx += 1
            if idx < len(model_candidates):
                print(f"  [Translator] 临时回退至备用模型 {model_candidates[idx]}")
                continue
            return None

        return None

    return None


def _request_batch(
    client: httpx.Client,
    model_candidates: list[str],
    api_key: str,
    tasks: list[dict],
    max_retries: int = 3,
) -> Optional[list]:
    payload_input = []
    for task in tasks:
        it = task["item"]
        blocks = it.get("content_blocks") or []
        paragraphs = [blocks[idx].get("content", "") for idx in task["block_indices"]]
        payload_input.append(
            {
                "title": it.get("title", ""),
                "is_x_flash": (it.get("category") == "flash" or it.get("source_type") == "x"),
                "keep_title_en": _should_keep_title_english(it) or not task["need_title"],
                "summary": it.get("summary", ""),
                "need_summary": task["need_summary"],
                "paragraphs": paragraphs,
            }
        )

    text = _post_gemini_json(
        client=client,
        model_candidates=model_candidates,
        api_key=api_key,
        system_prompt=SYSTEM_PROMPT,
        user_payload=payload_input,
        response_schema=BATCH_RESPONSE_SCHEMA,
        max_retries=max_retries,
    )
    if not text:
        return None
    parsed = _extract_json_array(text)
    if isinstance(parsed, list) and len(parsed) == len(tasks):
        return parsed
    active = model_candidates[0] if model_candidates else "none"
    print(
        f"  [Translator] 返回条数不匹配 ({active}, expected={len(tasks)}, got={len(parsed) if isinstance(parsed, list) else 'invalid'})"
    )
    return None


def _repair_item_if_needed(
    client: httpx.Client,
    model_candidates: list[str],
    api_key: str,
    item: dict,
) -> None:
    """若翻译后仍存在遗漏的英文标题、摘要或段落，发起针对性补译，确保无半翻译条目。"""
    if not model_candidates:
        return
    need_title, need_summary, missing_blocks = _inspect_pending_fields(item)
    if not need_title and not need_summary and not missing_blocks:
        return

    blocks = item.get("content_blocks") or []
    # 分块补译，确保单次请求段落数不超上限
    chunks = [
        missing_blocks[i : i + MAX_PARAGRAPHS_PER_REQUEST]
        for i in range(0, len(missing_blocks), MAX_PARAGRAPHS_PER_REQUEST)
    ] or [[]]

    for c_idx, blk_chunk in enumerate(chunks):
        if not model_candidates:
            break
        ask_title = need_title and c_idx == 0
        ask_summary = need_summary and c_idx == 0
        payload = {
            "title": item.get("title", "") if ask_title else "",
            "summary": item.get("summary", "") if ask_summary else "",
            "paragraphs": [blocks[i].get("content", "") for i in blk_chunk],
        }
        raw = _post_gemini_json(
            client=client,
            model_candidates=model_candidates,
            api_key=api_key,
            system_prompt=REPAIR_SYSTEM_PROMPT,
            user_payload=payload,
            response_schema=REPAIR_RESPONSE_SCHEMA,
            max_retries=2,
        )
        if not raw:
            continue
        parsed = _extract_json_value(raw)
        if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
            parsed = parsed[0]
        if isinstance(parsed, dict):
            _apply_translation_result(
                item,
                parsed,
                blk_chunk,
                apply_title=ask_title,
                apply_summary=ask_summary,
            )


def _translate_long_item(
    client: httpx.Client,
    model_candidates: list[str],
    api_key: str,
    item: dict,
    need_title: bool,
    need_summary: bool,
    block_indices: list[int],
) -> None:
    """按块翻译长文（如 20~60 段深度新闻/乐评），彻底消除截断漏翻。"""
    for start in range(0, len(block_indices), MAX_PARAGRAPHS_PER_REQUEST):
        if not model_candidates:
            break
        chunk = block_indices[start : start + MAX_PARAGRAPHS_PER_REQUEST]
        is_first = start == 0
        task = {
            "item": item,
            "need_title": need_title and is_first,
            "need_summary": need_summary and is_first,
            "block_indices": chunk,
        }
        res = _request_batch(client, model_candidates, api_key, [task], max_retries=3)
        if res:
            _apply_translation_result(
                item,
                res[0],
                chunk,
                apply_title=task["need_title"],
                apply_summary=task["need_summary"],
            )
    _repair_item_if_needed(client, model_candidates, api_key, item)


def _pack_short_batches(tasks: list[dict], batch_size: int) -> list[list[dict]]:
    """按条目数与段落总数双上限打包批次，避免单次请求输出过长导致截断或漏段。"""
    batches: list[list[dict]] = []
    cur_batch: list[dict] = []
    cur_paras = 0

    for task in tasks:
        p_count = len(task["block_indices"])
        if cur_batch and (
            len(cur_batch) >= batch_size or cur_paras + p_count > MAX_PARAGRAPHS_PER_REQUEST
        ):
            batches.append(cur_batch)
            cur_batch = []
            cur_paras = 0
        cur_batch.append(task)
        cur_paras += p_count

    if cur_batch:
        batches.append(cur_batch)
    return batches


def translate_items(
    items: list[dict],
    batch_size: int = 5,
    cache_path: Optional[Path] = None,
) -> list[dict]:
    """批量翻译 title、summary 与全部正文段落；支持完整度校验、分块翻译、补译修复与增量缓存复用。"""
    if not items:
        return items

    cache = load_translation_cache(cache_path) if cache_path else {}
    pending_tasks: list[dict] = []
    pending_editorial: list[dict] = []
    cached_hits = 0

    for it in items:
        if _is_editorial_news_item(it):
            if it.get("editorial_mode") == EDITORIAL_VERSION:
                cached_hits += 1
                continue
            if it.get("url") in cache and _apply_cached_translation(it, cache[it["url"]]):
                cached_hits += 1
                continue
            if _extract_editorial_source_blocks(it) or it.get("summary_en") or it.get("summary"):
                pending_editorial.append(it)
            continue

        _sanitize_item_translations(it)
        if it.get("url") in cache and _apply_cached_translation(it, cache[it["url"]]):
            cached_hits += 1
            continue

        # 纯“艺人 - 专辑”且无摘要无正文的新音乐条目无需浪费 API
        has_blocks = any(
            isinstance(b, dict) and b.get("type") in ("text", "heading")
            for b in (it.get("content_blocks") or [])
        )
        summary = (it.get("summary") or "").strip()
        is_minimal_release = (
            it.get("category") in ("releases", "release")
            and not has_blocks
            and (not summary or summary.startswith("来源："))
        )
        if is_minimal_release:
            continue

        need_title, need_summary, untranslated_blocks = _inspect_pending_fields(it)
        if not need_title and not need_summary and not untranslated_blocks:
            cached_hits += 1
            continue

        pending_tasks.append(
            {
                "item": it,
                "need_title": need_title,
                "need_summary": need_summary,
                "block_indices": untranslated_blocks,
            }
        )

    if cached_hits:
        print(f"  [Translator] 命中完整翻译缓存 {cached_hits} 条")

    if not pending_tasks and not pending_editorial:
        translate_release_details(items, cache_path=cache_path)
        return items

    api_key = os.getenv("GEMINI_API_KEY", GEMINI_API_KEY).strip()
    model = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL

    if not api_key:
        print(
            f"  [Translator] 未检测到 GEMINI_API_KEY，跳过 {len(pending_tasks) + len(pending_editorial)} 条翻译/整理（保留原内容）"
        )
        translate_release_details(items, cache_path=cache_path)
        return items

    model_candidates = _build_model_candidates(model)

    long_tasks = [t for t in pending_tasks if len(t["block_indices"]) > MAX_PARAGRAPHS_PER_REQUEST]
    short_tasks = [t for t in pending_tasks if len(t["block_indices"]) <= MAX_PARAGRAPHS_PER_REQUEST]

    with httpx.Client(timeout=90.0) as client:
        # 0) 官方媒体新闻：整理提炼为结构化中文编译稿
        if pending_editorial:
            for start in range(0, len(pending_editorial), NEWS_EDITORIAL_BATCH_SIZE):
                if not model_candidates:
                    break
                ed_batch = pending_editorial[start : start + NEWS_EDITORIAL_BATCH_SIZE]
                end_idx = start + len(ed_batch)
                ed_results = _request_editorial_batch(client, model_candidates, api_key, ed_batch)
                if ed_results is not None:
                    ok_cnt = 0
                    for ed_item, ed_res in zip(ed_batch, ed_results):
                        if _apply_editorial_result(ed_item, ed_res):
                            ok_cnt += 1
                    print(f"  [Translator] 已整理提炼新闻 {start + 1}~{end_idx} 条（成功 {ok_cnt}/{len(ed_batch)}）")
                elif len(ed_batch) > 1 and model_candidates:
                    print(f"  [Translator] 新闻整理批次 {start + 1}~{end_idx} 降级为逐条处理")
                    for offset, ed_item in enumerate(ed_batch, start=start + 1):
                        if not model_candidates:
                            break
                        single_ed = _request_editorial_batch(client, model_candidates, api_key, [ed_item], max_retries=2)
                        if single_ed and _apply_editorial_result(ed_item, single_ed[0]):
                            print(f"    [Translator] 新闻单条 {offset} 整理成功")
                        else:
                            print(f"    [Translator] 新闻单条 {offset} 保留现有内容")

        # 1) 常规/短条目动态打包翻译
        packed_batches = _pack_short_batches(short_tasks, batch_size=batch_size)
        done_count = 0
        for batch in packed_batches:
            if not model_candidates:
                break
            start_idx = done_count + 1
            end_idx = done_count + len(batch)
            done_count = end_idx

            translated = _request_batch(client, model_candidates, api_key, batch)
            if translated is not None:
                for task, tr in zip(batch, translated):
                    _apply_translation_result(
                        task["item"],
                        tr,
                        task["block_indices"],
                        apply_title=task["need_title"],
                        apply_summary=task["need_summary"],
                    )
                    _repair_item_if_needed(client, model_candidates, api_key, task["item"])
                print(f"  [Translator] 已翻译第 {start_idx}~{end_idx} 条（含完整性校验）")
            elif len(batch) > 1 and model_candidates:
                print(f"  [Translator] 批次 {start_idx}~{end_idx} 降级为逐条翻译")
                for offset, task in enumerate(batch, start=start_idx):
                    if not model_candidates:
                        break
                    single_res = _request_batch(client, model_candidates, api_key, [task], max_retries=2)
                    if single_res:
                        _apply_translation_result(
                            task["item"],
                            single_res[0],
                            task["block_indices"],
                            apply_title=task["need_title"],
                            apply_summary=task["need_summary"],
                        )
                        _repair_item_if_needed(client, model_candidates, api_key, task["item"])
                        print(f"    [Translator] 单条 {offset} 翻译成功")
                    else:
                        print(f"    [Translator] 单条 {offset} 保留原文")
            elif model_candidates:
                _repair_item_if_needed(client, model_candidates, api_key, batch[0]["item"])

        # 2) 长文逐篇分块翻译（不截断任何段落）
        for idx, task in enumerate(long_tasks, start=1):
            if not model_candidates:
                break
            _translate_long_item(
                client=client,
                model_candidates=model_candidates,
                api_key=api_key,
                item=task["item"],
                need_title=task["need_title"],
                need_summary=task["need_summary"],
                block_indices=task["block_indices"],
            )
            print(
                f"  [Translator] 已分块翻译长文 {idx}/{len(long_tasks)}（共 {len(task['block_indices'])} 段）"
            )

    translate_release_details(items, cache_path=cache_path)
    return items


RELEASE_DETAIL_SYSTEM_PROMPT = """你是资深说唱音乐编辑与专业英译中译者。输入是一个英文短语数组，来自新音乐专辑详情的“简要描述（Description）”或“曲目列表分组小标题（如 10 Year Anniversary:、Bonus Tracks:、Disc 2:）”。
请逐条翻译为简洁、自然、地道的简体中文：
1. 常见译法参考：
   - "New" -> "新音乐"
   - "New / 10 Year Anniversary Deluxe (17 tracks)" -> "新音乐 / 10周年豪华纪念版（17首曲目）"
   - "10 Year Anniversary:" -> "10周年纪念版："
   - "Bonus Tracks:" -> "附赠曲目："
   - "Debut studio album" -> "首张录音室专辑"
   - "Remastered Deluxe" -> "重制豪华版"
   - "Expanded Edition" -> "扩展版"
2. 若原文末尾有冒号（:），译文末尾保留中文冒号（：）；若原文包含专有专辑名或人名，保留英文。
3. 仅返回合法的 JSON 字符串数组，长度与顺序必须与输入完全一致。
"""

RELEASE_DETAIL_SCHEMA = {
    "type": "ARRAY",
    "items": {"type": "STRING"},
}


def _fallback_translate_release_phrase(text: str) -> str:
    """无 API Key 或个别短语漏译时的确定性中译兜底。"""
    s = (text or "").strip()
    if not s or _has_chinese(s):
        return s

    trailing_colon = s.endswith(":") or s.endswith("：")
    core = s.rstrip(":：").strip()

    replacements = [
        (r"\b(\d+)\s*(?:th|st|nd|rd)?\s*(?:year|yr)\s+anniversary\s+deluxe(?:\s+edition)?\b", r"\1周年豪华纪念版"),
        (r"\b(\d+)\s*(?:th|st|nd|rd)?\s*(?:year|yr)?\s*anniversary(?:\s+edition)?\b", r"\1周年纪念版"),
        (r"\bremastered\s+deluxe(?:\s+edition)?\b", "重制豪华版"),
        (r"\bexpanded\s+deluxe(?:\s+edition)?\b", "扩展豪华版"),
        (r"\bexpanded\s+edition\b", "扩展版"),
        (r"\bdeluxe\s+edition\b", "豪华版"),
        (r"\bdeluxe\b", "豪华版"),
        (r"\bremastered\b", "重制版"),
        (r"\banniversary\b", "周年纪念版"),
        (r"\bbonus\s+tracks?\b", "附赠曲目"),
        (r"\bbonus\s+disc\b", "附赠碟"),
        (r"\bbonus\b", "附赠"),
        (r"\bdebut\s+studio\s+album\b", "首张录音室专辑"),
        (r"\bstudio\s+album\b", "录音室专辑"),
        (r"\bcollaboration\s+album\b", "合作专辑"),
        (r"\bcollab\s+album\b", "合作专辑"),
        (r"\bcompilation\s+album\b", "合辑"),
        (r"\bsoundtrack\b", "原声带"),
        (r"\bdisc\s*(\d+)\b", r"碟片 \1"),
        (r"\bcd\s*(\d+)\b", r"CD \1"),
        (r"\bside\s*([a-d])\b", r"\1 面"),
        (r"\bacoustic\s+version\b", "原声版"),
        (r"\binstrumental\s+version\b", "纯伴奏版"),
        (r"\binstrumentals?\b", "纯伴奏"),
        (r"\breissue\b", "再版"),
        (r"\bnew\b", "新音乐"),
        (r"\(\s*(\d+)\s*tracks?\s*\)", r"（\1首曲目）"),
        (r"\b(\d+)\s*tracks?\b", r"\1首曲目"),
    ]

    out = core
    for pattern, repl in replacements:
        out = re.sub(pattern, repl, out, flags=re.I)

    out = re.sub(r"\s+", " ", out).strip()
    out = out.replace(" （", "（")
    if trailing_colon:
        out = out.rstrip(":：") + "："
    return out


FAN_REVIEW_SYSTEM_PROMPT = """你是资深说唱音乐编辑与专业英译中译者。输入是一个国外乐迷针对嘻哈/说唱专辑发表的英文短评数组。
请逐条处理：
1. 将高质量、与专辑/音乐/艺人相关的真实评论翻译为自然、地道、口语化的简体中文；保留艺人名、专辑名、曲目名和常用说唱术语（如 boom-bap、flow、beat 等），不要添加“@用户名：”前缀。
2. 如果某条评论属于低质量灌水或无关内容（例如：仅艾特某人 @xxx、仅表情符号/无意义感叹、纯聊 YouTube 广告/订阅/算法/反应视频博主、与专辑和艺人本身无关），请直接输出精确标记 "SKIP"。
3. 仅返回合法的 JSON 字符串数组，长度与顺序必须与输入完全一致。
"""


def _load_release_phrase_cache(cache_path: Optional[Path]) -> dict[str, str]:
    phrase_map: dict[str, str] = {}
    if not cache_path or not cache_path.exists():
        return phrase_map
    try:
        raw = json.loads(cache_path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return phrase_map
        for it in raw:
            if not isinstance(it, dict):
                continue
            rd = it.get("release_details") or {}
            if isinstance(rd, dict) and rd.get("description") and rd.get("description_zh") and _has_chinese(rd["description_zh"]):
                phrase_map[rd["description"]] = rd["description_zh"]
            for trk in it.get("tracklist") or []:
                if isinstance(trk, dict) and trk.get("type") == "section" and trk.get("text") and trk.get("text_zh") and _has_chinese(trk["text_zh"]):
                    phrase_map[trk["text"]] = trk["text_zh"]
            for rev in it.get("fan_reviews") or []:
                if (
                    isinstance(rev, dict)
                    and rev.get("source") != "网易云音乐"
                    and rev.get("content")
                    and rev.get("content_zh")
                    and _has_chinese(rev["content_zh"])
                ):
                    phrase_map[rev["content"].strip()] = rev["content_zh"].strip()
    except Exception:
        pass
    return phrase_map


def translate_release_details(items: list[dict], cache_path: Optional[Path] = None) -> None:
    """翻译新音乐详情的 description（简要）、曲目表分组小标题，以及国外乐迷英文短评（含二次质量过滤）。"""
    if not items:
        return

    phrase_cache = _load_release_phrase_cache(cache_path)
    pending_phrases: list[str] = []
    seen_pending: set[str] = set()
    pending_fan_reviews: list[str] = []
    seen_pending_reviews: set[str] = set()
    rejected_fan_texts: set[str] = set()

    def _collect(text: str, existing_zh: str) -> None:
        raw = (text or "").strip()
        if not raw or _has_chinese(raw) or _has_chinese(existing_zh):
            return
        if raw in phrase_cache:
            return
        if raw not in seen_pending:
            seen_pending.add(raw)
            pending_phrases.append(raw)

    def _collect_review(text: str, existing_zh: str) -> None:
        raw = (text or "").strip()
        if not raw or _has_chinese(raw) or _has_chinese(existing_zh):
            return
        if raw in phrase_cache:
            return
        if raw not in seen_pending_reviews:
            seen_pending_reviews.add(raw)
            pending_fan_reviews.append(raw)

    for it in items:
        if not isinstance(it, dict):
            continue
        rd = it.get("release_details")
        if isinstance(rd, dict) and rd.get("description"):
            _collect(rd["description"], rd.get("description_zh") or "")
        for trk in it.get("tracklist") or []:
            if isinstance(trk, dict) and trk.get("type") == "section" and trk.get("text"):
                _collect(trk["text"], trk.get("text_zh") or "")
        for rev in it.get("fan_reviews") or []:
            if isinstance(rev, dict) and rev.get("source") != "网易云音乐" and rev.get("content"):
                _collect_review(rev["content"], rev.get("content_zh") or "")

    api_key = os.getenv("GEMINI_API_KEY", GEMINI_API_KEY).strip()
    model = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL

    if (pending_phrases or pending_fan_reviews) and api_key:
        model_candidates = _build_model_candidates(model)
        with httpx.Client(timeout=60.0) as client:
            if pending_phrases:
                for start in range(0, len(pending_phrases), 25):
                    if not model_candidates:
                        break
                    chunk = pending_phrases[start : start + 25]
                    raw = _post_gemini_json(
                        client=client,
                        model_candidates=model_candidates,
                        api_key=api_key,
                        system_prompt=RELEASE_DETAIL_SYSTEM_PROMPT,
                        user_payload=chunk,
                        response_schema=RELEASE_DETAIL_SCHEMA,
                        max_retries=2,
                    )
                    parsed = _extract_json_array(raw) if raw else None
                    if isinstance(parsed, list) and len(parsed) == len(chunk):
                        for src_txt, zh_txt in zip(chunk, parsed):
                            zh_clean = str(zh_txt or "").strip()
                            if zh_clean and _has_chinese(zh_clean):
                                phrase_cache[src_txt] = zh_clean
                print(f"  [Translator] 已翻译 {len(pending_phrases)} 条专辑简要与曲目分组标题")

            if pending_fan_reviews:
                translated_revs = 0
                skipped_revs = 0
                for start in range(0, len(pending_fan_reviews), 20):
                    if not model_candidates:
                        break
                    chunk = pending_fan_reviews[start : start + 20]
                    raw = _post_gemini_json(
                        client=client,
                        model_candidates=model_candidates,
                        api_key=api_key,
                        system_prompt=FAN_REVIEW_SYSTEM_PROMPT,
                        user_payload=chunk,
                        response_schema=RELEASE_DETAIL_SCHEMA,
                        max_retries=2,
                    )
                    parsed = _extract_json_array(raw) if raw else None
                    if isinstance(parsed, list) and len(parsed) == len(chunk):
                        for src_txt, zh_txt in zip(chunk, parsed):
                            zh_clean = str(zh_txt or "").strip()
                            if zh_clean.upper() == "SKIP" or (
                                zh_clean.upper().startswith("SKIP") and not _has_chinese(zh_clean)
                            ):
                                rejected_fan_texts.add(src_txt)
                                skipped_revs += 1
                            elif zh_clean and _has_chinese(zh_clean):
                                phrase_cache[src_txt] = zh_clean
                                translated_revs += 1
                print(
                    f"  [Translator] 国外乐迷短评处理完成：翻译 {translated_revs} 条，质量过滤剔除 {skipped_revs} 条"
                )

    # 回填结果（Gemini 译文优先，无 API Key 或漏译时自动使用确定性短语翻译兜底）
    def _polish_desc_zh(zh: str) -> str:
        s = (zh or "").strip()
        if s == "新":
            return "新音乐"
        return re.sub(r"^新\s*/", "新音乐 /", s)

    for it in items:
        if not isinstance(it, dict):
            continue
        rd = it.get("release_details")
        if isinstance(rd, dict) and rd.get("description"):
            src = rd["description"].strip()
            if not _has_chinese(rd.get("description_zh") or ""):
                rd["description_zh"] = phrase_cache.get(src) or _fallback_translate_release_phrase(src)
            rd["description_zh"] = _polish_desc_zh(rd.get("description_zh") or "")
        for trk in it.get("tracklist") or []:
            if isinstance(trk, dict) and trk.get("type") == "section" and trk.get("text"):
                src = trk["text"].strip()
                if not _has_chinese(trk.get("text_zh") or ""):
                    trk["text_zh"] = phrase_cache.get(src) or _fallback_translate_release_phrase(src)
        if it.get("fan_reviews"):
            cleaned_reviews: list[dict] = []
            for rev in it.get("fan_reviews") or []:
                if not isinstance(rev, dict) or rev.get("source") == "网易云音乐":
                    continue
                src = str(rev.get("content") or "").strip()
                if not src or src in rejected_fan_texts:
                    continue
                if not _has_chinese(rev.get("content_zh") or "") and src in phrase_cache:
                    rev["content_zh"] = phrase_cache[src]
                if api_key and not _has_chinese(rev.get("content_zh") or ""):
                    continue
                cleaned_reviews.append(rev)
                if len(cleaned_reviews) >= 2:
                    break
            if cleaned_reviews:
                it["fan_reviews"] = cleaned_reviews
            else:
                it.pop("fan_reviews", None)



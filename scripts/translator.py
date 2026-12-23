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

SYSTEM_PROMPT = """你是资深说唱音乐编辑。请将输入的 JSON 数组中的每条新闻/乐评/新音乐整理翻译为简洁、地道的简体中文。
严格遵守以下规则：
1. 所有人名（艺人、制作人、组合、厂牌）、专辑名、Mixtape 名、EP 名、单曲名、歌曲名必须保留英文原文，不要翻译。
2. 保留数字、评分（如 7.8/10）、年份、地名简称和媒体名称。
3. summary_zh 必须结合标题与正文提炼 2~3 句精炼中文核心导读摘要（用于新闻开头摘要整理），即使输入 summary 较短也要提炼完整重点。
4. 如果某条标题本身只是“艺人名 - 专辑名”或纯专辑名（没有其他英文描述语），title_zh 保持英文原文不变。
5. 仅返回合法的 JSON 数组，不要包含 Markdown 代码块或任何额外解释文字。数组长度和顺序必须与输入完全一致，每项只包含：
   - "title_zh": 字符串
   - "summary_zh": 字符串（2~3 句中文导读摘要）
   - "paragraphs_zh": 与输入 paragraphs 等长的完整中文翻译字符串数组
"""


def load_translation_cache(json_path: Path) -> dict[str, dict]:
    """从已有数据 JSON 中加载已翻译条目，避免定时抓取重复消耗 API 额度。"""
    if not json_path.exists():
        return {}
    try:
        raw = json.loads(json_path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return {}
        cache: dict[str, dict] = {}
        for item in raw:
            url = item.get("url")
            if not url:
                continue
            # 只有真正包含中文译文（title_en 或已翻译段落）的条目才写入缓存
            has_block_zh = any(
                b.get("content_en")
                for b in (item.get("content_blocks") or [])
                if isinstance(b, dict)
            )
            if item.get("title_en") or item.get("summary_en") or has_block_zh:
                cache[url] = item
        return cache
    except Exception as e:
        print(f"  [Translator] 读取翻译缓存失败 ({json_path}): {e}")
        return {}


def _apply_cached_translation(item: dict, cached: dict) -> bool:
    """将缓存中的译文回填到新抓取的条目上，返回是否命中完整缓存。"""
    if cached.get("title_en"):
        item["title_en"] = cached["title_en"]
        item["title"] = cached["title"]
    if cached.get("summary_en"):
        item["summary_en"] = cached["summary_en"]
        item["summary"] = cached["summary"]

    cached_blocks = cached.get("content_blocks") or []
    cached_text_map = {
        b["content_en"]: b["content"]
        for b in cached_blocks
        if isinstance(b, dict) and b.get("content_en") and b.get("content")
    }
    blocks = item.get("content_blocks") or []
    if blocks and cached_text_map:
        for b in blocks:
            if b.get("type") in ("text", "heading"):
                orig = b.get("content", "")
                if orig in cached_text_map:
                    b["content_en"] = orig
                    b["content"] = cached_text_map[orig]
    return bool(item.get("title_en") or item.get("summary_en"))


def _extract_json_array(raw_text: str) -> Optional[list]:
    """容错解析 Gemini 返回的 JSON 数组（兼容 Markdown 代码块或包装对象）。"""
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.I)
        text = re.sub(r"\s*```$", "", text)
        text = text.strip()

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        start = text.find("[")
        end = text.rfind("]")
        if start != -1 and end > start:
            try:
                parsed = json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                return None
        else:
            return None

    if isinstance(parsed, list):
        return parsed
    if isinstance(parsed, dict):
        for key in ("items", "results", "data", "translations"):
            if isinstance(parsed.get(key), list):
                return parsed[key]
    return None


def _apply_translation_result(item: dict, tr: dict) -> None:
    t_zh = str(tr.get("title_zh") or "").strip()
    s_zh = str(tr.get("summary_zh") or "").strip()
    p_zh = tr.get("paragraphs_zh") or []

    if t_zh and t_zh != item.get("title", ""):
        item["title_en"] = item.get("title", "")
        item["title"] = t_zh
    if s_zh and s_zh != item.get("summary", ""):
        item["summary_en"] = item.get("summary", "")
        item["summary"] = s_zh

    blocks = item.get("content_blocks") or []
    p_idx = 0
    for b in blocks:
        if b.get("type") in ("text", "heading"):
            if p_idx < len(p_zh):
                zh_val = str(p_zh[p_idx]).strip()
                if zh_val and zh_val != b.get("content", ""):
                    b["content_en"] = b["content"]
                    b["content"] = zh_val
            p_idx += 1


def _build_model_url(model: str) -> str:
    return f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"


def _build_model_candidates(primary_model: str) -> list[str]:
    candidates: list[str] = []
    for m in (primary_model, *FALLBACK_GEMINI_MODELS):
        name = m.strip()
        if name and name not in candidates:
            candidates.append(name)
    return candidates


def _request_batch(
    client: httpx.Client,
    model_candidates: list[str],
    api_key: str,
    batch: list[dict],
    max_retries: int = 3,
) -> Optional[list]:
    payload_input = []
    for it in batch:
        blocks = it.get("content_blocks") or []
        text_blocks = [b["content"] for b in blocks if b.get("type") in ("text", "heading")]
        payload_input.append({
            "title": it.get("title", ""),
            "summary": it.get("summary", ""),
            "paragraphs": text_blocks[:18],
        })

    body = {
        "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [
            {
                "role": "user",
                "parts": [{"text": json.dumps(payload_input, ensure_ascii=False)}],
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
        },
    }

    while model_candidates:
        current_model = model_candidates[0]
        url = _build_model_url(current_model)
        model_not_found = False

        for attempt in range(1, max_retries + 1):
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
                if resp.status_code in (429, 500, 502, 503, 504) and attempt < max_retries:
                    wait = 2.0 * attempt
                    print(
                        f"  [Translator] HTTP {resp.status_code} ({current_model})，{wait:.0f}s 后重试 ({attempt}/{max_retries})"
                    )
                    time.sleep(wait)
                    continue
                resp.raise_for_status()
                data = resp.json()
                candidates = data.get("candidates") or []
                if not candidates:
                    return None
                parts = candidates[0].get("content", {}).get("parts") or []
                if not parts:
                    return None
                text = parts[0].get("text", "")
                parsed = _extract_json_array(text)
                if isinstance(parsed, list) and len(parsed) == len(batch):
                    return parsed
                print(
                    f"  [Translator] 返回条数不匹配 ({current_model}, expected={len(batch)}, got={len(parsed) if isinstance(parsed, list) else 'invalid'})"
                )
                return None
            except httpx.TimeoutException:
                if attempt < max_retries:
                    wait = 2.0 * attempt
                    print(
                        f"  [Translator] 请求超时 ({current_model})，{wait:.0f}s 后重试 ({attempt}/{max_retries})"
                    )
                    time.sleep(wait)
                    continue
                print(f"  [Translator] 请求多次超时 ({current_model})，跳过当前批次")
                return None
            except Exception as e:
                print(f"  [Translator] 请求异常 ({current_model}): {e}")
                return None

        if model_not_found:
            model_candidates.pop(0)
            if model_candidates:
                print(
                    f"  [Translator] 模型 {current_model} 返回 HTTP 404，自动回退到 {model_candidates[0]}"
                )
                continue
            print(f"  [Translator] 模型 {current_model} 返回 HTTP 404，已无可用回退模型")
            return None

        return None

    return None


def translate_items(
    items: list[dict],
    batch_size: int = 5,
    cache_path: Optional[Path] = None,
) -> list[dict]:
    """批量翻译 title、summary 与正文段落；支持增量缓存复用与失败拆分重试。"""
    if not items:
        return items

    cache = load_translation_cache(cache_path) if cache_path else {}
    pending: list[dict] = []
    cached_hits = 0

    for it in items:
        if it.get("url") in cache and _apply_cached_translation(it, cache[it["url"]]):
            cached_hits += 1
            continue
        # 纯“艺人 - 专辑”且无摘要无正文的新音乐条目无需浪费 API
        has_blocks = any(b.get("type") in ("text", "heading") for b in (it.get("content_blocks") or []))
        summary = (it.get("summary") or "").strip()
        is_minimal_release = (
            it.get("category") == "releases"
            and not has_blocks
            and (not summary or summary.startswith("来源："))
        )
        if is_minimal_release:
            continue
        pending.append(it)

    if cached_hits:
        print(f"  [Translator] 命中本地翻译缓存 {cached_hits} 条")

    if not pending:
        return items

    api_key = os.getenv("GEMINI_API_KEY", GEMINI_API_KEY).strip()
    model = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL

    if not api_key:
        print(f"  [Translator] 未检测到 GEMINI_API_KEY，跳过 {len(pending)} 条翻译（保留英文原文）")
        return items

    model_candidates = _build_model_candidates(model)

    with httpx.Client(timeout=75.0) as client:
        for i in range(0, len(pending), batch_size):
            if not model_candidates:
                break
            batch = pending[i : i + batch_size]
            translated = _request_batch(client, model_candidates, api_key, batch)
            if translated is not None:
                for it, tr in zip(batch, translated):
                    _apply_translation_result(it, tr)
                print(f"  [Translator] 已翻译第 {i + 1}~{i + len(batch)} 条（含正文）")
            elif len(batch) > 1 and model_candidates:
                # 整批失败时降级为逐条翻译，避免单篇长文拖垮整批
                print(f"  [Translator] 批次 {i + 1}~{i + len(batch)} 降级为逐条翻译")
                for idx, single in enumerate(batch, start=i + 1):
                    if not model_candidates:
                        break
                    single_res = _request_batch(client, model_candidates, api_key, [single], max_retries=2)
                    if single_res:
                        _apply_translation_result(single, single_res[0])
                        print(f"    [Translator] 单条 {idx} 翻译成功")
                    else:
                        print(f"    [Translator] 单条 {idx} 保留原文")

    return items

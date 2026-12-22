import json
import os
import httpx

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()

SYSTEM_PROMPT = """你是资深说唱音乐编辑。请将输入的 JSON 数组中的每条新闻/乐评/新音乐的 title、summary 和 paragraphs 翻译成简洁、地道的简体中文。
严格遵守以下规则：
1. 所有人名（艺人、制作人、组合、厂牌）、专辑名、Mixtape 名、单曲名、歌曲名必须保留英文原文，不要翻译。
2. 保留数字、评分（如 7.8/10）、年份和媒体名称。
3. 仅返回合法的 JSON 数组，数组长度和顺序必须与输入完全一致，每项只包含 "title_zh"、"summary_zh" 和 "paragraphs_zh"（与输入 paragraphs 等长的字符串数组）三个字段。
"""


def translate_items(items: list[dict], batch_size: int = 6) -> list[dict]:
    """批量翻译 title、summary 与正文段落；未配置 GEMINI_API_KEY 时保持原文。"""
    if not items:
        return items
    if not GEMINI_API_KEY:
        print("  [Translator] 未检测到 GEMINI_API_KEY，跳过翻译（保留英文原文）")
        return items

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
    headers = {"Content-Type": "application/json"}

    with httpx.Client(timeout=60.0) as client:
        for i in range(0, len(items), batch_size):
            batch = items[i : i + batch_size]
            payload_input = []
            for it in batch:
                blocks = it.get("content_blocks") or []
                text_blocks = [b["content"] for b in blocks if b.get("type") in ("text", "heading")]
                payload_input.append({
                    "title": it.get("title", ""),
                    "summary": it.get("summary", ""),
                    "paragraphs": text_blocks[:18],  # 控制单篇长度避免超时
                })

            body = {
                "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
                "contents": [
                    {
                        "role": "user",
                        "parts": [
                            {"text": json.dumps(payload_input, ensure_ascii=False)}
                        ],
                    }
                ],
                "generationConfig": {
                    "temperature": 0.2,
                    "responseMimeType": "application/json",
                },
            }
            try:
                resp = client.post(url, params={"key": GEMINI_API_KEY}, headers=headers, json=body)
                resp.raise_for_status()
                text = resp.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
                translated = json.loads(text)
                if isinstance(translated, list) and len(translated) == len(batch):
                    for it, tr in zip(batch, translated):
                        t_zh = (tr.get("title_zh") or "").strip()
                        s_zh = (tr.get("summary_zh") or "").strip()
                        p_zh = tr.get("paragraphs_zh") or []

                        if t_zh:
                            it["title_en"] = it.get("title", "")
                            it["title"] = t_zh
                        if s_zh:
                            it["summary_en"] = it.get("summary", "")
                            it["summary"] = s_zh

                        # 把翻译后的段落回填进 content_blocks，插图位置完全不变
                        blocks = it.get("content_blocks") or []
                        p_idx = 0
                        for b in blocks:
                            if b.get("type") in ("text", "heading"):
                                if p_idx < len(p_zh) and str(p_zh[p_idx]).strip():
                                    b["content_en"] = b["content"]
                                    b["content"] = str(p_zh[p_idx]).strip()
                                p_idx += 1
                    print(f"  [Translator] 已翻译第 {i + 1}~{i + len(batch)} 条（含正文）")
                else:
                    print(f"  [Translator] 批次 {i + 1} 返回长度不匹配，保留原文")
            except Exception as e:
                print(f"  [Translator] 批次 {i + 1} 翻译失败（保留原文）: {e}")

    return items

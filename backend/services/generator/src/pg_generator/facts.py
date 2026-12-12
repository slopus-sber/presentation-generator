"""Реестр фактов.

Числа, даты и проценты извлекаются кодом и получают id, на которые ссылается LLM.
"""

import re

from pg_core.models import Fact, SourceRef
from pg_core.numbers import find_numbers, parse_value

from .ingest import Block

MARK_OPEN, MARK_CLOSE = "⟦", "⟧"


def _sentence(text: str, start: int, end: int) -> str:
    left = max(text.rfind(". ", 0, start), text.rfind("\n", 0, start))
    right_candidates = [
        i for i in (text.find(". ", end), text.find("\n", end)) if i != -1
    ]
    right = min(right_candidates) if right_candidates else len(text)
    return text[left + 1 if left != -1 else 0 : right + 1].strip()


def extract(blocks: list[tuple[Block, str]]) -> tuple[dict[str, Fact], str]:
    """Возвращает реестр фактов и обезличенный текст для LLM с метками «78,4⟦F-12⟧».

    blocks — пары (исходный блок, обезличенный текст блока).
    """
    facts: dict[str, Fact] = {}
    out_parts: list[str] = []
    # В LLM уходит номер источника, а не имя файла: в имени бывают ФИО.
    numbers: dict[str, int] = {}
    for block, anon in blocks:
        if block.source not in numbers:
            numbers[block.source] = len(numbers) + 1
            out_parts.append(f"\n### Источник {numbers[block.source]}\n")
        pieces: list[str] = []
        pos = 0
        for m in find_numbers(anon):
            fid = f"F-{len(facts) + 1}"
            raw = m.group()
            facts[fid] = Fact(
                id=fid,
                raw=raw,
                value=parse_value(raw),
                ref=SourceRef(source=block.source, block=block.index),
                # Контекст остаётся обезличенным: факты лежат в документе,
                # который видят участники по ссылке, и в контексте проекта в S3.
                context=_sentence(anon, m.start(), m.end()),
            )
            pieces.append(anon[pos : m.end()])
            pieces.append(f"{MARK_OPEN}{fid}{MARK_CLOSE}")
            pos = m.end()
        pieces.append(anon[pos:])
        out_parts.append("".join(pieces))
    return facts, "\n".join(out_parts)


FACT_TOKEN_RE = re.compile(r"\{(F-\d+)\}")

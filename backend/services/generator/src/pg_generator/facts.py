"""Реестр фактов.

Числа, даты и проценты извлекаются кодом и получают id, на которые ссылается LLM.
"""

import re

from pg_core.models import Fact, SourceRef
from pg_core.numbers import find_numbers, parse_value

from .ingest import Block

MARK_OPEN, MARK_CLOSE = "⟦", "⟧"


def _sentence(text: str, start: int, end: int) -> str:
    """Предложение доклада вокруг найденного числа — контекст факта."""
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
# Ссылка, записанная моделью не по правилу: в скобках разметки источника
# («⟦F-13⟧»), квадратных или двойных скобках, без скобок, с пробелами или
# другим тире. Такая запись проходила на слайд как текст вместо числа.
_LOOSE_REF_RE = re.compile(
    r"(?:(?:⟦|\[|\{+)[\s\u00a0]*)?(?<![A-Za-zА-ЯЁа-яё])F[\s\u00a0]*[-\u2010\u2011\u2013\u2014]"
    r"[\s\u00a0]*(\d+)(?:[\s\u00a0]*(?:⟧|\]|\}+))?"
)
_MARK_RE = re.compile(rf"{MARK_OPEN}F-\d+{MARK_CLOSE}")


def normalize_refs(text: str) -> str:
    """Любая запись ссылки на факт → «{F-n}»."""
    return _LOOSE_REF_RE.sub(r"{F-\1}", text)


def strip_marks(text: str) -> str:
    """Текст источника без меток «⟦F-n⟧»: метки — не содержание доклада."""
    return _MARK_RE.sub("", text)

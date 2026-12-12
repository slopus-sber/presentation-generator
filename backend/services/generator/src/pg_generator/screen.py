"""Абзацы, которые LLM отказывается обрабатывать.

GigaChat отклоняет весь запрос, если в нём есть хотя бы одна фраза на
закрытую для него тему (на реальных докладах — упоминания новых регионов,
Крыма). Из-за одной фразы пользователь не получал презентацию совсем.
Перед генерацией проверяем текст короткой пробой; при отказе бисекцией
находим блоки-причины и убираем только их.
"""

import asyncio
import logging

from .ingest import Block
from .llm import LLMProvider

log = logging.getLogger(__name__)

# Раундов поиска: после удаления найденных блоков текст проверяется снова.
_MAX_ROUNDS = 3
# Больше блоков не убираем: если отказ вызывает пол-доклада, честнее
# сообщить об этом, чем делать презентацию из обрывков.
_MAX_SHARE = 0.2


async def _find(llm: LLMProvider, texts: list[str], lo: int, hi: int) -> set[int]:
    """Номера блоков из [lo, hi), без которых отрезок проходит фильтр.

    Отрезок заведомо отклонён. Если обе половины проходят по отдельности,
    причина — фраза на стыке блоков: убираем оба соседних.
    """
    if hi - lo == 1:
        return {lo}
    mid = (lo + hi) // 2
    left, right = await asyncio.gather(
        llm.blocked("\n".join(texts[lo:mid])),
        llm.blocked("\n".join(texts[mid:hi])),
    )
    if not (left or right):
        return {mid - 1, mid}
    parts = await asyncio.gather(
        *(
            _find(llm, texts, a, b)
            for a, b, bad in ((lo, mid, left), (mid, hi, right))
            if bad
        )
    )
    return set().union(*parts)


async def drop_blocked(
    llm: LLMProvider, blocks: list[tuple[Block, str]]
) -> tuple[list[tuple[Block, str]], list[str]]:
    """Блоки, которые модель согласна обработать, и обезличенный текст убранных.

    blocks — пары (исходный блок, обезличенный текст); проверяется
    обезличенный текст: именно он уходит в LLM. Если найти причину отказа
    не удалось, блоки возвращаются как есть: отказ придёт при генерации.
    """
    kept = list(blocks)
    dropped: list[str] = []
    for round_ in range(_MAX_ROUNDS + 1):
        texts = [anon for _, anon in kept]
        if not texts or not await llm.blocked("\n".join(texts)):
            return kept, dropped
        if round_ == _MAX_ROUNDS:
            break
        bad = await _find(llm, texts, 0, len(texts))
        if len(dropped) + len(bad) > len(blocks) * _MAX_SHARE:
            break
        log.info("Фильтр LLM: убираем блоков %s", len(bad))
        dropped += [kept[i][1] for i in sorted(bad)]
        kept = [b for i, b in enumerate(kept) if i not in bad]
    return list(blocks), []

"""Индекс доклада для автопроверки цифр, дат и фамилий (см. factcheck.py).

Отдельный модуль без зависимостей от модели документа: индекс входит в
JobResult (models.py), а сверка (factcheck.py) сама зависит от models.
"""

from pydantic import BaseModel, Field

INDEX_VERSION = 1


class SourceNumber(BaseModel):
    """Число из доклада: значение без знака с учётом «тыс.», «млн»."""

    value: float
    percent: bool = False
    raw: str
    quote: str


class SourceDate(BaseModel):
    """Дата из доклада с точностью до дня."""

    day: int
    month: int
    year: int | None = None
    raw: str
    quote: str
    # Годы, названные в том же абзаце: подтверждают год, дописанный на слайде.
    years: list[int] = Field(default_factory=list)


class MonthMention(BaseModel):
    """Месяц, названный в докладе без числа: «в мае», «во второй половине марта»."""

    month: int
    quote: str


class SourceIndex(BaseModel):
    """Что есть в докладе: числа, даты, слова и фамилии с цитатами для отчёта."""

    version: int = INDEX_VERSION
    # False — презентация по теме, без доклада: сверить не с чем.
    has_report: bool = True
    numbers: list[SourceNumber] = Field(default_factory=list)
    dates: list[SourceDate] = Field(default_factory=list)
    months: list[MonthMention] = Field(default_factory=list)
    # Все словоформы доклада (строчными, «ё» как «е»), по алфавиту.
    words: list[str] = Field(default_factory=list)
    # Словоформы, хоть раз написанные с заглавной буквы, по алфавиту.
    names: list[str] = Field(default_factory=list)
    # Словоформы, хоть раз написанные со строчной: обычные слова, а не фамилии.
    common: list[str] = Field(default_factory=list)

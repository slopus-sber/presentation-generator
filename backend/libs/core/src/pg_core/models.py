"""Модель документа презентации и контракты сообщений между сервисами api и generator."""

import uuid
from typing import Annotated, Literal

from pydantic import BaseModel, Field

# Версия контракта сообщений очереди. Меняется при несовместимых правках моделей ниже.
CONTRACT_VERSION = 3

SlideKind = Literal[
    "title",
    "section",
    "bullets",
    "kpi",
    "statement",
    "closing",
    # Визуальные слайды: схемы и диаграммы из фигур и нативных диаграмм PowerPoint.
    "chart",  # столбчатая диаграмма: items[].value — число, items[].text — подпись категории
    "progress",  # доли: полосы прогресса, items[].value — процент, items[].text — что измерено
    "compare",  # было → стало: ровно два пункта, крупные цифры и стрелка между ними
    "timeline",  # шкала времени: items[].value — дата или период, items[].text — событие
    "process",  # схема этапов со стрелками: items[].value — название этапа, items[].text — описание
    "cards",  # сетка смысловых блоков: items[].value — заголовок блока, items[].text — описание
    "focus",  # одна главная цифра (первый пункт) и 2–4 пояснения к ней (остальные пункты)
]
DeckMode = Literal["grounded", "topic"]
RunKind = Literal["generate", "edit", "export"]
RunStatus = Literal["queued", "running", "done", "error"]

# Этапы генерации в порядке выполнения; индекс этапа уходит в событие прогресса.
# В режиме «по теме» цифры из источника не ищутся: третий этап называется иначе.
TOPIC_STAGES_THIRD = "Продумываем структуру"
STAGES: list[str] = [
    "Читаем материалы",
    "Скрываем персональные данные",
    "Находим цифры и даты",
    "Составляем слайды",
    "Проверяем слайды",
    "Готовим редактор",
]


def new_id() -> str:
    return uuid.uuid4().hex[:12]


class SourceRef(BaseModel):
    """Где в исходнике находится фрагмент."""

    source: str  # имя файла или «Текст запроса»
    block: int  # номер абзаца/блока внутри источника, с 1


class Fact(BaseModel):
    """Число, дата или процент, извлечённые из источника кодом."""

    id: str  # F-12
    raw: str  # как записано в источнике: «1 742 000», «78,4 %»
    value: float | None = None
    ref: SourceRef
    context: str  # предложение вокруг числа (с восстановленными ПДн)


class Segment(BaseModel):
    """Фрагмент текста: обычный текст или ссылка на факт из источника."""

    text: str
    fact: str | None = None


class Item(BaseModel):
    """Пункт слайда. value — крупная цифра, дата или заголовок блока (смысл зависит от вида слайда), text — подпись."""

    id: str = Field(default_factory=new_id)
    text: list[Segment] = Field(default_factory=list)
    value: list[Segment] = Field(default_factory=list)


class Slide(BaseModel):
    id: str = Field(default_factory=new_id)
    kind: SlideKind
    title: list[Segment]
    subtitle: list[Segment] = Field(default_factory=list)
    items: list[Item] = Field(default_factory=list)
    notes: str = ""


class Deck(BaseModel):
    schema_version: int = 2
    title: str
    mode: DeckMode = "grounded"
    slides: list[Slide]
    facts: dict[str, Fact] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)
    pii_hidden: int = 0  # сколько ФИО и контактов скрыто перед отправкой в LLM


# --- Операции над документом (применяются в core.ops и зеркально на фронтенде) ---


class UpdateSlide(BaseModel):
    type: Literal["update_slide"] = "update_slide"
    slide: Slide


class InsertSlide(BaseModel):
    type: Literal["insert_slide"] = "insert_slide"
    index: int
    slide: Slide


class DeleteSlide(BaseModel):
    type: Literal["delete_slide"] = "delete_slide"
    id: str


class MoveSlide(BaseModel):
    type: Literal["move_slide"] = "move_slide"
    id: str
    index: int


class SetTitle(BaseModel):
    type: Literal["set_title"] = "set_title"
    title: str


class ReplaceSlides(BaseModel):
    """Замена всех слайдов: так применяются правки, сделанные через чат."""

    type: Literal["replace_slides"] = "replace_slides"
    slides: list[Slide]
    facts: dict[str, Fact] = Field(default_factory=dict)  # факты, на которые ссылаются новые слайды


Op = Annotated[UpdateSlide | InsertSlide | DeleteSlide | MoveSlide | SetTitle | ReplaceSlides, Field(discriminator="type")]


class OpEnvelope(BaseModel):
    op: Op


# --- Задания api → generator ---


class SourceFile(BaseModel):
    key: str  # ключ объекта в S3
    name: str  # исходное имя файла


# Короче этого (и без файлов) текст задания считается темой, а не докладом.
TOPIC_MAX_CHARS = 600


class GenerateJob(BaseModel):
    kind: Literal["generate"] = "generate"
    contract_version: int = CONTRACT_VERSION
    run_id: str
    project_id: str
    prompt: str
    sources: list[SourceFile] = Field(default_factory=list)
    slides: int = 10
    speaker: str = ""  # идёт на титул напрямую и никогда не уходит в LLM
    topic: bool = False  # режим «по теме», даже если текст задания длиннее TOPIC_MAX_CHARS (повтор с уточнением)


class EditJob(BaseModel):
    kind: Literal["edit"] = "edit"
    contract_version: int = CONTRACT_VERSION
    run_id: str
    project_id: str
    instruction: str
    deck: Deck
    revision: int
    focus_slide: int | None = None  # номер слайда (с 1), открытого у пользователя в редакторе


class ExportJob(BaseModel):
    kind: Literal["export"] = "export"
    contract_version: int = CONTRACT_VERSION
    run_id: str
    project_id: str
    deck: Deck
    revision: int
    speaker: str = ""


Job = Annotated[GenerateJob | EditJob | ExportJob, Field(discriminator="kind")]


class JobEnvelope(BaseModel):
    job: Job


class JobResult(BaseModel):
    """Сообщение generator → api: итог задания. Пишет в БД только api."""

    contract_version: int = CONTRACT_VERSION
    kind: RunKind
    run_id: str
    project_id: str
    ok: bool
    error: str | None = None
    deck: Deck | None = None  # generate: новый документ; edit: документ после правки
    reply: str = ""  # ответ ассистента в чат
    revision: int | None = None  # edit/export: ревизия, к которой относится результат
    export_key: str | None = None  # export: ключ PPTX в S3


class RunEvent(BaseModel):
    """Событие прогресса generator → браузер (через Redis pub/sub и WebSocket api)."""

    t: Literal["run"] = "run"
    run_id: str
    kind: RunKind
    stage: int = 0
    stages: list[str] = Field(default_factory=lambda: list(STAGES))
    message: str = ""
    status: RunStatus = "running"

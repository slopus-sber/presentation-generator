"""Модель документа презентации и контракты сообщений между api и generator."""

import uuid
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from .source_index import SourceIndex

# Версия контракта сообщений очереди. Меняется при несовместимых правках моделей ниже.
CONTRACT_VERSION = 7

SlideKind = Literal[
    "title",
    "section",
    "bullets",
    "kpi",
    "statement",
    "closing",
    # Связный текст в двух-трёх колонках: value — подзаголовок, text — абзац.
    "columns",
    # Визуальные слайды: схемы и диаграммы из фигур и нативных диаграмм
    # PowerPoint (что лежит в items[].value и text — см. slide-kinds.md).
    # Столбчатая диаграмма: value — число, text — подпись категории.
    "chart",
    # Круговая диаграмма: части одного целого, value — доля или часть,
    # text — подпись части.
    "pie",
    # Доли полосами прогресса: value — процент, text — что измерено.
    "progress",
    # Было → стало: ровно два пункта, крупные цифры и стрелка между ними.
    "compare",
    # Шкала времени: value — дата или период, text — событие.
    "timeline",
    # Схема этапов со стрелками: value — название этапа, text — описание.
    "process",
    # Сетка смысловых блоков: value — заголовок блока, text — описание.
    "cards",
    # Одна главная цифра (первый пункт) и пояснения к ней (остальные).
    "focus",
    # Таблица: первый пункт — шапка, остальные — строки; value — первый
    # столбец, cells — остальные столбцы.
    "table",
    # Линейный график динамики: value — число, text — период.
    "line",
    # Пункты с галочками: value — заголовок пункта, text — пояснение.
    "checklist",
    # Пункты со стрелками-шевронами: value — заголовок, text — пояснение.
    "chevrons",
    # Блоки с цифрами и блок пояснений: пункты с числом в value — цифры,
    # пункты без числа — пояснения.
    "blocks",
    # Диаграмма и выводы рядом: пункты с числом — столбцы, без числа — выводы.
    "insights",
    # Цитата на заливке: text — цитата, value — автор или источник.
    "quote",
]
DeckMode = Literal["grounded", "topic"]
RunKind = Literal["generate", "edit", "export"]
ExportFormat = Literal["pptx", "pdf", "docx"]
RunStatus = Literal["queued", "running", "done", "error"]

# Этапы генерации в порядке выполнения; индекс этапа уходит в событие прогресса.
# В режиме «по теме» цифры из источника не ищутся: третий этап называется иначе.
TOPIC_STAGES_THIRD = "Продумываем структуру"
STAGES: list[str] = [
    "Читаем материалы",
    "Разбираем содержание",
    "Продумываем структуру",
    "Составляем слайды",
    "Проверяем слайды",
    "Открываем редактор",
]


def new_id() -> str:
    """Короткий случайный id слайда или пункта."""
    return uuid.uuid4().hex[:12]


class SourceRef(BaseModel):
    """Где в исходнике находится фрагмент."""

    # Имя файла или «Текст запроса»
    source: str
    # Номер абзаца/блока внутри источника, с 1.
    block: int


class Fact(BaseModel):
    """Число, дата или процент, извлечённые из источника кодом."""

    # F-12.
    id: str
    # Как записано в источнике: «1 742 000», «78,4 %»
    raw: str
    value: float | None = None
    ref: SourceRef
    # Предложение вокруг числа (с восстановленными ПДн)
    context: str


class Segment(BaseModel):
    """Фрагмент текста: обычный текст или ссылка на факт из источника."""

    text: str
    fact: str | None = None


class Item(BaseModel):
    """Пункт слайда.

    value — крупная цифра, дата или заголовок блока (смысл зависит от вида
    слайда), text — подпись.
    """

    id: str = Field(default_factory=new_id)
    text: list[Segment] = Field(default_factory=list)
    value: list[Segment] = Field(default_factory=list)
    # Ячейки строки таблицы после первого столбца; у других видов пусто.
    cells: list[list[Segment]] = Field(default_factory=list)

    def parts(self) -> list[list[Segment]]:
        """Все текстовые поля пункта: значение, подпись и ячейки."""
        return [self.value, self.text, *self.cells]


_FAREWELL = "Спасибо за внимание! С удовольствием отвечу на ваши вопросы."


def _greeting(title: str) -> str:
    """Начало речи на титульном слайде: с темой, если она есть."""
    if title:
        return f"Добрый день! Тема моего выступления — «{title}»."
    return "Добрый день! Начнём наше выступление."


class Slide(BaseModel):
    """Слайд документа."""

    id: str = Field(default_factory=new_id)
    kind: SlideKind
    transition: Literal["none", "fade", "cover", "wipe"] = "none"
    title: list[Segment]
    subtitle: list[Segment] = Field(default_factory=list)
    items: list[Item] = Field(default_factory=list)
    notes: str = ""

    def speaker_notes(self) -> str:
        """Текст для заметок и речи, включая старые слайды без заметок."""
        if self.notes.strip():
            return self.notes
        title = " ".join("".join(part.text for part in self.title).split())
        if self.kind == "title":
            return _greeting(title)
        thanks = title.casefold().rstrip(".!") == "спасибо за внимание"
        closing = self.kind == "closing" or thanks
        return _FAREWELL if closing else ""


class Deck(BaseModel):
    """Документ презентации: слайды и факты, на которые они ссылаются."""

    schema_version: int = 2
    title: str
    mode: DeckMode = "grounded"
    slides: list[Slide]
    facts: dict[str, Fact] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)
    # Сколько ФИО и контактов скрыто перед отправкой в LLM.
    pii_hidden: int = 0


# --- Операции над документом (применяются в core.ops и зеркально на фронтенде) ---


class UpdateSlide(BaseModel):
    """Замена слайда по id."""

    type: Literal["update_slide"] = "update_slide"
    slide: Slide


class InsertSlide(BaseModel):
    """Вставка слайда в позицию index."""

    type: Literal["insert_slide"] = "insert_slide"
    index: int
    slide: Slide


class DeleteSlide(BaseModel):
    """Удаление слайда."""

    type: Literal["delete_slide"] = "delete_slide"
    id: str


class MoveSlide(BaseModel):
    """Перенос слайда в позицию index."""

    type: Literal["move_slide"] = "move_slide"
    id: str
    index: int


class SetTitle(BaseModel):
    """Новое название презентации."""

    type: Literal["set_title"] = "set_title"
    title: str


class ReplaceSlides(BaseModel):
    """Замена всех слайдов: так применяются правки, сделанные через чат."""

    type: Literal["replace_slides"] = "replace_slides"
    slides: list[Slide]
    # Факты, на которые ссылаются новые слайды.
    facts: dict[str, Fact] = Field(default_factory=dict)


Op = Annotated[
    UpdateSlide | InsertSlide | DeleteSlide | MoveSlide | SetTitle | ReplaceSlides,
    Field(discriminator="type"),
]


class OpEnvelope(BaseModel):
    """Обёртка для разбора операции по полю type."""

    op: Op


# --- Задания api → generator ---


class SourceFile(BaseModel):
    """Исходный файл проекта в хранилище."""

    # Ключ объекта в S3.
    key: str
    # Исходное имя файла.
    name: str


# Короче этого (и без файлов) текст задания считается темой, а не докладом.
TOPIC_MAX_CHARS = 600


class GenerateJob(BaseModel):
    """Задание на генерацию презентации."""

    kind: Literal["generate"] = "generate"
    contract_version: int = CONTRACT_VERSION
    run_id: str
    project_id: str
    prompt: str
    sources: list[SourceFile] = Field(default_factory=list)
    # Сколько слайдов вместе с титульным и финальным; 0 — «Авто»: выбирает модель.
    slides: int = 0
    # Идёт на титул напрямую и никогда не уходит в LLM.
    speaker: str = ""
    # Режим «по теме», даже если текст задания длиннее TOPIC_MAX_CHARS
    # (повтор с уточнением).
    topic: bool = False


# Что выделено на слайде: весь слайд, заголовок, подзаголовок или пункт.
TargetPart = Literal["slide", "title", "subtitle", "item"]


class Target(BaseModel):
    """Элемент слайда, выделенный пользователем мышью для просьбы в чате."""

    slide_id: str = Field(min_length=1, max_length=64)
    part: TargetPart = "slide"
    # Только для part == "item".
    item_id: str | None = Field(default=None, max_length=64)


class EditJob(BaseModel):
    """Задание на правку презентации словами."""

    kind: Literal["edit"] = "edit"
    contract_version: int = CONTRACT_VERSION
    run_id: str
    project_id: str
    instruction: str
    deck: Deck
    revision: int
    focus_slide: int | None = (
        # Номер слайда (с 1), открытого у пользователя в редакторе.
        None
    )
    # Выделенные элементы: просьба относится к ним.
    targets: list[Target] = Field(default_factory=list)


class ExportJob(BaseModel):
    """Задание на сборку PPTX."""

    kind: Literal["export"] = "export"
    contract_version: int = CONTRACT_VERSION
    run_id: str
    project_id: str
    deck: Deck
    revision: int
    speaker: str = ""
    format: ExportFormat = "pptx"


Job = Annotated[GenerateJob | EditJob | ExportJob, Field(discriminator="kind")]


class JobEnvelope(BaseModel):
    """Обёртка для разбора задания по полю kind."""

    job: Job


class JobResult(BaseModel):
    """Сообщение generator → api: итог задания. Пишет в БД только api."""

    contract_version: int = CONTRACT_VERSION
    kind: RunKind
    run_id: str
    project_id: str
    ok: bool
    error: str | None = None
    # Generate: новый документ; edit: документ после правки.
    deck: Deck | None = None
    # Ответ ассистента в чат.
    reply: str = ""
    # Edit/export: ревизия, к которой относится результат.
    revision: int | None = None
    # Export: ключ файла в S3.
    export_key: str | None = None
    # Export: формат файла по export_key.
    export_format: ExportFormat | None = None
    # Generate: что есть в докладе — для автопроверки цифр, дат и фамилий.
    # Хранит только api, в LLM и клиенту не уходит. Поле необязательное:
    # api и generator разных версий понимают друг друга.
    check_index: SourceIndex | None = None


class DraftDeck(BaseModel):
    """Черновик презентации, пока модель пишет ответ: слайды по мере готовности.

    Только для показа: цифры уже подставлены из источника, но не проверены.
    Итоговый документ приходит отдельно, после проверки.
    """

    # Название; пустое — модель его ещё не написала.
    title: str = ""
    # Докладчик для титульного слайда.
    speaker: str = ""
    # Содержательные слайды; последний может быть недописан.
    slides: list[Slide] = Field(default_factory=list)
    # Модель пишет ещё один слайд, вид которого пока неизвестен.
    writing: bool = False
    # Модель дописала ответ: все слайды и название окончательны (до проверки).
    complete: bool = False
    # Сколько содержательных слайдов просили.
    total: int = 0


class RunEvent(BaseModel):
    """Событие прогресса generator → браузер (через Redis pub/sub и WebSocket api)."""

    t: Literal["run"] = "run"
    run_id: str
    kind: RunKind
    stage: int = 0
    stages: list[str] = Field(default_factory=lambda: list(STAGES))
    message: str = ""
    status: RunStatus = "running"
    # Генерация: черновик слайдов, пока модель пишет ответ.
    draft: DraftDeck | None = None

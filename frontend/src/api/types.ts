// Copyright (c) 2026 SLOPUS Team
// Типы повторяют pg_core.models и ответы pg_api.

export type Segment = { text: string; fact?: string | null }
// cells — ячейки строки таблицы после первого столбца; у других видов их нет
export type Item = { id: string; text: Segment[]; value: Segment[]; cells?: Segment[][] }
export type SlideKind =
  | 'title'
  | 'section'
  | 'bullets'
  | 'kpi'
  | 'statement'
  | 'closing'
  | 'chart'
  | 'pie'
  | 'progress'
  | 'compare'
  | 'timeline'
  | 'process'
  | 'cards'
  | 'focus'
  | 'columns'
  | 'table'
  | 'line'
  | 'checklist'
  | 'chevrons'
  | 'blocks'
  | 'insights'
  | 'quote'
export type Transition = 'none' | 'fade' | 'cover' | 'wipe'
export type Slide = { id: string; kind: SlideKind; title: Segment[]; subtitle: Segment[]; items: Item[]; notes: string; transition?: Transition }
// Элемент слайда, выделенный мышью для просьбы ассистенту (pg_core.models.Target)
export type TargetPart = 'slide' | 'title' | 'subtitle' | 'item'
export type Target = { slide_id: string; part: TargetPart; item_id?: string | null }
export type Fact = { id: string; raw: string; value: number | null; ref: { source: string; block: number }; context: string }
export type Deck = {
  schema_version: number
  title: string
  mode: 'grounded' | 'topic'
  slides: Slide[]
  facts: Record<string, Fact>
  warnings: string[]
  pii_hidden: number
}

export type Op =
  | { type: 'update_slide'; slide: Slide }
  | { type: 'insert_slide'; index: number; slide: Slide }
  | { type: 'delete_slide'; id: string }
  | { type: 'move_slide'; id: string; index: number }
  | { type: 'set_title'; title: string }
  | { type: 'replace_slides'; slides: Slide[]; facts?: Record<string, Fact> }

// Совместный доступ: режим ссылки задаёт владелец, роль посетителя из него вытекает.
export type AccessMode = 'private' | 'view' | 'edit'
export type Role = 'owner' | 'editor' | 'viewer'

export type ProjectBrief = {
  id: string
  title: string
  status: 'generating' | 'ready' | 'error'
  slide_count: number
  created_at: string
  updated_at: string
  cover?: Slide
  role?: Role
  access?: AccessMode
}

export type Sharing = { role: Role; access: AccessMode; share_token?: string | null | undefined }

// Кто сейчас в редакторе (одна запись — одна вкладка)
export type PresenceUser = { conn: string; principal: string; name: string; role: Role }

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  meta: { files?: string[]; error?: boolean; slides?: number; speaker?: string; revision?: number; targets?: string[] }
  created_at: string
}

// Черновик слайдов, пока модель пишет ответ (pg_core.models.DraftDeck): только для показа.
export type DraftDeck = {
  title: string
  speaker: string
  slides: Slide[]
  // Модель пишет ещё один слайд, вид которого пока неизвестен.
  writing: boolean
  // Модель дописала ответ: слайды и название окончательны (до проверки).
  complete: boolean
  // Сколько содержательных слайдов просили.
  total: number
}

export type RunInfo = {
  run_id: string
  kind: 'generate' | 'edit' | 'export'
  status: 'queued' | 'running' | 'done' | 'error'
  stage: number
  stages?: string[]
  message: string
  draft?: DraftDeck | null
}

// Отчёт проверки цифр, дат и фамилий по докладу (pg_core.factcheck.CheckReport).
export type CheckEntry = {
  slide_id: string
  slide: number
  item_id: string | null
  part: 'title' | 'subtitle' | 'value' | 'text' | 'cell'
  cell: number | null
  // Место значения в тексте поля, в символах.
  start: number
  end: number
  kind: 'number' | 'date' | 'name'
  text: string
  ok: boolean
  // Что нашлось в докладе — для сотрудника.
  note: string
  // Фрагмент доклада, подтверждающий значение или относящийся к нему.
  quote: string
}

export type CheckReport = {
  revision: number
  // false — презентация по теме, без доклада: сверить не с чем.
  has_report: boolean
  entries: CheckEntry[]
}

export type Project = ProjectBrief & Sharing & {
  deck: Deck | null
  revision: number
  // null — проверять не по чему (презентация создана до появления проверки).
  check: CheckReport | null
  messages: ChatMessage[]
  sources: { id: string; name: string; size: number }[]
  active_run: RunInfo | null
}

export type ExportFormat = 'pptx' | 'pdf' | 'docx'
// Что сейчас собирается: файл для скачивания или PPTX для Яндекс Диска
export type ExportTarget = ExportFormat | 'disk'
export type YandexStatus = { available: boolean; connected: boolean; login: string }

export type User = { id: string; email: string | null; name: string }

// События WebSocket канала проекта
export type ServerEvent =
  | { t: 'ack'; cid: string; revision: number }
  | { t: 'reject'; cid?: string; error: string; revision?: number; deck?: Deck | null }
  | { t: 'ops'; revision: number; ops: Op[]; author: 'user' | 'assistant'; cid?: string; by?: string }
  | { t: 'hello'; conn: string; principal: string; role: Role }
  | { t: 'presence'; users: PresenceUser[] }
  | { t: 'access'; role: Role | null; access: AccessMode }
  | ({ t: 'run' } & RunInfo)
  | { t: 'message'; message: ChatMessage }
  | { t: 'deck'; revision: number; deck: Deck; project: ProjectBrief; check?: CheckReport | null }
  | { t: 'check'; report: CheckReport }
  | { t: 'export'; ok: boolean; export_id?: string; error?: string; format?: ExportFormat | null }
  | { t: 'disk'; ok: boolean; name?: string; url?: string; folder_url?: string; error?: string; reconnect?: boolean }
  | { t: 'pong' }
  | { t: 'cursor'; conn: string; principal: string; name: string; slide: string | null; x: number | null; y: number | null; field: number | null; sel: [number, number] | null }

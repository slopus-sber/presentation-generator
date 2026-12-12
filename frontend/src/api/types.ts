// Типы повторяют pg_core.models и ответы pg_api.

export type Segment = { text: string; fact?: string | null }
export type Item = { id: string; text: Segment[]; value: Segment[] }
export type SlideKind =
  | 'title'
  | 'section'
  | 'bullets'
  | 'kpi'
  | 'statement'
  | 'closing'
  | 'chart'
  | 'progress'
  | 'compare'
  | 'timeline'
  | 'process'
  | 'cards'
  | 'focus'
export type Slide = { id: string; kind: SlideKind; title: Segment[]; subtitle: Segment[]; items: Item[]; notes: string }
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

export type ProjectBrief = {
  id: string
  title: string
  status: 'generating' | 'ready' | 'error'
  slide_count: number
  created_at: string
  updated_at: string
  cover?: Slide
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  meta: { files?: string[]; error?: boolean; slides?: number; speaker?: string; revision?: number }
  created_at: string
}

export type RunInfo = {
  run_id: string
  kind: 'generate' | 'edit' | 'export'
  status: 'queued' | 'running' | 'done' | 'error'
  stage: number
  stages?: string[]
  message: string
}

export type Project = ProjectBrief & {
  deck: Deck | null
  revision: number
  messages: ChatMessage[]
  sources: { id: string; name: string; size: number }[]
  active_run: RunInfo | null
}

export type User = { id: string; email: string; name: string }

// События WebSocket канала проекта
export type ServerEvent =
  | { t: 'ack'; cid: string; revision: number }
  | { t: 'reject'; cid?: string; error: string; revision?: number; deck?: Deck | null }
  | { t: 'ops'; revision: number; ops: Op[]; author: 'user' | 'assistant'; cid?: string }
  | ({ t: 'run' } & RunInfo)
  | { t: 'message'; message: ChatMessage }
  | { t: 'deck'; revision: number; deck: Deck; project: ProjectBrief }
  | { t: 'export'; ok: boolean; export_id?: string; error?: string }
  | { t: 'pong' }

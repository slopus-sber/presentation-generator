// Copyright (c) 2026 SLOPUS Team
import type { ChatMessage, CheckReport, Deck, ExportTarget, Op, PresenceUser, Project, RunInfo, Segment, Sharing, Slide } from '../api/types'
import type { SocketStatus } from '../api/socket'
import { applyOp, inverseOp, unreachable } from '../lib/ops'
import { reducePeople } from './editor-people'

// Состояние редактора: документ с ревизией сервера, неподтверждённые правки, стеки отмены и повтора,
// чат и текущий запуск генерации или правки. Правки применяются локально сразу и уходят по WebSocket.
// Проект могут открыть несколько человек (доступ по ссылке): их правки приходят событием ops, список
// присутствующих — событием presence, смена прав владельцем — событием access.

interface Step { ops: Op[]; inverse: Op[]; label: string }
interface Pending { cid: string; ops: Op[] }
export interface NoticeLink { href: string; label: string; external?: boolean }

// Сколько шагов помнит отмена.
const UNDO_LIMIT = 100

export interface EditorState {
  project: Project | null
  deck: Deck | null
  revision: number
  pending: Pending[]
  undo: Step[]
  redo: Step[]
  messages: ChatMessage[]
  run: RunInfo | null
  socket: SocketStatus
  error: string | null
  // код HTTP ошибки загрузки: 404 — проекта нет, остальное — временный сбой
  errorStatus: number | null
  notice: string | null
  // Ссылка в уведомлении, например «Открыть на Диске».
  noticeLink: NoticeLink | null
  // Что сейчас собирается.
  exporting: ExportTarget | null
  // Последняя правка ассистента — к ней переходит редактор.
  // before — документ до правки: по нему редактор показывает, что изменилось.
  aiChange: { slideId: string | null; at: number; before: Deck } | null
  // Это соединение — чтобы не показывать себя среди соавторов.
  me: { conn: string; principal: string } | null
  presence: PresenceUser[]
  // Владелец закрыл доступ, пока проект был открыт.
  revoked: boolean
  // Проверка цифр, дат и фамилий по докладу для последней ревизии сервера.
  check: CheckReport | null
}

export type Action =
  | { type: 'loaded'; project: Project }
  | { type: 'local'; ops: Op[]; cid: string; label: string; history: 'push' | 'undo' | 'redo' }
  | { type: 'ack'; cid: string; revision: number }
  | { type: 'remote'; ops: Op[]; revision: number; author: 'user' | 'assistant' }
  | { type: 'reset'; deck: Deck; revision: number; notice: string; cid: string }
  | { type: 'dropPending'; cid: string }
  | { type: 'deck'; deck: Deck; revision: number }
  | { type: 'message'; message: ChatMessage }
  | { type: 'run'; run: RunInfo | null }
  | { type: 'socket'; status: SocketStatus }
  | { type: 'error'; error: string | null; status?: number }
  | { type: 'notice'; notice: string | null; link?: NoticeLink | undefined }
  | { type: 'exporting'; value: ExportTarget | null }
  | { type: 'me'; conn: string; principal: string }
  | { type: 'presence'; users: PresenceUser[] }
  | { type: 'sharing'; sharing: Sharing }
  | { type: 'revoked' }
  | { type: 'check'; report: CheckReport | null }

export const initial: EditorState = {
  project: null,
  deck: null,
  revision: 0,
  pending: [],
  undo: [],
  redo: [],
  messages: [],
  run: null,
  socket: 'connecting',
  error: null,
  errorStatus: null,
  notice: null,
  noticeLink: null,
  exporting: null,
  aiChange: null,
  me: null,
  presence: [],
  revoked: false,
  check: null,
}

function replay(deck: Deck, pending: Pending[]): Deck {
  for (const p of pending) {
    deck = applyAll(deck, p.ops).deck
  }
  return deck
}

function applyAll(deck: Deck, ops: Op[]): { deck: Deck; inverse: Op[] } {
  const inverse: Op[] = []
  for (const op of ops) {
    inverse.unshift(inverseOp(deck, op))
    deck = applyOp(deck, op)
  }
  return { deck, inverse }
}

const segText = (segs: Segment[]) => segs.map(x => x.text).join('')

/** Содержимое слайда для сравнения: только видимый текст и вид, без служебных полей. */
function slideKey(s: Slide): string {
  const t = segText
  return JSON.stringify([s.kind, t(s.title), t(s.subtitle), s.items.map(it => [t(it.value), t(it.text)]), s.notes, s.transition ?? 'none'])
}

/** Запуск, если он ещё идёт: не завершён и не упал. */
function activeRun(run: RunInfo | null): RunInfo | null {
  if (run?.status === 'done' || run?.status === 'error') {
    return null
  }
  return run
}

/** Новый шаг отмены; самые старые забываются. */
const pushUndo = (undo: Step[], step: Step) => [...undo.slice(1 - UNDO_LIMIT), step]

/** Отказ сервера понятными словами: без технических id слайдов. */
export function rejectNotice(error: string): string {
  if (/Слайд \w+ не найден/u.test(error)) {
    return 'Правка не сохранилась: слайд уже удалил другой участник. Показываем актуальную версию.'
  }
  if (error.includes('уже есть')) {
    return 'Правка уже сохранена. Показываем актуальную версию.'
  }
  // Текст сервера не показываем: он для разработчиков, а не для пользователя.
  return 'Правка не сохранилась. Показываем последнюю сохранённую версию.'
}

function onLoaded(s: EditorState, a: Extract<Action, { type: 'loaded' }>): EditorState {
  const p = a.project
  // Неподтверждённые правки накладываем поверх свежего документа и дошлём их заново.
  // Операции идемпотентны (см. lib/ops.ts), поэтому уже применённая сервером правка не задвоится.
  const deck = p.deck && replay(p.deck, s.pending)
  return { ...s, deck, project: p, revision: p.revision, messages: p.messages, run: activeRun(p.active_run), check: p.check, error: null, errorStatus: null }
}

function onLocal(s: EditorState, a: Extract<Action, { type: 'local' }>): EditorState {
  if (!s.deck) {
    return s
  }
  const { deck, inverse } = applyAll(s.deck, a.ops)
  const pending = [...s.pending, { cid: a.cid, ops: a.ops }]
  if (a.history === 'undo') {
    // отменённый шаг уходит в стек повтора
    const top = s.undo.at(-1)
    if (!top) {
      return { ...s, deck, pending }
    }
    return { ...s, deck, pending, undo: s.undo.slice(0, -1), redo: [...s.redo, { ops: top.ops, inverse: a.ops, label: top.label }] }
  }
  if (a.history === 'redo') {
    const top = s.redo.at(-1)
    if (!top) {
      return { ...s, deck, pending }
    }
    return { ...s, deck, pending, redo: s.redo.slice(0, -1), undo: [...s.undo, { inverse, ops: a.ops, label: top.label }] }
  }
  return { ...s, deck, pending, undo: pushUndo(s.undo, { inverse, ops: a.ops, label: a.label }), redo: [] }
}

function onRemote(s: EditorState, a: Extract<Action, { type: 'remote' }>): EditorState {
  if (!s.deck) {
    return s
  }
  const applied = applyAll(s.deck, a.ops)
  const { inverse } = applied
  // Замена всех слайдов стирает и неподтверждённые локальные правки. Сервер применит их после неё,
  // поэтому и здесь накладываем их заново — иначе редактор разойдётся с сервером.
  const replaced = s.pending.length > 0 && a.ops.some(op => op.type === 'replace_slides')
  let { deck } = applied
  if (replaced) {
    deck = replay(deck, s.pending)
  }
  // Правку ассистента можно отменить так же, как свою.
  if (a.author !== 'assistant') {
    return { ...s, deck, revision: Math.max(s.revision, a.revision) }
  }
  // Сравниваем без учёта порядка ключей и пустых полей: сервер сериализует слайды по-своему
  const before = new Map(s.deck.slides.map(x => [x.id, slideKey(x)]))
  const changed = deck.slides.find(x => before.get(x.id) !== slideKey(x))
  return {
    ...s,
    deck,
    revision: Math.max(s.revision, a.revision),
    undo: pushUndo(s.undo, { inverse, ops: a.ops, label: 'правка ассистента' }),
    redo: [],
    aiChange: { slideId: changed?.id ?? null, at: Date.now(), before: s.deck },
  }
}

function onReset(s: EditorState, a: Extract<Action, { type: 'reset' }>): EditorState {
  // Отклонённую правку выбрасываем, остальные неподтверждённые накладываем на версию сервера:
  // сервер мог применить их уже после отказа, и их собственные события ops мы пропускаем как свои.
  const pending = s.pending.filter(p => p.cid !== a.cid)
  return { ...s, pending, deck: replay(a.deck, pending), revision: a.revision, undo: [], redo: [], notice: a.notice, noticeLink: null }
}

type DeckActionType = 'loaded' | 'local' | 'ack' | 'remote' | 'reset' | 'dropPending' | 'deck'
type StatusActionType = 'run' | 'socket' | 'error' | 'notice' | 'exporting'
type DeckAction = Extract<Action, { type: DeckActionType }>
type StatusAction = Extract<Action, { type: StatusActionType }>
export type PeopleAction = Exclude<Action, DeckAction | StatusAction>

// Record требует перечислить каждый вид действия группы: новый вид не потеряется при разборе.
const DECK_TYPES: Record<DeckAction['type'], true> = { loaded: true, local: true, ack: true, remote: true, reset: true, dropPending: true, deck: true }
const STATUS_TYPES: Record<StatusAction['type'], true> = { run: true, socket: true, error: true, notice: true, exporting: true }
const isDeckAction = (a: Action): a is DeckAction => a.type in DECK_TYPES
const isStatusAction = (a: Action): a is StatusAction => a.type in STATUS_TYPES

// Документ и очередь неподтверждённых правок.
function reduceDeck(s: EditorState, a: DeckAction): EditorState {
  switch (a.type) {
    case 'loaded': {
      return onLoaded(s, a)
    }
    case 'local': {
      return onLocal(s, a)
    }
    case 'ack': {
      return { ...s, revision: Math.max(s.revision, a.revision), pending: s.pending.filter(p => p.cid !== a.cid) }
    }
    case 'remote': {
      return onRemote(s, a)
    }
    case 'reset': {
      return onReset(s, a)
    }
    case 'dropPending': {
      return { ...s, pending: s.pending.filter(p => p.cid !== a.cid) }
    }
    case 'deck': {
      return { ...s, deck: a.deck, revision: a.revision, pending: [], undo: [], redo: [] }
    }
    default: {
      return unreachable(a)
    }
  }
}

// Состояние связи, запуска и сообщения для пользователя.
function reduceStatus(s: EditorState, a: StatusAction): EditorState {
  switch (a.type) {
    case 'run': {
      return { ...s, run: a.run }
    }
    case 'socket': {
      return { ...s, socket: a.status }
    }
    case 'error': {
      return { ...s, error: a.error, errorStatus: a.status ?? null }
    }
    case 'notice': {
      return { ...s, notice: a.notice, noticeLink: a.link ?? null }
    }
    case 'exporting': {
      return { ...s, exporting: a.value }
    }
    default: {
      return unreachable(a)
    }
  }
}

export function reducer(s: EditorState, a: Action): EditorState {
  if (isDeckAction(a)) {
    return reduceDeck(s, a)
  }
  if (isStatusAction(a)) {
    return reduceStatus(s, a)
  }
  return reducePeople(s, a)
}

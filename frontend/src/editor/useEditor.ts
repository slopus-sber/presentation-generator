import { useCallback, useEffect, useLayoutEffect, useReducer, useRef } from 'react'
import { api } from '../api/http'
import { ProjectSocket, type SocketStatus } from '../api/socket'
import type { ChatMessage, Deck, Op, Project, RunInfo, ServerEvent } from '../api/types'
import { applyOp, inverseOp, newId } from '../lib/ops'

// Состояние редактора: документ с ревизией сервера, неподтверждённые правки, стеки отмены и повтора,
// чат и текущий запуск генерации или правки. Правки применяются локально сразу и уходят по WebSocket.

type Step = { ops: Op[]; inverse: Op[]; label: string }
type Pending = { cid: string; ops: Op[] }

export type EditorState = {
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
  notice: string | null
  exporting: boolean
  aiChange: { slideId: string | null; at: number } | null // последняя правка ассистента — к ней переходит редактор
}

type Action =
  | { type: 'loaded'; project: Project }
  | { type: 'local'; ops: Op[]; cid: string; label: string; history: 'push' | 'undo' | 'redo' }
  | { type: 'ack'; cid: string; revision: number }
  | { type: 'remote'; ops: Op[]; revision: number; author: 'user' | 'assistant' }
  | { type: 'reset'; deck: Deck; revision: number; notice: string; cid: string }
  | { type: 'deck'; deck: Deck; revision: number }
  | { type: 'message'; message: ChatMessage }
  | { type: 'run'; run: RunInfo | null }
  | { type: 'socket'; status: SocketStatus }
  | { type: 'error'; error: string | null }
  | { type: 'notice'; notice: string | null }
  | { type: 'exporting'; value: boolean }

const initial: EditorState = {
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
  notice: null,
  exporting: false,
  aiChange: null,
}

function applyAll(deck: Deck, ops: Op[]): { deck: Deck; inverse: Op[] } {
  const inverse: Op[] = []
  for (const op of ops) {
    inverse.unshift(inverseOp(deck, op))
    deck = applyOp(deck, op)
  }
  return { deck, inverse }
}

function reducer(s: EditorState, a: Action): EditorState {
  switch (a.type) {
    case 'loaded': {
      const p = a.project
      // Неподтверждённые правки накладываем поверх свежего документа и дошлём их заново.
      let deck = p.deck
      if (deck) for (const pend of s.pending) deck = applyAll(deck, pend.ops).deck
      const run = p.active_run && p.active_run.status !== 'done' && p.active_run.status !== 'error' ? p.active_run : null
      return { ...s, project: p, deck, revision: p.revision, messages: p.messages, run, error: null }
    }
    case 'local': {
      if (!s.deck) return s
      const { deck, inverse } = applyAll(s.deck, a.ops)
      const pending = [...s.pending, { cid: a.cid, ops: a.ops }]
      if (a.history === 'undo') {
        // отменённый шаг уходит в стек повтора
        const top = s.undo[s.undo.length - 1]
        return { ...s, deck, pending, undo: s.undo.slice(0, -1), redo: [...s.redo, { ops: top.ops, inverse: a.ops, label: top.label }] }
      }
      if (a.history === 'redo') {
        const top = s.redo[s.redo.length - 1]
        return { ...s, deck, pending, redo: s.redo.slice(0, -1), undo: [...s.undo, { ops: a.ops, inverse, label: top.label }] }
      }
      return { ...s, deck, pending, undo: [...s.undo.slice(-99), { ops: a.ops, inverse, label: a.label }], redo: [] }
    }
    case 'ack':
      return { ...s, revision: Math.max(s.revision, a.revision), pending: s.pending.filter((p) => p.cid !== a.cid) }
    case 'remote': {
      if (!s.deck) return s
      const applied = applyAll(s.deck, a.ops)
      const inverse = applied.inverse
      let deck = applied.deck
      // Замена всех слайдов стирает и неподтверждённые локальные правки. Сервер применит их после неё,
      // поэтому и здесь накладываем их заново — иначе редактор разойдётся с сервером.
      if (s.pending.length && a.ops.some((op) => op.type === 'replace_slides')) {
        for (const p of s.pending) deck = applyAll(deck, p.ops).deck
      }
      // Правку ассистента можно отменить так же, как свою.
      if (a.author !== 'assistant') return { ...s, deck, revision: Math.max(s.revision, a.revision) }
      const before = new Map(s.deck.slides.map((x) => [x.id, JSON.stringify(x)]))
      const changed = deck.slides.find((x) => before.get(x.id) !== JSON.stringify(x))
      return {
        ...s,
        deck,
        revision: Math.max(s.revision, a.revision),
        undo: [...s.undo.slice(-99), { ops: a.ops, inverse, label: 'правка ассистента' }],
        redo: [],
        aiChange: { slideId: changed?.id ?? null, at: Date.now() },
      }
    }
    case 'reset': {
      // Отклонена одна правка; отправленные после неё сервер применит и подтвердит — накладываем их заново.
      const pending = s.pending.filter((p) => p.cid !== a.cid)
      let deck = a.deck
      for (const p of pending) deck = applyAll(deck, p.ops).deck
      return { ...s, deck, revision: a.revision, pending, undo: [], redo: [], notice: a.notice }
    }
    case 'deck':
      return { ...s, deck: a.deck, revision: a.revision, pending: [], undo: [], redo: [] }
    case 'message':
      return s.messages.some((m) => m.id === a.message.id) ? s : { ...s, messages: [...s.messages, a.message] }
    case 'run':
      return { ...s, run: a.run }
    case 'socket':
      return { ...s, socket: a.status }
    case 'error':
      return { ...s, error: a.error }
    case 'notice':
      return { ...s, notice: a.notice }
    case 'exporting':
      return { ...s, exporting: a.value }
  }
}

export function useEditor(projectId: string) {
  const [state, dispatch] = useReducer(reducer, initial)
  const socket = useRef<ProjectSocket | null>(null)
  const stateRef = useRef(state)
  useLayoutEffect(() => {
    stateRef.current = state
  }, [state])
  const myCids = useRef(new Set<string>())
  const waitingExport = useRef(false)
  const runEvents = useRef(0) // сколько событий run пришло: send не перезапишет более свежее состояние

  const load = useCallback(async () => {
    try {
      const project = await api.project(projectId)
      dispatch({ type: 'loaded', project })
      // дослать правки, которые сервер не подтвердил до обрыва связи
      for (const p of stateRef.current.pending) socket.current?.sendOps(p.cid, project.revision, p.ops)
    } catch (e) {
      dispatch({ type: 'error', error: (e as Error).message })
    }
  }, [projectId])

  const download = useCallback((exportId: string) => {
    const a = document.createElement('a')
    a.href = api.exportUrl(exportId)
    a.download = ''
    document.body.append(a)
    a.click()
    a.remove()
  }, [])

  useEffect(() => {
    load()
    const onEvent = (e: ServerEvent) => {
      switch (e.t) {
        case 'ack':
          dispatch({ type: 'ack', cid: e.cid, revision: e.revision })
          break
        case 'reject':
          if (e.deck)
            dispatch({ type: 'reset', deck: e.deck, revision: e.revision ?? 0, cid: e.cid ?? '', notice: `Правка не сохранилась: ${e.error}. Показываем последнюю сохранённую версию.` })
          else {
            if (e.cid) dispatch({ type: 'ack', cid: e.cid, revision: stateRef.current.revision }) // не висеть в «Сохраняем…»
            dispatch({ type: 'notice', notice: e.error })
            load()
          }
          break
        case 'ops':
          if (e.cid && myCids.current.has(e.cid)) break // своя правка уже применена локально
          if (e.revision <= stateRef.current.revision) {
            // Рассылка пришла позже подтверждения более новой правки: применять поверх нельзя — перечитываем документ.
            load()
            break
          }
          dispatch({ type: 'remote', ops: e.ops, revision: e.revision, author: e.author })
          break
        case 'deck':
          dispatch({ type: 'deck', deck: e.deck, revision: e.revision })
          load()
          break
        case 'message':
          dispatch({ type: 'message', message: e.message })
          break
        case 'run':
          if (e.kind === 'export') {
            if (e.status === 'error') {
              waitingExport.current = false
              dispatch({ type: 'exporting', value: false })
            }
            break
          }
          runEvents.current++
          dispatch({ type: 'run', run: e.status === 'done' || e.status === 'error' ? null : e })
          // Генерация закончилась ошибкой — документа нет, событие deck не придёт: перечитываем проект.
          if ((e.status === 'done' || e.status === 'error') && !stateRef.current.deck) load()
          break
        case 'export':
          if (!waitingExport.current) break
          waitingExport.current = false
          dispatch({ type: 'exporting', value: false })
          if (e.ok && e.export_id) download(e.export_id)
          else dispatch({ type: 'notice', notice: `Не получилось собрать PPTX: ${e.error ?? 'попробуйте ещё раз'}` })
          break
      }
    }
    const onStatus = (status: SocketStatus) => {
      dispatch({ type: 'socket', status })
      if (status === 'denied') dispatch({ type: 'notice', notice: 'Презентация недоступна: её удалили или вы вошли под другим аккаунтом. Правки не сохраняются — обновите страницу.' })
    }
    const onReconnect = async () => {
      await load()
      if (!waitingExport.current) return
      // Событие export могло потеряться, пока связи не было: спрашиваем ещё раз (готовый файл вернётся сразу).
      try {
        const res = await api.requestExport(projectId)
        if (res.ready && res.export_id) {
          waitingExport.current = false
          dispatch({ type: 'exporting', value: false })
          download(res.export_id)
        }
      } catch {
        waitingExport.current = false
        dispatch({ type: 'exporting', value: false })
      }
    }
    socket.current = new ProjectSocket(projectId, onEvent, onStatus, onReconnect)
    return () => socket.current?.close()
  }, [projectId, load, download])

  const commit = useCallback((ops: Op[], label: string, history: 'push' | 'undo' | 'redo' = 'push') => {
    if (!ops.length || !stateRef.current.deck) return
    const cid = newId()
    myCids.current.add(cid)
    dispatch({ type: 'local', ops, cid, label, history })
    socket.current?.sendOps(cid, stateRef.current.revision, ops)
  }, [])

  const undo = useCallback(() => {
    const step = stateRef.current.undo.at(-1)
    if (step) commit(step.inverse, step.label, 'undo')
  }, [commit])

  const redo = useCallback(() => {
    const step = stateRef.current.redo.at(-1)
    if (step) commit(step.ops, step.label, 'redo')
  }, [commit])

  const send = useCallback(
    async (text: string, slide?: number) => {
      try {
        const before = runEvents.current
        const msg = await api.sendMessage(projectId, text, slide)
        dispatch({ type: 'message', message: msg })
        // Сервер сам шлёт run queued; ставим его локально, только если событие ещё не пришло (иначе затрём «готово»).
        if (runEvents.current === before)
          dispatch({ type: 'run', run: { run_id: '', kind: stateRef.current.deck ? 'edit' : 'generate', status: 'queued', stage: 0, message: '' } })
        return true
      } catch (e) {
        dispatch({ type: 'notice', notice: (e as Error).message })
        return false
      }
    },
    [projectId],
  )

  const exportPptx = useCallback(async () => {
    dispatch({ type: 'exporting', value: true })
    try {
      const res = await api.requestExport(projectId)
      if (res.ready && res.export_id) {
        dispatch({ type: 'exporting', value: false })
        download(res.export_id)
      } else {
        waitingExport.current = true
      }
    } catch (e) {
      dispatch({ type: 'exporting', value: false })
      dispatch({ type: 'notice', notice: (e as Error).message })
    }
  }, [projectId, download])

  return { state, commit, undo, redo, send, exportPptx, dismissNotice: () => dispatch({ type: 'notice', notice: null }) }
}

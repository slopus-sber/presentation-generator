import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import type { Slide, SlideKind } from '../api/types'
import { AccountNav, Brand } from '../components/Header'
import { SlideView } from '../components/SlideView'
import { ChatPanel } from '../editor/ChatPanel'
import { Thumbs } from '../editor/Thumbs'
import { Toolbar } from '../editor/Toolbar'
import { useEditor } from '../editor/useEditor'
import { blankItem, blankSlide, convertSlide, exportFallback, newId } from '../lib/ops'

const CHAT_KEY = 'pg.chat.open'
const DEFAULT_STAGES = ['Читаем материалы', 'Скрываем персональные данные', 'Находим цифры и даты', 'Составляем слайды', 'Проверяем слайды', 'Готовим редактор']

function readChatOpen() {
  // На узком экране чат открывается поверх слайда, поэтому там он по умолчанию свёрнут.
  const wide = window.matchMedia('(min-width: 1101px)').matches
  try {
    const saved = localStorage.getItem(CHAT_KEY)
    return saved === null ? wide : saved === '1' && wide
  } catch {
    return wide
  }
}

export function ProjectPage() {
  const { id = '' } = useParams()
  const { state, commit, undo, redo, send, exportPptx, dismissNotice } = useEditor(id)
  const { deck, project, run } = state
  const [current, setCurrent] = useState(0)
  const [chatOpen, setChatOpen] = useState(readChatOpen)
  const [flash, setFlash] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastStep = useRef(0) // глубина стека отмены сразу после смены вида: «Отменить» в тосте отменяет только её

  const slides = deck?.slides ?? []
  const index = Math.min(current, Math.max(0, slides.length - 1))
  const slide: Slide | null = slides[index] ?? null
  const busyAi = !!run

  // Запоминаем только выбор пользователя, а не значение по умолчанию для узкого экрана.
  const toggleChat = (open: boolean) => {
    setChatOpen(open)
    try {
      localStorage.setItem(CHAT_KEY, open ? '1' : '0')
    } catch {
      /* хранилище недоступно */
    }
  }

  // После правки ассистента показываем изменённый слайд и подсвечиваем его миниатюру
  const showAiChange = () => {
    const target = state.aiChange?.slideId
    const i = target ? slides.findIndex((s) => s.id === target) : -1
    if (i < 0) return
    // Пользователь печатает на другом слайде — не уводим его, только подсвечиваем миниатюру.
    const active = document.activeElement as HTMLElement | null
    const typing = !!active && (active.isContentEditable || active.tagName === 'TEXTAREA' || active.tagName === 'INPUT') && !active.closest('.chat')
    if (!typing) setCurrent(i)
    setFlash(target!)
    window.setTimeout(() => setFlash(null), 2000)
  }
  useEffect(() => {
    if (!state.aiChange) return
    const t = window.setTimeout(showAiChange, 0) // после отрисовки нового документа
    return () => window.clearTimeout(t)
  }, [state.aiChange?.at]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 6000)
    return () => window.clearTimeout(t)
  }, [toast])

  useEffect(() => {
    if (project) document.title = `${deck?.title ?? project.title} · Генератор презентаций`
  }, [project, deck?.title])

  // Ctrl+Z / Ctrl+Shift+Z вне полей ввода — отмена и повтор правок документа
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo])

  const saveState = useMemo(() => {
    if (state.socket === 'closed') return { text: 'Нет связи — правки сохранятся при подключении', cls: 'bad' }
    if (state.pending.length) return { text: 'Сохраняем…', cls: '' }
    return { text: 'Сохранено', cls: 'ok' }
  }, [state.socket, state.pending.length])

  const actions = {
    onAdd: (kind: SlideKind) => {
      const s = blankSlide(kind)
      commit([{ type: 'insert_slide', index: index + 1, slide: s }], 'новый слайд')
      setCurrent(index + 1)
    },
    onDuplicate: () => {
      if (!slide) return
      const copy: Slide = { ...structuredClone(slide), id: newId(), items: slide.items.map((i) => ({ ...i, id: newId() })) }
      commit([{ type: 'insert_slide', index: index + 1, slide: copy }], 'дублирование слайда')
      setCurrent(index + 1)
    },
    onDelete: () => {
      if (!slide) return
      commit([{ type: 'delete_slide', id: slide.id }], 'удаление слайда')
      setCurrent(Math.max(0, index - 1))
    },
    onMove: (delta: number) => {
      if (!slide) return
      commit([{ type: 'move_slide', id: slide.id, index: index + delta }], 'перестановка слайда')
      setCurrent(index + delta)
    },
    onKind: (kind: SlideKind) => {
      if (!slide) return
      commit([{ type: 'update_slide', slide: convertSlide(slide, kind) }], 'смена вида слайда')
      toastStep.current = state.undo.length + 1
      setToast('Вид слайда изменён')
    },
    onAddItem: () => {
      if (!slide) return
      const item = slide.kind === 'focus' ? { id: newId(), text: [], value: [] } : blankItem(slide.kind)
      commit([{ type: 'update_slide', slide: { ...slide, items: [...slide.items, item] } }], 'новый пункт')
      window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${item.id}"] .edit`)?.focus(), 50)
    },
  }

  if (state.error && !project) {
    return (
      <div className="page">
        <header className="top">
          <Brand />
          <AccountNav />
        </header>
        <main className="wrap narrow center-box">
          <h1>Презентация не найдена</h1>
          <p className="lead">{state.error} Возможно, она создана в другом браузере — войдите в аккаунт, чтобы увидеть все свои презентации.</p>
          <Link to="/" className="btn primary">
            Создать новую
          </Link>
        </main>
      </div>
    )
  }

  return (
    <div className={`page editor${chatOpen ? ' with-chat' : ''}`}>
      <header className="top etop">
        <Brand />
        <div className="doc-title">
          {deck ? (
            <input
              key={deck.title}
              className="title-input"
              defaultValue={deck.title}
              aria-label="Название презентации"
              onBlur={(e) => {
                const v = e.target.value.trim()
                if (v && v !== deck.title) commit([{ type: 'set_title', title: v }], 'переименование')
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          ) : (
            <span className="title-input static">{project?.title ?? 'Загружаем…'}</span>
          )}
          {deck && <span className={`save ${saveState.cls}`}>{saveState.text}</span>}
        </div>
        <div className="top-actions">
          <Link to="/projects" className="navlink">
            Мои презентации
          </Link>
          <button type="button" className={`btn ghost small${chatOpen ? ' on' : ''}`} onClick={() => toggleChat(!chatOpen)} aria-pressed={chatOpen}>
            <span className="ico i-chat" aria-hidden="true" /> Чат
          </button>
          <button type="button" className="btn primary small" onClick={exportPptx} disabled={!deck || state.exporting || state.pending.length > 0}>
            {state.exporting ? 'Собираем PPTX…' : 'Скачать PPTX'}
          </button>
        </div>
      </header>

      {deck && (
        <Toolbar
          slide={slide}
          index={index}
          count={slides.length}
          canUndo={state.undo.length > 0}
          canRedo={state.redo.length > 0}
          undoLabel={state.undo.at(-1)?.label}
          disabled={false}
          onUndo={undo}
          onRedo={redo}
          {...actions}
        />
      )}

      {state.notice && (
        <div className="notice" role="status">
          <span>{state.notice}</span>
          <button type="button" className="icon-btn" onClick={dismissNotice} aria-label="Закрыть уведомление">
            <span className="ico close" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className={`ebody${deck ? '' : ' no-deck'}`}>
        {deck ? (
          <>
            <Thumbs
              slides={slides}
              current={index}
              onSelect={setCurrent}
              flash={flash}
              onMove={(sid, to) => {
                commit([{ type: 'move_slide', id: sid, index: to }], 'перестановка слайда')
                if (sid === slide?.id) setCurrent(to) // открытый слайд остаётся открытым
                else {
                  const from = slides.findIndex((x) => x.id === sid)
                  if (from < index && to >= index) setCurrent(index - 1)
                  else if (from > index && to <= index) setCurrent(index + 1)
                }
              }}
            />
            <main className="canvas">
              {slide && (
                <div className="stage-slide">
                  <SlideView
                    key={slide.id}
                    slide={slide}
                    n={index + 1}
                    edit={{
                      onChange: (s) => commit([{ type: 'update_slide', slide: s }], 'правка текста'),
                    }}
                  />
                </div>
              )}
              {slide && exportFallback(slide) && <p className="edit-hint warn">{exportFallback(slide)}</p>}
              {state.undo.length === 0 && <p className="edit-hint">Нажмите на текст, чтобы изменить его. Enter в пункте — новый пункт.</p>}
              {slide && (
                <label className="notes-field">
                  <span>Заметки докладчика</span>
                  <textarea
                    key={slide.id + slide.notes}
                    defaultValue={slide.notes}
                    rows={3}
                    placeholder="Что сказать на этом слайде — видно только вам и в режиме докладчика PowerPoint"
                    onBlur={(e) => {
                      if (e.target.value !== slide.notes) commit([{ type: 'update_slide', slide: { ...slide, notes: e.target.value } }], 'заметки')
                    }}
                  />
                </label>
              )}
            </main>
          </>
        ) : (
          <main className="canvas generating">
            {project?.status === 'error' && !run ? (
              <div className="gen-box">
                <h1>Не получилось подготовить презентацию</h1>
                <p className="lead">Причина — в чате справа. Уточните запрос в чате, и ассистент попробует ещё раз с теми же материалами.</p>
                {!chatOpen && (
                  <button type="button" className="btn primary" onClick={() => toggleChat(true)}>
                    Открыть чат
                  </button>
                )}
              </div>
            ) : (
              <GenerationProgress stage={run?.stage ?? 0} stages={run?.stages ?? DEFAULT_STAGES} message={run?.message ?? ''} queued={!run || run.status === 'queued'} />
            )}
          </main>
        )}
        {chatOpen && <ChatPanel messages={state.messages} run={run} hasDeck={!!deck} canUndoAi={state.undo.at(-1)?.label === 'правка ассистента'} onUndoAi={undo} onShowAi={showAiChange} onSend={(t) => send(t, deck ? index + 1 : undefined)} onClose={() => toggleChat(false)} />}
      </div>
      {busyAi && deck && <div className="ai-strip" role="status">Ассистент вносит правки… можно продолжать работать, изменения появятся автоматически</div>}
      {toast && !busyAi && (
        <div className="ai-strip toast" role="status">
          {toast}
          <button
            type="button"
            className="linkbtn light"
            onClick={() => {
              const top = state.undo.at(-1)
              if (state.undo.length === toastStep.current && top?.label === 'смена вида слайда') undo()
              setToast(null)
            }}
          >
            Отменить
          </button>
        </div>
      )}
    </div>
  )
}

function GenerationProgress({ stage, stages, message, queued }: { stage: number; stages: string[]; message: string; queued: boolean }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(t)
  }, [])
  const current = queued ? -1 : stage
  return (
    <div className="gen-box">
      <h1>Готовим презентацию</h1>
      <p className="timer-line">
        Прошло <span className="timer">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</span> · обычно 1–3 минуты
      </p>
      <p className="lead" aria-live="polite">
        {message || (queued ? 'Ставим запрос в очередь' : 'Работаем')}
      </p>
      <ol className="steps">
        {stages.map((s, i) => (
          <li key={s} className={i < current ? 'done' : i === current ? 'now' : ''}>
            <span className="dot" aria-hidden="true" />
            {s}
          </li>
        ))}
      </ol>
      <p className="hint">Можно закрыть вкладку: презентация сохранится в разделе «Мои презентации».</p>
      <div className="ghost-slides" aria-hidden="true">
        <div />
        <div />
        <div />
      </div>
    </div>
  )
}

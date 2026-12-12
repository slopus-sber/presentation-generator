import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { api } from '../api/http'
import type { Slide, SlideKind, Transition, YandexStatus } from '../api/types'
import { AccountNav, Brand } from '../components/Header'
import { SlideView } from '../components/SlideView'
import { ChatPanel } from '../editor/ChatPanel'
import { Presence } from '../editor/Presence'
import { ShareDialog } from '../editor/ShareDialog'
import { ExportMenu } from '../editor/ExportMenu'
import { Slideshow } from '../editor/Slideshow'
import { Thumbs } from '../editor/Thumbs'
import { Toolbar } from '../editor/Toolbar'
import { useEditor } from '../editor/useEditor'
import { MAX_TITLE, blankItem, blankSlide, convertSlide, exportFallback, newId, plain } from '../lib/ops'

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
  const { state, commit, undo, redo, send, exportDeck, exportToDisk, notify, setSharing, dismissNotice } = useEditor(id)
  const [disk, setDisk] = useState<YandexStatus | null>(null)
  const [params] = useSearchParams()
  const navigate = useNavigate()

  // Возврат со страницы входа Яндекса: ?yandex=connected|denied|error, ?then=disk — продолжить сохранение
  const yandexResult = params.get('yandex')
  const thenDisk = params.get('then') === 'disk'
  const yandexHandled = useRef<string | null>(null)
  useEffect(() => {
    api.yandexStatus().then(setDisk, () =>{  setDisk(null); })
    if (!yandexResult || yandexHandled.current === yandexResult) {
      return
    }
    yandexHandled.current = yandexResult
    navigate(`/p/${id}`, { replace: true })
    if (yandexResult === 'connected' && thenDisk) {
      exportToDisk()
    }
    else if (yandexResult === 'denied') {
      notify('Доступ к Яндекс Диску не выдан — файл не сохранён.')
    }
    else if (yandexResult === 'error') {
      notify('Не получилось подключить Яндекс Диск. Попробуйте ещё раз.')
    }
  }, [id, yandexResult, thenDisk, navigate, exportToDisk, notify])

  const disconnectDisk = async () => {
    await api.yandexDisconnect().catch(() => {})
    setDisk(await api.yandexStatus().catch(() => null))
  }
  const { deck, project, run } = state
  const role = project?.role ?? 'owner'
  const readOnly = role === 'viewer' || state.revoked
  const [shareOpen, setShareOpen] = useState(false)
  const [current, setCurrent] = useState(0)
  const [chatOpen, setChatOpen] = useState(readChatOpen)
  const [flash, setFlash] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  // глубина стека отмены сразу после смены вида: «Отменить» в тосте отменяет только её
  const toastStep = useRef(0)

  const slides = deck?.slides ?? []
  const index = Math.min(current, Math.max(0, slides.length - 1))
  const slide: Slide | null = slides[index] ?? null
  // почему слайд в PPTX выйдет обычным списком
  const fallback = slide ? exportFallback(slide) : null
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
  const showAiChange = (jump = true) => {
    const target = state.aiChange?.slideId
    const i = target ? slides.findIndex((s) => s.id === target) : -1
    if (i < 0 || !target) {
      return
    }
    if (jump) {
      setCurrent(i)
    }
    setFlash(target)
    window.setTimeout(() =>{  setFlash(null); }, 2000)
  }
  useEffect(() => {
    if (!state.aiChange) {
      return
    }
    // Пока человек печатает или показывает слайды, слайд не переключаем — только подсвечиваем миниатюру
    const el = document.activeElement
    // (поле чата не в счёт: человек ждёт правку, которую сам попросил)
    const typing = el instanceof HTMLElement && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && !el.closest('.chat')
    const presenting = document.querySelector('dialog.slideshow[open]') !== null
    // после отрисовки нового документа
    const t = window.setTimeout(() => {
      showAiChange(!typing && !presenting)
    }, 0)
    return () =>{  window.clearTimeout(t); }
  }, [state.aiChange?.at]) // eslint-disable-line react-hooks/exhaustive-deps

  // Несохранённые правки: браузер спросит перед закрытием вкладки
  const unsaved = state.pending.length > 0 && !state.revoked
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault()
    }
    if (unsaved) {
      window.addEventListener('beforeunload', onLeave)
    }
    return () => {
      window.removeEventListener('beforeunload', onLeave)
    }
  }, [unsaved])

  useEffect(() => {
    if (!toast) {
      return
    }
    const t = window.setTimeout(() =>{  setToast(null); }, 6000)
    return () =>{  window.clearTimeout(t); }
  }, [toast])

  useEffect(() => {
    if (project) {
      document.title = `${deck?.title ?? project.title} · Генератор презентаций`
    }
  }, [project, deck?.title])

  // Ctrl+Z / Ctrl+Shift+Z вне полей ввода — отмена и повтор правок документа
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (readOnly || t.closest('dialog') || t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') {
        return
      }
      if (!(e.ctrlKey || e.metaKey)) {
        return
      }
      // e.code — чтобы сочетания работали и в русской раскладке
      if (e.code === 'KeyZ') {
        e.preventDefault()
        if (e.shiftKey) {
          redo()
        }
        else {
          undo()
        }
      } else if (e.code === 'KeyY') {
        e.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () =>{  window.removeEventListener('keydown', onKey); }
  }, [undo, redo, readOnly])

  const saveState = useMemo(() => {
    if (readOnly) {
      return { text: 'Только просмотр', cls: 'ro' }
    }
    if (state.socket === 'closed') {
      return { text: 'Нет связи — правки сохранятся при подключении', cls: 'bad' }
    }
    if (state.pending.length > 0) {
      return { text: 'Сохраняем…', cls: '' }
    }
    return { text: 'Сохранено', cls: 'ok' }
  }, [state.socket, state.pending.length, readOnly])

  const actions = {
    onTransition: (transition: Transition) => {
      if (slide) {
        commit([{ type: 'update_slide', slide: { ...slide, transition } }], 'смена перехода')
      }
    },
    onAdd: (kind: SlideKind) => {
      const s = blankSlide(kind)
      commit([{ type: 'insert_slide', index: index + 1, slide: s }], 'новый слайд')
      setCurrent(index + 1)
    },
    onDuplicate: () => {
      if (!slide) {
        return
      }
      const copy: Slide = { ...structuredClone(slide), id: newId(), items: slide.items.map((i) => ({ ...i, id: newId() })) }
      commit([{ type: 'insert_slide', index: index + 1, slide: copy }], 'дублирование слайда')
      setCurrent(index + 1)
    },
    onDelete: () => {
      if (!slide) {
        return
      }
      commit([{ type: 'delete_slide', id: slide.id }], 'удаление слайда')
      setCurrent(Math.max(0, index - 1))
    },
    onMove: (delta: number) => {
      if (!slide) {
        return
      }
      const to = Math.max(0, Math.min(slides.length - 1, index + delta))
      if (to === index) {
        return
      }
      commit([{ type: 'move_slide', id: slide.id, index: to }], 'перестановка слайда')
      setCurrent(to)
    },
    onKind: (kind: SlideKind) => {
      if (!slide) {
        return
      }
      const next = convertSlide(slide, kind)
      const before = slide.items.map((i) => plain(i.value) + plain(i.text)).join('').trim()
      const after = next.items.map((i) => plain(i.value) + plain(i.text)).join('').trim()
      const lost = before.length > after.length || (plain(slide.subtitle).trim() !== '' && next.subtitle.length === 0)
      commit([{ type: 'update_slide', slide: next }], 'смена вида слайда')
      toastStep.current = state.undo.length + 1
      setToast(lost ? 'Вид слайда изменён, часть текста в этот вид не поместилась' : 'Вид слайда изменён')
    },
    onAddItem: () => {
      if (!slide) {
        return
      }
      const item = blankItem()
      commit([{ type: 'update_slide', slide: { ...slide, items: [...slide.items, item] } }], 'новый пункт')
      window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${item.id}"] .edit`)?.focus(), 50)
    },
  }

  if (state.error && !project) {
    const missing = state.errorStatus === 404 || state.errorStatus === 403
    return (
      <div className="page">
        <header className="top">
          <Brand />
          <AccountNav />
        </header>
        <main className="wrap narrow center-box">
          <h1>{missing ? 'Презентация не найдена' : 'Не получилось открыть презентацию'}</h1>
          <p className="lead">
            {missing
              ? 'Её удалили, или она создана в другом браузере. Войдите в аккаунт, чтобы увидеть все свои презентации. Если вам прислали ссылку, попросите автора открыть доступ.'
              : state.error}
          </p>
          {missing ? (
            <Link to="/" className="btn primary">
              Создать новую
            </Link>
          ) : (
            <button type="button" className="btn primary" onClick={() =>{  window.location.reload(); }}>
              Попробовать ещё раз
            </button>
          )}
        </main>
      </div>
    )
  }

  return (
    <div className={`page editor${chatOpen ? ' with-chat' : ''}`}>
      <header className="top etop">
        <Brand />
        <div className="doc-title">
          {deck && !readOnly ? (
            <input
              key={deck.title}
              className="title-input"
              defaultValue={deck.title}
              maxLength={MAX_TITLE}
              aria-label="Название презентации"
              onBlur={(e) => {
                const v = e.target.value.trim()
                if (!v || v === deck.title) {
                  return
                }
                // Титульный слайд с тем же названием переименовываем вместе с презентацией
                const cover = deck.slides.find((x) => x.kind === 'title' && plain(x.title).trim() === deck.title.trim())
                commit(
                  [{ type: 'set_title', title: v }, ...(cover ? [{ type: 'update_slide' as const, slide: { ...cover, title: [{ text: v }] } }] : [])],
                  'переименование',
                )
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          ) : (
            <span className="title-input static">{deck?.title ?? project?.title ?? 'Загружаем…'}</span>
          )}
          {deck && <span className={`save ${saveState.cls}`}>{saveState.text}</span>}
        </div>
        <div className="top-actions">
          <Presence users={state.presence} me={state.me?.principal ?? null} />
          {slide && !state.revoked && <Slideshow slides={slides} index={index} onSelect={setCurrent} />}
          {project?.role === 'owner' && (
            <button type="button" className={`btn ghost small${project.access === 'private' ? '' : ' on'}`} onClick={() =>{  setShareOpen(true); }} aria-haspopup="dialog">
              <span className="ico i-share" aria-hidden="true" /> Поделиться
            </button>
          )}
          <button type="button" className={`btn ghost small${chatOpen ? ' on' : ''}`} onClick={() =>{  toggleChat(!chatOpen); }} aria-pressed={chatOpen}>
            <span className="ico i-chat" aria-hidden="true" /> Чат
          </button>
          <ExportMenu
            exporting={state.exporting}
            disabled={!deck || state.revoked || state.pending.length > 0}
            disk={disk}
            onExport={exportDeck}
            onDisk={exportToDisk}
            onDiskDisconnect={disconnectDisk}
          />
        </div>
      </header>

      {shareOpen && project?.role === 'owner' && <ShareDialog projectId={id} sharing={{ role: project.role, access: project.access ?? 'private', share_token: project.share_token ?? null }} onChange={setSharing} onClose={() =>{  setShareOpen(false); }} />}

      {state.revoked && (
        <div className="notice" role="alert">
          <span>
            {role === 'owner'
              ? 'Презентация недоступна: её удалили или вы вошли под другим аккаунтом. Правки не сохраняются — обновите страницу.'
              : 'Владелец закрыл доступ к презентации. Правки больше не сохраняются.'}
          </span>
        </div>
      )}

      {deck && !readOnly && (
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
          <span>
            {state.notice}
            {state.noticeLink && (
              <a href={state.noticeLink.href} {...(state.noticeLink.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                {state.noticeLink.label}
              </a>
            )}
          </span>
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
              onMove={
                readOnly
                  ? undefined
                  : (sid, to) => {
                      // открытый слайд остаётся открытым и после перестановки
                      const openId = slide?.id
                      commit([{ type: 'move_slide', id: sid, index: to }], 'перестановка слайда')
                      if (openId === sid) {
                        setCurrent(to)
                      }
                      else if (openId) {
                        const order = slides.filter((x) => x.id !== sid).map((x) => x.id)
                        order.splice(to, 0, sid)
                        setCurrent(Math.max(0, order.indexOf(openId)))
                      }
                    }
              }
            />
            <main className="canvas">
              {slide && (
                <div className="stage-slide">
                  <SlideView
                    key={slide.id}
                    slide={slide}
                    n={index + 1}
                    edit={
                      readOnly
                        ? undefined
                        : {
                            onChange: (s) =>{  commit([{ type: 'update_slide', slide: s }], 'правка текста'); },
                          }
                    }
                  />
                </div>
              )}
              {fallback !== null && <p className="edit-hint warn">{fallback}</p>}
              {readOnly && <p className="edit-hint">У вас доступ только на просмотр. Скачать PPTX можно кнопкой сверху.</p>}
              {!readOnly && state.undo.length === 0 && <p className="edit-hint">Нажмите на текст, чтобы изменить его. Enter в пункте — новый пункт.</p>}
              {slide && (
                <NotesField key={slide.id} notes={slide.notes} readOnly={readOnly} onCommit={(notes) =>{  commit([{ type: 'update_slide', slide: { ...slide, notes } }], 'заметки'); }} />
              )}
            </main>
          </>
        ) : (
          <main className="canvas generating">
            {project === null ? (
              <div className="gen-box">
                <p className="lead">Загружаем презентацию…</p>
              </div>
            ) : project.status === 'error' && !run ? (
              <div className="gen-box">
                <h1>Не получилось подготовить презентацию</h1>
                <p className="lead">Причина — в чате справа. Уточните запрос в чате, и ассистент попробует ещё раз с теми же материалами.</p>
                {!chatOpen && (
                  <button type="button" className="btn primary" onClick={() =>{  toggleChat(true); }}>
                    Открыть чат
                  </button>
                )}
              </div>
            ) : (
              <GenerationProgress stage={run?.stage ?? 0} stages={run?.stages ?? DEFAULT_STAGES} message={run?.message ?? ''} queued={!run || run.status === 'queued'} />
            )}
          </main>
        )}
        {chatOpen && <ChatPanel messages={state.messages} run={run} hasDeck={!!deck} canUndoAi={state.undo.at(-1)?.label === 'правка ассистента'} onUndoAi={undo} onShowAi={state.aiChange ? () =>{  showAiChange(); } : undefined} readOnly={readOnly} onSend={(t) => send(t, deck ? index + 1 : undefined)} onClose={() =>{  toggleChat(false); }} />}
      </div>
      {busyAi && deck && <div className="ai-strip" role="status">Ассистент вносит правки… можно продолжать работать, изменения появятся автоматически</div>}
      {toast && !busyAi && (
        <div className="ai-strip toast" role="status">
          {toast}
          <button
            type="button"
            className="linkbtn light"
            onClick={() => {
              // отменяем только смену вида, если после неё не было других правок
              const top = state.undo.at(-1)
              if (state.undo.length === toastStep.current && top?.label === 'смена вида слайда') {
                undo()
              }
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

// Заметки докладчика: черновик не сбрасывается, если документ обновился во время ввода,
// а чужая правка видна сразу, пока поле не в фокусе
function NotesField({ notes, readOnly, onCommit }: { notes: string; readOnly: boolean; onCommit: (notes: string) => void }) {
  // null — поле не редактируется, показываем заметки документа
  const [editing, setEditing] = useState<string | null>(null)
  const latest = useRef({ editing, notes, onCommit })
  useEffect(() => {
    latest.current = { editing, notes, onCommit }
  })
  // слайд сменился посреди ввода (blur не пришёл) — сохраняем набранное
  useEffect(
    () => () => {
      const l = latest.current
      if (l.editing !== null && l.editing !== l.notes) {
        l.onCommit(l.editing)
      }
    },
    [],
  )
  return (
    <label className="notes-field">
      <span>Заметки докладчика</span>
      <textarea
        value={editing ?? notes}
        readOnly={readOnly}
        rows={3}
        placeholder="Что сказать на этом слайде — видно только вам и в режиме докладчика PowerPoint"
        onFocus={() => {
          setEditing(notes)
        }}
        onChange={(e) => {
          setEditing(e.target.value)
        }}
        onBlur={() => {
          const value = editing
          setEditing(null)
          if (value !== null && value !== notes) {
            onCommit(value)
          }
        }}
      />
    </label>
  )
}

function GenerationProgress({ stage, stages, message, queued }: { stage: number; stages: string[]; message: string; queued: boolean }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() =>{  setSeconds((s) => s + 1); }, 1000)
    return () =>{  window.clearInterval(t); }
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

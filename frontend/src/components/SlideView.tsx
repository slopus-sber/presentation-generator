import { useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import type { Item, Segment, Slide } from '../api/types'
import { EditableText } from './EditableText'
import { MAX_ITEMS, newId, plain } from '../lib/ops'
import './slide.css'

// Слайд в фирменном стиле. Один компонент рисует миниатюры, обложки в кабинете и редактируемый слайд.
// Слайд вёрстается на холсте 960×540 (1 px = 1 pt слайда PPTX 33,87 × 19,05 см) с геометрией и кеглями
// из макетов шаблона и render_pptx.py, а затем масштабируется под ширину контейнера. Так миниатюра —
// уменьшенная копия слайда: браузер не поднимает мелкий шрифт до минимального кегля и не ломает переносы.

const CANVAS_WIDTH = 960
// Пороги кеглей — те же, что в backend/services/generator/src/pg_generator/render_pptx.py
const FEW_ITEMS = 3
const LONG_VALUE_CHARS = 8
const BULLETS_DENSE_CHARS = 400
const TITLE_SLIDE_LONG_CHARS = 70
const STATEMENT_LONG_CHARS = 60
const MIN_FIT = 0.5
const FIT_STEP = 0.05
const FOCUS_DELAY_MS = 30

const plainLen = (segs: Segment[]) => plain(segs).trim().length

/** Класс кегля заголовка, если генератор PPTX задаёт его сам; иначе кегль макета. */
function titleSizeClass(slide: Slide): string {
  const n = plainLen(slide.title)
  if (slide.kind === 'title' || slide.kind === 'closing') {
    return n > TITLE_SLIDE_LONG_CHARS ? ' size-28' : ' size-32'
  }
  if (slide.kind === 'statement' && n > STATEMENT_LONG_CHARS) {
    return ' size-36'
  }
  return ''
}

/** Класс кегля пунктов, как у генератора PPTX. */
function bulletsSizeClass(items: Item[]): string {
  const lines = items.map((it) => plain(it.text).trim()).filter(Boolean)
  if (lines.reduce((sum, line) => sum + line.length, 0) > BULLETS_DENSE_CHARS) {
    return 'size-18'
  }
  return lines.length <= FEW_ITEMS ? 'size-24' : 'size-20'
}

/**
 * Масштабирует холст под ширину слайда и ужимает текст, который не помещается в рамку плейсхолдера, —
 * как «Сжать текст при переполнении» в PowerPoint (генератор включает его для заголовка и текста).
 */
function fitText(canvas: HTMLElement | null) {
  for (const box of Array.from(canvas?.querySelectorAll<HTMLElement>('[data-fit]') ?? [])) {
    let k = 1
    box.style.setProperty('--fit', '1')
    while (box.scrollHeight > box.clientHeight + 1 && k > MIN_FIT) {
      k -= FIT_STEP
      box.style.setProperty('--fit', k.toFixed(2))
    }
  }
}

function useCanvas() {
  const frame = useRef<HTMLDivElement | null>(null)
  const canvas = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const update = () => {
      if (frame.current && canvas.current) {
        canvas.current.style.transform = `scale(${frame.current.clientWidth / CANVAS_WIDTH})`
      }
    }
    update()
    const observer = new ResizeObserver(update)
    if (frame.current) {
      observer.observe(frame.current)
    }
    // Пока грузится Geologica, текст меряется запасным шрифтом: перемеряем после загрузки.
    let alive = true
    void document.fonts.ready.then(() => {
      if (alive) {
        fitText(canvas.current)
      }
      return null
    })
    return () => {
      alive = false
      observer.disconnect()
    }
  }, [])
  // Текст меняется при каждой перерисовке слайда: подгоняем кегль после каждой
  useLayoutEffect(() => {
    fitText(canvas.current)
  })
  return { frame, canvas }
}

type EditProps = {
  onChange: (s: Slide) => void
}

type FieldExtra = Partial<React.ComponentProps<typeof EditableText>>

/** Фокус на пункт после перерисовки. */
function focusItem(id: string) {
  window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${id}"] .edit`)?.focus(), FOCUS_DELAY_MS)
}

/** Поле слайда: при правке — редактируемое, иначе — просто текст. */
function field(editing: boolean, segs: Segment[], set: (v: Segment[]) => void, label: string, placeholder: string, className: string, extra?: FieldExtra): ReactNode {
  return editing ? (
    <EditableText segs={segs} onCommit={set} label={label} placeholder={placeholder} className={className} {...extra} />
  ) : (
    <div className={className}>{plain(segs)}</div>
  )
}

/** Правка пунктов и карточек: Enter добавляет следующий, Backspace в пустом удаляет. */
function itemActions(slide: Slide, edit: EditProps | undefined) {
  const setItem = (i: number, patch: Partial<Item>) => {
    edit?.onChange({ ...slide, items: slide.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) })
  }
  const addItemAfter = (i: number, current: Segment[]) => {
    if (!edit) {
      return
    }
    const items = slide.items.map((it, j) => (j === i ? { ...it, text: current } : it))
    if (items.length >= (slide.kind === 'kpi' ? MAX_ITEMS.kpi : MAX_ITEMS.bullets)) {
      edit.onChange({ ...slide, items })
      return
    }
    const item: Item = { id: newId(), text: [], value: [] }
    items.splice(i + 1, 0, item)
    edit.onChange({ ...slide, items })
    focusItem(item.id)
  }
  const removeItem = (i: number) => {
    if (!edit || slide.items.length <= 1) {
      return
    }
    const prev = slide.items[i - 1]
    edit.onChange({ ...slide, items: slide.items.filter((_, j) => j !== i) })
    if (prev) {
      focusItem(prev.id)
    }
  }
  return { setItem, addItemAfter, removeItem }
}

type Actions = ReturnType<typeof itemActions>

function Bullets({ slide, editing, actions }: { slide: Slide; editing: boolean; actions: Actions }) {
  return (
    <div className={`sbody-box ${bulletsSizeClass(slide.items)}`} data-fit="">
      <ul className="sbullets">
        {slide.items.map((it, i) => (
          <li key={it.id} data-item={it.id}>
            {field(editing, it.text, (v) => { actions.setItem(i, { text: v }) }, `Пункт ${i + 1}`, 'Текст пункта', 'sitem', {
              onEnter: (segs) => { actions.addItemAfter(i, segs) },
              onBackspaceEmpty: () => { actions.removeItem(i) },
            })}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Kpi({ slide, editing, actions }: { slide: Slide; editing: boolean; actions: Actions }) {
  // Раскладка и кегли — как в _kpi_cards генератора: больше трёх карточек — мельче шрифт
  const n = slide.items.length
  return (
    <div className={`skpi cols-${Math.max(1, n)}${n > FEW_ITEMS ? ' many' : ''}`}>
      {slide.items.map((it, i) => (
        <div key={it.id} className={`card${plainLen(it.value) > LONG_VALUE_CHARS ? ' long' : ''}`} data-item={it.id}>
          {field(editing, it.value, (v) => { actions.setItem(i, { value: v }) }, `Цифра ${i + 1}`, '0', 'kval', { tag: 'b' })}
          {field(editing, it.text, (v) => { actions.setItem(i, { text: v }) }, `Подпись к цифре ${i + 1}`, 'подпись', 'cap', {
            // пустая карточка удаляется Backspace, карточка с цифрой — нет
            onBackspaceEmpty: () => {
              if (!plainLen(it.value)) {
                actions.removeItem(i)
              }
            },
          })}
        </div>
      ))}
    </div>
  )
}

export function SlideView({ slide, n, edit }: { slide: Slide; n?: number; edit?: EditProps | undefined }) {
  const dark = slide.kind === 'statement'
  const full = slide.kind === 'title' || slide.kind === 'closing' || slide.kind === 'section'
  // Логотип макета: полный — на титуле и разделе, знак — на контентных, белый знак — на заливке
  const logo = dark ? '/brand/sign-white.png' : full ? '/brand/logo-color.svg' : '/brand/sign-color.png'
  const { frame, canvas } = useCanvas()
  const actions = itemActions(slide, edit)
  const editing = edit !== undefined

  return (
    <div ref={frame} className={`slide k-${slide.kind}${dark ? ' dark' : ''}${edit ? ' editing' : ''}`}>
      <div ref={canvas} className="scanvas">
        <img className="slogo" src={logo} alt="" />
        <div className={`stitle-box${titleSizeClass(slide)}`} data-fit="">
          {field(editing, slide.title, (v) => { edit?.onChange({ ...slide, title: v }) }, 'Заголовок слайда', 'Заголовок', 'stitle', { tag: 'h3' })}
        </div>
        {full && (editing || slide.subtitle.length > 0) && (
          <div className="ssub-box" data-fit="">
            {field(editing, slide.subtitle, (v) => { edit?.onChange({ ...slide, subtitle: v }) }, 'Подзаголовок', slide.kind === 'section' ? 'Подзаголовок раздела' : 'Докладчик, должность', 'ssub')}
          </div>
        )}
        {slide.kind === 'bullets' && <Bullets slide={slide} editing={editing} actions={actions} />}
        {slide.kind === 'kpi' && <Kpi slide={slide} editing={editing} actions={actions} />}
        {n !== undefined && n > 1 && <span className="snum">{n}</span>}
      </div>
    </div>
  )
}

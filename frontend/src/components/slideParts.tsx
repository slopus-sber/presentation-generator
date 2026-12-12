import type { ReactNode } from 'react'
import type { Item, Segment, Slide } from '../api/types'
import { blankItem, KIND_ITEMS, plain } from '../lib/ops'
import { slideText } from '../lib/slideTypography'
import { EditableText } from './EditableText'

// Общие части слайда: поля правки и действия над пунктами. Их используют SlideView и визуальные виды.

const FOCUS_DELAY_MS = 30

export const plainLen = (segs: Segment[]) => plain(segs).trim().length

export type EditProps = {
  onChange: (s: Slide) => void
}

type FieldExtra = Partial<React.ComponentProps<typeof EditableText>>

/** Фокус на пункт после перерисовки. */
function focusItem(id: string) {
  window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${id}"] .edit`)?.focus(), FOCUS_DELAY_MS)
}

/** Поле слайда: при правке — редактируемое, иначе — просто текст. */
export function field(editing: boolean, segs: Segment[], set: (v: Segment[]) => void, label: string, placeholder: string, className: string, extra?: FieldExtra): ReactNode {
  return editing ? (
    <EditableText segs={segs} onCommit={set} label={label} placeholder={placeholder} className={className} {...extra} />
  ) : (
    <div className={className}>{slideText(segs)}</div>
  )
}

/** Правка пунктов и карточек: Enter добавляет следующий, Backspace в пустом удаляет. */
export function itemActions(slide: Slide, edit: EditProps | undefined) {
  const setItem = (i: number, patch: Partial<Item>) => {
    edit?.onChange({ ...slide, items: slide.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) })
  }
  const addItemAfter = (i: number, current: Segment[]) => {
    if (!edit) {
      return
    }
    const items = slide.items.map((it, j) => (j === i ? { ...it, text: current } : it))
    if (items.length >= (KIND_ITEMS[slide.kind]?.max ?? 1)) {
      edit.onChange({ ...slide, items })
      return
    }
    const item = blankItem()
    items.splice(i + 1, 0, item)
    edit.onChange({ ...slide, items })
    focusItem(item.id)
  }
  // Плюсик между пунктами: пустой пункт сразу после i-го, курсор — в него.
  const insertAfter = (i: number) => {
    if (!edit || slide.items.length >= (KIND_ITEMS[slide.kind]?.max ?? 1)) {
      return
    }
    const item = blankItem()
    edit.onChange({ ...slide, items: slide.items.toSpliced(i + 1, 0, item) })
    focusItem(item.id)
  }
  const removeItem = (i: number) => {
    if (!edit || slide.items.length <= (KIND_ITEMS[slide.kind]?.min ?? 1)) {
      return
    }
    const prev = slide.items[i - 1]
    edit.onChange({ ...slide, items: slide.items.filter((_, j) => j !== i) })
    if (prev) {
      focusItem(prev.id)
    }
  }
  return { setItem, addItemAfter, insertAfter, removeItem }
}

export type Actions = ReturnType<typeof itemActions>
export type KindProps = { slide: Slide; editing: boolean; actions: Actions }

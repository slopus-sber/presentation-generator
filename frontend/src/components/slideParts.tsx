// Copyright (c) 2026 SLOPUS Team
import type { ReactNode } from 'react'
import type { Item, Segment, Slide } from '../api/types'
import { blankItem, blankNote, isNote, KIND_ITEMS, MIXED_KINDS, plain } from '../lib/ops'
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
    <div className={className} data-f="">
      {slideText(segs)}
    </div>
  )
}

/** Новый пункт слайда: у строки таблицы столько пустых ячеек, сколько столбцов в шапке. */
function blankFor(slide: Slide, after?: Item): Item {
  const item = blankItem()
  if (MIXED_KINDS.has(slide.kind) && after && isNote(after)) {
    return blankNote()
  }
  if (slide.kind !== 'table') {
    return item
  }
  return { ...item, cells: (slide.items[0]?.cells ?? [[]]).map(() => []) }
}

/** Правка пунктов и карточек: Enter добавляет следующий, Backspace в пустом удаляет. */
export function itemActions(slide: Slide, edit: EditProps | undefined) {
  // Все пункты разом: столбцы таблицы меняют каждую строку
  const setItems = (items: Item[]) => {
    edit?.onChange({ ...slide, items })
  }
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
    const item = blankFor(slide, slide.items[i])
    items.splice(i + 1, 0, item)
    edit.onChange({ ...slide, items })
    focusItem(item.id)
  }
  // Плюсик между пунктами: пустой пункт сразу после i-го, курсор — в него.
  const insertAfter = (i: number) => {
    if (!edit || slide.items.length >= (KIND_ITEMS[slide.kind]?.max ?? 1)) {
      return
    }
    const item = blankFor(slide, slide.items[i])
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
  return { setItem, setItems, addItemAfter, insertAfter, removeItem }
}

/** Поля пункта визуального вида: значение (цифра, дата, заголовок блока) и текст (подпись, описание). */
export function itemFields(editing: boolean, actions: Actions) {
  const value = (it: Item, i: number, label: string, placeholder: string, className: string) =>
    field(editing, it.value, (v) => { actions.setItem(i, { value: v }) }, `${label} ${i + 1}`, placeholder, className, { tag: 'b' })
  const caption = (it: Item, i: number, label: string, placeholder: string, className: string, enter = false) =>
    field(editing, it.text, (v) => { actions.setItem(i, { text: v }) }, `${label} ${i + 1}`, placeholder, className, {
      // Пункт целиком удаляем, только если пусто и значение: иначе Backspace в пустой подписи стёр бы и цифру.
      onBackspaceEmpty: () => {
        if (!plainLen(it.value)) {
          actions.removeItem(i)
        }
      },
      ...(enter ? { onEnter: (segs: Segment[]) => { actions.addItemAfter(i, segs) } } : {}),
    })
  return { value, caption }
}

export type Actions = ReturnType<typeof itemActions>
export type KindProps = { slide: Slide; editing: boolean; actions: Actions }

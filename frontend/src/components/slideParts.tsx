// Copyright (c) 2026 SLOPUS Team
import type { ReactNode } from 'react'
import type { Item, Segment, Slide } from '../api/types'
import { blankItem, blankNote, isNote, KIND_ITEMS, MIXED_KINDS, plain } from '../lib/ops'
import { slideText } from '../lib/slideTypography'
import { EditableText } from './EditableText'

// Общие части слайда: поля правки и действия над пунктами. Их используют SlideView и визуальные виды.

const FOCUS_DELAY_MS = 30

export const plainLength = (segs: Segment[]) => plain(segs).trim().length

export interface EditProperties {
  onChange: (s: Slide) => void
}

type FieldExtra = Partial<React.ComponentProps<typeof EditableText>>

/** Что показать в поле слайда: текст, куда сохранить правку, подписи и класс. */
export interface FieldSpec {
  segs: Segment[]
  set: (value: Segment[]) => void
  label: string
  placeholder: string
  className: string
  extra?: FieldExtra
}

/** Подписи поля пункта визуального вида; enter — Enter добавляет следующий пункт. */
export interface ItemLook {
  label: string
  placeholder: string
  className: string
  enter?: boolean
}

/** Фокус на пункт после перерисовки. */
function focusItem(id: string) {
  globalThis.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${id}"] .edit`)?.focus(), FOCUS_DELAY_MS)
}

/** Поле слайда: при правке — редактируемое, иначе — просто текст. */
export function field(editing: boolean, spec: Readonly<FieldSpec>): ReactNode {
  if (!editing) {
    return (
      <div className={spec.className} data-f="">
        {slideText(spec.segs)}
      </div>
    )
  }
  return <EditableText segs={spec.segs} onCommit={spec.set} label={spec.label} placeholder={spec.placeholder} className={spec.className} {...spec.extra} />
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

/** Пункты слайда, где у пункта index заменены поля из patch; без такого пункта — undefined. */
function patched(items: Item[], index: number, patch: Partial<Item>): Item[] | undefined {
  const current = items[index]
  if (!current) {
    return undefined
  }
  return items.with(index, { ...current, ...patch })
}

/** Правка пунктов и карточек: Enter добавляет следующий, Backspace в пустом удаляет. */
export function itemActions(slide: Slide, edit?: EditProperties) {
  // Все пункты разом: столбцы таблицы меняют каждую строку
  const setItems = (items: Item[]) => {
    edit?.onChange({ ...slide, items })
  }
  const setItem = (index: number, patch: Partial<Item>) => {
    const items = patched(slide.items, index, patch)
    if (items) {
      edit?.onChange({ ...slide, items })
    }
  }
  const addItemAfter = (index: number, current: Segment[]) => {
    const items = patched(slide.items, index, { text: current })
    if (!edit || !items) {
      return
    }
    if (items.length >= (KIND_ITEMS[slide.kind]?.max ?? 1)) {
      edit.onChange({ ...slide, items })
      return
    }
    const item = blankFor(slide, slide.items[index])
    items.splice(index + 1, 0, item)
    edit.onChange({ ...slide, items })
    focusItem(item.id)
  }
  // Плюсик между пунктами: пустой пункт сразу после index-го, курсор — в него.
  const insertAfter = (index: number) => {
    if (!edit || slide.items.length >= (KIND_ITEMS[slide.kind]?.max ?? 1)) {
      return
    }
    const item = blankFor(slide, slide.items[index])
    edit.onChange({ ...slide, items: slide.items.toSpliced(index + 1, 0, item) })
    focusItem(item.id)
  }
  const removeItem = (index: number) => {
    if (!edit || slide.items.length <= (KIND_ITEMS[slide.kind]?.min ?? 1)) {
      return
    }
    const previous = slide.items[index - 1]
    edit.onChange({ ...slide, items: slide.items.filter((_, position) => position !== index) })
    if (previous) {
      focusItem(previous.id)
    }
  }
  return { setItem, setItems, addItemAfter, insertAfter, removeItem }
}

/** Enter в подписи добавляет следующий пункт — только если вид это разрешает (look.enter). */
function enterAdds(look: Readonly<ItemLook>, index: number, actions: Actions): Pick<FieldExtra, 'onEnter'> {
  if (look.enter !== true) {
    return {}
  }
  return {
    onEnter: segs => {
      actions.addItemAfter(index, segs)
    },
  }
}

/** Поля пункта визуального вида: значение (цифра, дата, заголовок блока) и текст (подпись, описание). */
export function itemFields(editing: boolean, actions: Actions) {
  const value = (it: Item, index: number, look: Readonly<ItemLook>) =>
    field(editing, {
      segs: it.value,
      set: segs => {
        actions.setItem(index, { value: segs })
      },
      label: `${look.label} ${String(index + 1)}`,
      placeholder: look.placeholder,
      className: look.className,
      extra: { tag: 'b' },
    })
  const caption = (it: Item, index: number, look: Readonly<ItemLook>) => {
    const extra: FieldExtra = {
      // Пункт целиком удаляем, только если пусто и значение: иначе Backspace в пустой подписи стёр бы и цифру.
      onBackspaceEmpty: () => {
        if (!plainLength(it.value)) {
          actions.removeItem(index)
        }
      },
      ...enterAdds(look, index, actions),
    }
    return field(editing, {
      segs: it.text,
      set: segs => {
        actions.setItem(index, { text: segs })
      },
      label: `${look.label} ${String(index + 1)}`,
      placeholder: look.placeholder,
      className: look.className,
      extra,
    })
  }
  return { value, caption }
}

export type Actions = ReturnType<typeof itemActions>
export interface KindProperties {
  slide: Slide
  editing: boolean
  actions: Actions
}

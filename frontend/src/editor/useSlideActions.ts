import { useMemo, type RefObject } from 'react'
import type { Op, Slide, SlideKind, Transition } from '../api/types'
import { blankItem, blankSlide, convertSlide, newId, plain } from '../lib/ops'

type Commit = (ops: Op[], label: string) => void

type Ctx = {
  slide: Slide | null
  slides: Slide[]
  index: number
  commit: Commit
  setCurrent: (i: number) => void
  setToast: (t: string) => void
  // Глубина стека отмены сейчас и сразу после смены вида (для «Отменить» в тосте).
  undoDepth: number
  toastStepRef: RefObject<number>
}

const focusItem = (id: string) => {
  window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${id}"] .edit`)?.focus(), 50)
}

// Смена вида слайда: предупреждаем, если часть текста в новый вид не поместилась.
function changeKind({ slide, commit, setToast, undoDepth, toastStepRef }: Ctx, kind: SlideKind) {
  if (!slide) {
    return
  }
  const next = convertSlide(slide, kind)
  const before = slide.items.map((i) => plain(i.value) + plain(i.text)).join('').trim()
  const after = next.items.map((i) => plain(i.value) + plain(i.text)).join('').trim()
  const lost = before.length > after.length || (plain(slide.subtitle).trim() !== '' && next.subtitle.length === 0)
  commit([{ type: 'update_slide', slide: next }], 'смена вида слайда')
  toastStepRef.current = undoDepth + 1
  setToast(lost ? 'Вид слайда изменён, часть текста в этот вид не поместилась' : 'Вид слайда изменён')
}

function moveBy({ slide, slides, index, commit, setCurrent }: Ctx, delta: number) {
  if (!slide) {
    return
  }
  const to = Math.max(0, Math.min(slides.length - 1, index + delta))
  if (to !== index) {
    commit([{ type: 'move_slide', id: slide.id, index: to }], 'перестановка слайда')
    setCurrent(to)
  }
}

// Перетаскивание миниатюры: открытый слайд остаётся открытым и после перестановки.
function dragTo({ slide, slides, commit, setCurrent }: Ctx, sid: string, to: number) {
  const openId = slide?.id
  commit([{ type: 'move_slide', id: sid, index: to }], 'перестановка слайда')
  if (openId === sid) {
    setCurrent(to)
  } else if (openId !== undefined) {
    const order = slides.filter((x) => x.id !== sid).map((x) => x.id)
    order.splice(to, 0, sid)
    setCurrent(Math.max(0, order.indexOf(openId)))
  }
}

function insertAfter({ index, commit, setCurrent }: Ctx, slide: Slide, label: string) {
  commit([{ type: 'insert_slide', index: index + 1, slide }], label)
  setCurrent(index + 1)
}

function update({ slide, commit }: Ctx, patch: Partial<Slide>, label: string) {
  if (slide) {
    commit([{ type: 'update_slide', slide: { ...slide, ...patch } }], label)
  }
}

// Действия над текущим слайдом для панели инструментов, миниатюр и полей.
export function useSlideActions(ctx: Ctx) {
  const { slide, slides, index, commit, setCurrent, setToast, undoDepth, toastStepRef } = ctx
  return useMemo(() => {
    const c: Ctx = { slide, slides, index, commit, setCurrent, setToast, undoDepth, toastStepRef }
    return {
      onTransition: (transition: Transition) => {
        update(c, { transition }, 'смена перехода')
      },
      onAdd: (kind: SlideKind) => {
        insertAfter(c, blankSlide(kind), 'новый слайд')
      },
      onDuplicate: () => {
        if (slide) {
          insertAfter(c, { ...structuredClone(slide), id: newId(), items: slide.items.map((i) => ({ ...i, id: newId() })) }, 'дублирование слайда')
        }
      },
      onDelete: () => {
        if (slide) {
          commit([{ type: 'delete_slide', id: slide.id }], 'удаление слайда')
          setCurrent(Math.max(0, index - 1))
        }
      },
      onMove: (delta: number) => {
        moveBy(c, delta)
      },
      onKind: (kind: SlideKind) => {
        changeKind(c, kind)
      },
      onAddItem: () => {
        if (slide) {
          const item = blankItem()
          update(c, { items: [...slide.items, item] }, 'новый пункт')
          focusItem(item.id)
        }
      },
      onThumbMove: (sid: string, to: number) => {
        dragTo(c, sid, to)
      },
      onNotes: (notes: string) => {
        update(c, { notes }, 'заметки')
      },
      edit: {
        onChange: (s: Slide) => {
          commit([{ type: 'update_slide', slide: s }], 'правка текста')
        },
      },
    }
  }, [slide, slides, index, commit, setCurrent, setToast, undoDepth, toastStepRef])
}

// Copyright (c) 2026 SLOPUS Team
import { useMemo } from 'react'
import type { Op, Slide, SlideKind, Transition } from '../api/types'
import { blankSlide, newId } from '../lib/ops'

type Commit = (ops: Op[], label: string) => void

type Ctx = {
  slide: Slide | null
  slides: Slide[]
  index: number
  commit: Commit
  setCurrent: (i: number) => void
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
    return
  }
  if (openId !== undefined) {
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
  const { slide, slides, index, commit, setCurrent } = ctx
  return useMemo(() => {
    const c: Ctx = { slide, slides, index, commit, setCurrent }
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
  }, [slide, slides, index, commit, setCurrent])
}

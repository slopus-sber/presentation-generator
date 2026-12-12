// Copyright (c) 2026 SLOPUS Team
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { userColor } from '../lib/userColor'
import { fieldBox, fieldsOf, selectionBoxes, selectionIn, type Box } from './cursorGeometry'
import type { CursorHub, RemoteCursor } from './cursorHub'

const round = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000
const noop = () => {
  // нечего отписывать
}

// Указатель и выделение на слайде уходят остальным участникам.
function listen(hub: CursorHub, box: HTMLElement): () => void {
  const move = (e: PointerEvent) => {
    const r = box.getBoundingClientRect()
    hub.update({ x: round((e.clientX - r.left) / r.width), y: round((e.clientY - r.top) / r.height) })
  }
  const leave = () => {
    hub.update({ x: null, y: null })
  }
  const select = () => {
    hub.update(selectionIn(box))
  }
  // После ухода фокуса selectionchange может не прийти: проверяем выделение сами.
  const blur = () => {
    window.setTimeout(select)
  }
  const hide = () => {
    if (document.hidden) {
      hub.update({ x: null, y: null, field: null, sel: null })
    }
  }
  box.addEventListener('pointermove', move)
  box.addEventListener('pointerleave', leave)
  box.addEventListener('focusout', blur)
  document.addEventListener('selectionchange', select)
  document.addEventListener('visibilitychange', hide)
  return () => {
    box.removeEventListener('pointermove', move)
    box.removeEventListener('pointerleave', leave)
    box.removeEventListener('focusout', blur)
    document.removeEventListener('selectionchange', select)
    document.removeEventListener('visibilitychange', hide)
  }
}

/** Сообщает остальным, где наш указатель и что мы выделили на открытом слайде. */
export function useLocalCursor(hub: CursorHub, slideId: string | null, box: HTMLElement | null) {
  useEffect(() => {
    hub.update({ slide: slideId, field: null, sel: null })
  }, [hub, slideId])
  useEffect(() => (box ? listen(hub, box) : noop), [hub, box])
}

export function useRemoteCursors(hub: CursorHub): RemoteCursor[] {
  return useSyncExternalStore(hub.subscribe, hub.getSnapshot)
}

export type CursorLayout = {
  conn: string
  name: string
  pointer: CSSProperties | null
  field: CSSProperties | null
  marks: { key: string; caret: boolean; style: CSSProperties }[]
}

const boxStyle = (b: Box, color: string): CSSProperties => ({ left: b.left, top: b.top, width: b.width, height: b.height, '--c': color }) as CSSProperties

function layoutOf(c: RemoteCursor, box: HTMLElement): CursorLayout {
  const color = userColor(c.principal)
  const base = box.getBoundingClientRect()
  const el = c.field === null ? undefined : fieldsOf(box)[c.field]
  const pointer = c.x === null || c.y === null ? null : ({ left: `${c.x * 100}%`, top: `${c.y * 100}%`, '--c': color } as CSSProperties)
  if (!el) {
    return { conn: c.conn, name: c.name, pointer, field: null, marks: [] }
  }
  const caret = c.sel !== null && c.sel[0] === c.sel[1]
  const marks = c.sel ? selectionBoxes(el, c.sel, base).map((b, i) => ({ key: String(i), caret, style: boxStyle(b, color) })) : []
  return { conn: c.conn, name: c.name, pointer, field: boxStyle(fieldBox(el, base), color), marks }
}

// Пересчёт при изменении размера слайда и текста на нём.
function watch(box: HTMLElement, run: () => void): () => void {
  let frame = 0
  const bump = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(run)
  }
  const resize = new ResizeObserver(bump)
  resize.observe(box)
  const text = new MutationObserver(bump)
  text.observe(box, { subtree: true, childList: true, characterData: true })
  return () => {
    cancelAnimationFrame(frame)
    resize.disconnect()
    text.disconnect()
  }
}

/** Где рисовать курсоры участников, открывших тот же слайд. */
export function useCursorLayout(hub: CursorHub, slideId: string | null, box: HTMLElement | null): CursorLayout[] {
  const all = useRemoteCursors(hub)
  const here = useMemo(() => all.filter((c) => c.slide === slideId && slideId !== null), [all, slideId])
  const [layout, setLayout] = useState<CursorLayout[]>([])
  useLayoutEffect(() => {
    if (!box) {
      return noop
    }
    const run = () => {
      setLayout(here.map((c) => layoutOf(c, box)))
    }
    run()
    return watch(box, run)
  }, [here, box])
  return layout
}

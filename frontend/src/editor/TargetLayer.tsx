// Copyright (c) 2026 SLOPUS Team
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import type { Slide, Target } from '../api/types'
import { boundsOf, candidates, pickAt, pickInRect, targetKey, targetWhat, type Rect } from '../lib/targets'

// Выделение элементов слайда для ассистента: рамки выделенного и, в режиме выделения,
// щелчок по элементу или рамка мышью поверх слайда. Слой лежит рядом со слайдом, как отметки
// проверки: DOM слайда — поля правки, его не трогаем.

// Короче этого движение мыши — щелчок, а не рамка.
const DRAG_PX = 4
const noCleanup = () => {
  // Слайда ещё нет: подписываться не на что, убирать нечего.
}

/** Классы элемента: включённые части через пробел. */
const classes = (...parts: (string | false)[]) => parts.filter(Boolean).join(' ')

interface Box { key: string; target: Target; label: string; style: CSSProperties }

/** Рамки элементов слайда из targets в координатах слоя (родителя слайда). */
function boxesFor(root: HTMLElement, slide: Slide, targets: Target[]): Box[] {
  const base = (root.parentElement ?? root).getBoundingClientRect()
  const keys = new Set(targets.filter(t => t.slide_id === slide.id).map(t => targetKey(t)))
  const out: Box[] = []
  const label = (t: Target) => targetWhat(slide, t)
  if (keys.has(targetKey({ slide_id: slide.id, part: 'slide' }))) {
    const t: Target = { slide_id: slide.id, part: 'slide' }
    out.push({ key: targetKey(t), target: t, label: label(t), style: { left: 0, top: 0, width: base.width, height: base.height } })
  }
  for (const c of candidates(root, slide).filter(x => keys.has(targetKey(x.target)))) {
    const r = boundsOf(c)
    if (r) {
      out.push({
        key: targetKey(c.target),
        target: c.target,
        label: label(c.target),
        style: { left: r.left - base.left, top: r.top - base.top, width: r.right - r.left, height: r.bottom - r.top },
      })
    }
  }
  return out
}

function useBoxes(root: HTMLElement | null, slide: Slide, targets: Target[]): Box[] {
  const [boxes, setBoxes] = useState<Box[]>([])
  useLayoutEffect(() => {
    if (!root) {
      return noCleanup
    }
    const update = () => {
      setBoxes(boxesFor(root, slide, targets))
    }
    // Слайд масштабируется под окно и ужимает текст: меряем после этого, при вводе и смене размера.
    const frame = requestAnimationFrame(update)
    const observer = new ResizeObserver(update)
    observer.observe(root)
    root.addEventListener('input', update)
    void document.fonts.ready.then(update)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      root.removeEventListener('input', update)
    }
  }, [root, slide, targets])
  return boxes
}

interface Band { x: number; y: number; rect: Rect | undefined }

function bandRect(b: Band, x: number, y: number): Rect {
  return { left: Math.min(b.x, x), top: Math.min(b.y, y), right: Math.max(b.x, x), bottom: Math.max(b.y, y) }
}

// Что будет выделено, если отпустить мышь сейчас: элемент под ней или всё, что задела рамка.
function useHover(root: HTMLElement | null, slide: Slide) {
  const [hover, setHover] = useState<Box[]>([])
  const preview = useCallback(
    (x: number, y: number, r?: Rect) => {
      if (!root) {
        return
      }
      const cands = candidates(root, slide)
      let picked: Target[] = [pickAt(cands, x, y) ?? { slide_id: slide.id, part: 'slide' }]
      if (r !== undefined) {
        picked = pickInRect(cands, r)
      }
      setHover(boxesFor(root, slide, picked))
    },
    [root, slide],
  )
  const clear = useCallback(() => {
    setHover([])
  }, [])
  return { hover, preview, clear }
}

// Щелчок — элемент под мышью (на пустом месте — весь слайд), протяжка — всё, что задела рамка.
function usePointerPick(root: HTMLElement | null, slide: Slide, onToggle: (picked: Target[]) => void) {
  const band = useRef<Band | undefined>(undefined)
  const [rect, setRect] = useState<Rect | undefined>()
  const { hover, preview, clear } = useHover(root, slide)
  const down = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return
    }
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    band.current = { x: event.clientX, y: event.clientY, rect: undefined }
  }, [])
  const move = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const b = band.current
      if (b && (b.rect !== undefined || Math.hypot(event.clientX - b.x, event.clientY - b.y) > DRAG_PX)) {
        b.rect = bandRect(b, event.clientX, event.clientY)
        setRect(b.rect)
      }
      preview(event.clientX, event.clientY, b?.rect)
    },
    [preview],
  )
  const up = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const b = band.current
      band.current = undefined
      setRect(undefined)
      if (!b || !root) {
        return
      }
      const cands = candidates(root, slide)
      if (b.rect === undefined) {
        onToggle([pickAt(cands, event.clientX, event.clientY) ?? { slide_id: slide.id, part: 'slide' }])
      } else {
        onToggle(pickInRect(cands, b.rect))
      }
      preview(event.clientX, event.clientY)
    },
    [root, slide, onToggle, preview],
  )
  const cancel = useCallback(() => {
    band.current = undefined
    setRect(undefined)
    clear()
  }, [clear])
  return { rect, hover, down, move, up, cancel }
}

function BoxView({ box, onRemove }: Readonly<{ box: Box; onRemove: (t: Target) => void }>) {
  const remove = useCallback(() => {
    onRemove(box.target)
  }, [onRemove, box.target])
  return (
    <div className={classes('tg-box', box.target.part === 'slide' && 'whole')} style={box.style}>
      {/* Подпись — только у слайда целиком: над пунктом она закрыла бы соседний текст */}
      {box.target.part === 'slide' && <span className="tg-tag">{box.label}</span>}
      <button type="button" className="tg-x" onClick={remove} aria-label={`Снять выделение: ${box.label}`} title={`Снять выделение: ${box.label}`}>
        ×
      </button>
    </div>
  )
}

// Подсветка того, что выделится по щелчку: пунктир и подпись; у выделенного — что щелчок снимет его.
function hoverLabel(box: Box, selected: boolean): string {
  if (selected) {
    return `Снять: ${box.label}`
  }
  return box.label
}

function HoverView({ box, selected, tag }: Readonly<{ box: Box; selected: boolean; tag: boolean }>) {
  return (
    <div className={classes('tg-hover', selected && 'off', box.target.part === 'slide' && 'whole')} style={box.style}>
      {tag && <span className="tg-hover-tag">{hoverLabel(box, selected)}</span>}
    </div>
  )
}

function BandView({ rect, base }: Readonly<{ rect: Rect; base: DOMRect }>) {
  const style = useMemo(
    () => ({ left: rect.left - base.left, top: rect.top - base.top, width: rect.right - rect.left, height: rect.bottom - rect.top }),
    [rect, base],
  )
  return <div className="tg-band" style={style} />
}

/** Под слайдом в режиме выделения: что делать и как выйти. */
export function PickHint({ onDone }: Readonly<{ onDone: () => void }>) {
  return (
    <p className="edit-hint pick-hint">
      Щёлкните по заголовку, пункту или пустому месту слайда либо обведите несколько элементов рамкой — они появятся в чате. Повторный щелчок снимает выделение.{' '}
      <button type="button" className="linkbtn" onClick={onDone}>
        Готово
      </button>
    </p>
  )
}

interface Properties {
  root: HTMLElement | null
  slide: Slide
  targets: Target[]
  picking: boolean
  onToggle: (picked: Target[]) => void
  onRemove: (t: Target) => void
}

export function TargetLayer({ root, slide, targets, picking, onToggle, onRemove }: Readonly<Properties>) {
  const boxes = useBoxes(root, slide, targets)
  const { rect, hover, down, move, up, cancel } = usePointerPick(root, slide, onToggle)
  const selected = useMemo(() => new Set(targets.map(t => targetKey(t))), [targets])
  const base = root?.parentElement?.getBoundingClientRect()
  return (
    (picking || boxes.length > 0) && (
      <div className={classes('target-layer', picking && 'picking')}>
        {picking && (
          <div
            className="tg-catcher"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={cancel}
            onPointerLeave={cancel}
          />
        )}
        {picking &&
          hover.map(b => <HoverView key={b.key} box={b} selected={selected.has(b.key)} tag={rect === undefined} />)}
        {boxes.map(b => (
          <BoxView key={b.key} box={b} onRemove={onRemove} />
        ))}
        {rect && base && <BandView rect={rect} base={base} />}
      </div>
    )
  )
}
export type { Targets } from './useTargets'

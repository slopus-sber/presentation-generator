// Copyright (c) 2026 SLOPUS Team
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import type { Slide, Target } from '../api/types'
import { boundsOf, candidates, pickAt, pickInRect, targetKey, targetWhat, type Rect } from '../lib/targets'

// Выделение элементов слайда для ассистента: рамки выделенного и, в режиме выделения,
// щелчок по элементу или рамка мышью поверх слайда. Слой лежит рядом со слайдом, как отметки
// проверки: DOM слайда — поля правки, его не трогаем.

// Короче этого движение мыши — щелчок, а не рамка.
const DRAG_PX = 4
const NO_CLEANUP = () => null

type Box = { key: string; target: Target; label: string; style: CSSProperties }

/** Рамки элементов слайда из targets в координатах слоя (родителя слайда). */
function boxesFor(root: HTMLElement, slide: Slide, targets: Target[]): Box[] {
  const base = (root.parentElement ?? root).getBoundingClientRect()
  const keys = new Set(targets.filter((t) => t.slide_id === slide.id).map((t) => targetKey(t)))
  const out: Box[] = []
  const label = (t: Target) => targetWhat(slide, t)
  if (keys.has(targetKey({ slide_id: slide.id, part: 'slide' }))) {
    const t: Target = { slide_id: slide.id, part: 'slide' }
    out.push({ key: targetKey(t), target: t, label: label(t), style: { left: 0, top: 0, width: base.width, height: base.height } })
  }
  for (const c of candidates(root, slide)) {
    const r = keys.has(targetKey(c.target)) ? boundsOf(c) : null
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
      return NO_CLEANUP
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

type Band = { x: number; y: number; rect: Rect | null }

function bandRect(b: Band, x: number, y: number): Rect {
  return { left: Math.min(b.x, x), top: Math.min(b.y, y), right: Math.max(b.x, x), bottom: Math.max(b.y, y) }
}

// Что будет выделено, если отпустить мышь сейчас: элемент под ней или всё, что задела рамка.
function useHover(root: HTMLElement | null, slide: Slide) {
  const [hover, setHover] = useState<Box[]>([])
  const preview = useCallback(
    (x: number, y: number, r: Rect | null) => {
      if (!root) {
        return
      }
      const cands = candidates(root, slide)
      const picked = r === null ? [pickAt(cands, x, y) ?? { slide_id: slide.id, part: 'slide' as const }] : pickInRect(cands, r)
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
  const band = useRef<Band | null>(null)
  const [rect, setRect] = useState<Rect | null>(null)
  const { hover, preview, clear } = useHover(root, slide)
  const down = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) {
      return
    }
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    band.current = { x: e.clientX, y: e.clientY, rect: null }
  }, [])
  const move = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const b = band.current
      if (b && (b.rect !== null || Math.hypot(e.clientX - b.x, e.clientY - b.y) > DRAG_PX)) {
        b.rect = bandRect(b, e.clientX, e.clientY)
        setRect(b.rect)
      }
      preview(e.clientX, e.clientY, b?.rect ?? null)
    },
    [preview],
  )
  const up = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const b = band.current
      band.current = null
      setRect(null)
      if (!b || !root) {
        return
      }
      const cands = candidates(root, slide)
      if (b.rect === null) {
        onToggle([pickAt(cands, e.clientX, e.clientY) ?? { slide_id: slide.id, part: 'slide' }])
      } else {
        onToggle(pickInRect(cands, b.rect))
      }
      preview(e.clientX, e.clientY, null)
    },
    [root, slide, onToggle, preview],
  )
  const cancel = useCallback(() => {
    band.current = null
    setRect(null)
    clear()
  }, [clear])
  return { rect, hover, down, move, up, cancel }
}

function BoxView({ box, onRemove }: { box: Box; onRemove: (t: Target) => void }) {
  const remove = useCallback(() => {
    onRemove(box.target)
  }, [onRemove, box.target])
  return (
    <div className={`tg-box${box.target.part === 'slide' ? ' whole' : ''}`} style={box.style}>
      {/* Подпись — только у слайда целиком: над пунктом она закрыла бы соседний текст */}
      {box.target.part === 'slide' && <span className="tg-tag">{box.label}</span>}
      <button type="button" className="tg-x" onClick={remove} aria-label={`Снять выделение: ${box.label}`} title={`Снять выделение: ${box.label}`}>
        ×
      </button>
    </div>
  )
}

// Подсветка того, что выделится по щелчку: пунктир и подпись; у выделенного — что щелчок снимет его.
function HoverView({ box, selected, tag }: { box: Box; selected: boolean; tag: boolean }) {
  return (
    <div className={`tg-hover${selected ? ' off' : ''}${box.target.part === 'slide' ? ' whole' : ''}`} style={box.style}>
      {tag && <span className="tg-hover-tag">{selected ? `Снять: ${box.label}` : box.label}</span>}
    </div>
  )
}

function BandView({ rect, base }: { rect: Rect; base: DOMRect }) {
  const style = useMemo(
    () => ({ left: rect.left - base.left, top: rect.top - base.top, width: rect.right - rect.left, height: rect.bottom - rect.top }),
    [rect, base],
  )
  return <div className="tg-band" style={style} />
}

/** Под слайдом в режиме выделения: что делать и как выйти. */
export function PickHint({ onDone }: { onDone: () => void }) {
  return (
    <p className="edit-hint pick-hint">
      Щёлкните по заголовку, пункту или пустому месту слайда либо обведите несколько элементов рамкой — они появятся в чате. Повторный щелчок снимает выделение.{' '}
      <button type="button" className="linkbtn" onClick={onDone}>
        Готово
      </button>
    </p>
  )
}

type Props = {
  root: HTMLElement | null
  slide: Slide
  targets: Target[]
  picking: boolean
  onToggle: (picked: Target[]) => void
  onRemove: (t: Target) => void
}

export function TargetLayer({ root, slide, targets, picking, onToggle, onRemove }: Props) {
  const boxes = useBoxes(root, slide, targets)
  const { rect, hover, down, move, up, cancel } = usePointerPick(root, slide, onToggle)
  const selected = useMemo(() => new Set(targets.map((t) => targetKey(t))), [targets])
  const base = root?.parentElement?.getBoundingClientRect()
  if (!picking && boxes.length === 0) {
    return null
  }
  return (
    <div className={`target-layer${picking ? ' picking' : ''}`}>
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
        hover.map((b) => <HoverView key={b.key} box={b} selected={selected.has(b.key)} tag={rect === null} />)}
      {boxes.map((b) => (
        <BoxView key={b.key} box={b} onRemove={onRemove} />
      ))}
      {rect && base && <BandView rect={rect} base={base} />}
    </div>
  )
}
export type { Targets } from './useTargets'

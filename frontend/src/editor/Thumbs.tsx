// Copyright (c) 2026 SLOPUS Team
import { useCallback, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { CheckEntry, Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import { avatarStyle } from '../lib/userColor'
import { useRemoteCursors } from './cursorHooks'
import type { CursorHub, RemoteCursor } from './cursorHub'

const NOBODY: RemoteCursor[] = []
const DRAG_HINT = 'Перетащите, чтобы поменять порядок слайдов'

/** Классы элемента: включённые части через пробел. */
const classes = (...parts: (string | false)[]) => parts.filter(Boolean).join(' ')

/** Значение, если условие выполнено; иначе атрибута нет. */
function onlyIf<T>(on: boolean, value: T): T | undefined {
  if (!on) {
    return undefined
  }
  return value
}

interface Properties {
  slides: Slide[]
  current: number
  onSelect: (index: number) => void
  // Нет — перетаскивание выключено (только просмотр).
  onMove?: ((id: string, to: number) => void) | undefined
  // Миниатюра, изменённая ассистентом.
  flash: string | null
  // Где сейчас другие участники.
  cursors: CursorHub
  // Неподтверждённые докладом значения по слайдам.
  unconfirmed: Map<string, CheckEntry[]>
}

interface ItemProperties {
  slide: Slide
  index: number
  count: number
  on: boolean
  flash: boolean
  drag: string | undefined
  dropTarget: boolean
  draggable: boolean
  viewers: RemoteCursor[]
  // Сколько значений на слайде не подтверждено докладом.
  flagged: number
  onSelect: (index: number) => void
  onDragStart: (id: string) => void
  onDragOver: (index: number) => void
  onDrop: (index: number) => void
  onDragEnd: () => void
}

// Стрелки переводят выбор и фокус на соседнюю миниатюру.
function useArrowKeys(count: number, index: number, onSelect: (index_: number) => void) {
  return useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        return
      }
      event.preventDefault()
      let step = -1
      if (event.key === 'ArrowDown') {
        step = 1
      }
      const next = Math.max(0, Math.min(count - 1, index + step))
      onSelect(next)
      const target = event.currentTarget.closest('ol')?.querySelectorAll('button.thumb')[next]
      if (target instanceof HTMLElement) {
        target.focus()
      }
    },
    [count, index, onSelect],
  )
}

// Кто из участников открыл этот слайд: по кружку на человека.
function Viewers({ viewers }: Readonly<{ viewers: RemoteCursor[] }>) {
  const people = [...new Map(viewers.map(v => [v.principal, v])).values()]
  if (people.length === 0) {
    return false
  }
  return (
    <span className="thumb-viewers" title={`Здесь: ${people.map(v => v.name).join(', ')}`}>
      {people.map(v => (
        <span key={v.principal} className="avatar" style={avatarStyle(v.principal)} aria-hidden="true">
          {v.name.slice(0, 1).toUpperCase()}
        </span>
      ))}
    </span>
  )
}

function thumbLabel(index: number, flagged: number): string {
  const label = `Слайд ${String(index + 1)}`
  if (flagged === 0) {
    return label
  }
  return `${label}, не подтверждено: ${String(flagged)}`
}

// Сколько значений на слайде не подтверждено докладом.
function ThumbFlag({ n }: Readonly<{ n: number }>) {
  if (n <= 0) {
    return false
  }
  return (
    <span className="thumb-flag" title={`Не подтверждено докладом: ${String(n)}`} aria-hidden="true">
      {n}
    </span>
  )
}

function ThumbItem({ slide, index, count, on, flash, drag, dropTarget, draggable, viewers, flagged, onSelect, onDragStart, onDragOver, onDrop, onDragEnd }: Readonly<ItemProperties>) {
  const keyDown = useArrowKeys(count, index, onSelect)
  const dragOver = useCallback(
    (event: DragEvent) => {
      if (drag === undefined) {
        return
      }
      event.preventDefault()
      onDragOver(index)
    },
    [drag, index, onDragOver],
  )
  const drop = useCallback(
    (event: DragEvent) => {
      event.preventDefault()
      onDrop(index)
    },
    [index, onDrop],
  )
  const start = useCallback(() => {
    onDragStart(slide.id)
  }, [onDragStart, slide.id])
  const click = useCallback(() => {
    onSelect(index)
  }, [onSelect, index])
  return (
    <li className={classes(on && 'on', dropTarget && 'drop-target')}>
      <span className="tnum">{index + 1}</span>
      <button
        type="button"
        className={classes('thumb', on && 'on', flash && 'flash')}
        aria-current={on}
        aria-label={thumbLabel(index, flagged)}
        draggable={draggable}
        title={onlyIf(draggable, DRAG_HINT)}
        onKeyDown={keyDown}
        onDragStart={start}
        onDragOver={dragOver}
        onDrop={drop}
        onDragEnd={onDragEnd}
        onClick={click}
      >
        <SlideView slide={slide} n={index + 1} />
      </button>
      <Viewers viewers={viewers} />
      <ThumbFlag n={flagged} />
    </li>
  )
}

/**
 * Куда встанет перетащенный слайд. Метка рисуется над целью: слайд встаёт перед ней,
 * а после изъятия слайда сверху цель сдвигается на 1. undefined — слайд остаётся на месте.
 */
function dropIndex(slides: Slide[], id: string, target: number): number | undefined {
  const from = slides.findIndex(x => x.id === id)
  let to = target
  if (from < target) {
    to = target - 1
  }
  if (from === -1 || to === from) {
    return undefined
  }
  return to
}

// Миниатюры слайдов: выбор, перетаскивание, стрелки клавиатуры.
export function Thumbs({ slides, current, onSelect, onMove, flash, cursors, unconfirmed }: Readonly<Properties>) {
  const remote = useRemoteCursors(cursors)
  const bySlide = useMemo(() => {
    const m = new Map<string | null, RemoteCursor[]>()
    for (const c of remote) {
      m.set(c.slide, [...(m.get(c.slide) ?? []), c])
    }
    return m
  }, [remote])
  const [drag, setDrag] = useState<string | undefined>()
  const [over, setOver] = useState<number | undefined>()
  const end = useCallback(() => {
    setDrag(undefined)
    setOver(undefined)
  }, [])
  const drop = useCallback(
    (index: number) => {
      const to = drag !== undefined && dropIndex(slides, drag, index)
      if (drag !== undefined && typeof to === 'number') {
        onMove?.(drag, to)
      }
      end()
    },
    [drag, slides, onMove, end],
  )
  return (
    <ol className="thumbs" aria-label="Слайды">
      {slides.map((s, index) => (
        <ThumbItem
          key={s.id}
          slide={s}
          index={index}
          count={slides.length}
          on={index === current}
          flash={flash === s.id}
          drag={drag}
          dropTarget={over === index && drag !== undefined}
          draggable={onMove !== undefined}
          viewers={bySlide.get(s.id) ?? NOBODY}
          flagged={unconfirmed.get(s.id)?.length ?? 0}
          onSelect={onSelect}
          onDragStart={setDrag}
          onDragOver={setOver}
          onDrop={drop}
          onDragEnd={end}
        />
      ))}
    </ol>
  )
}

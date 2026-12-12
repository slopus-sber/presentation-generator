// Copyright (c) 2026 SLOPUS Team
import { useCallback, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { CheckEntry, Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import { avatarStyle } from '../lib/userColor'
import { useRemoteCursors } from './cursorHooks'
import type { CursorHub, RemoteCursor } from './cursorHub'

const NOBODY: RemoteCursor[] = []

type Props = {
  slides: Slide[]
  current: number
  onSelect: (i: number) => void
  // Нет — перетаскивание выключено (только просмотр).
  onMove?: ((id: string, to: number) => void) | undefined
  // Миниатюра, изменённая ассистентом.
  flash: string | null
  // Где сейчас другие участники.
  cursors: CursorHub
  // Неподтверждённые докладом значения по слайдам.
  unconfirmed: Map<string, CheckEntry[]>
}

type ItemProps = {
  slide: Slide
  index: number
  count: number
  on: boolean
  flash: boolean
  drag: string | null
  dropTarget: boolean
  draggable: boolean
  viewers: RemoteCursor[]
  // Сколько значений на слайде не подтверждено докладом.
  flagged: number
  onSelect: (i: number) => void
  onDragStart: (id: string) => void
  onDragOver: (i: number) => void
  onDrop: (i: number) => void
  onDragEnd: () => void
}

// Стрелки переводят выбор и фокус на соседнюю миниатюру.
function useArrowKeys(count: number, index: number, onSelect: (i: number) => void) {
  return useCallback(
    (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') {
        return
      }
      e.preventDefault()
      const next = Math.max(0, Math.min(count - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))
      onSelect(next)
      const target = e.currentTarget.closest('ol')?.querySelectorAll('button.thumb')[next]
      if (target instanceof HTMLElement) {
        target.focus()
      }
    },
    [count, index, onSelect],
  )
}

// Кто из участников открыл этот слайд: по кружку на человека.
function Viewers({ viewers }: { viewers: RemoteCursor[] }) {
  const people = [...new Map(viewers.map((v) => [v.principal, v])).values()]
  if (people.length === 0) {
    return null
  }
  return (
    <span className="thumb-viewers" title={`Здесь: ${people.map((v) => v.name).join(', ')}`}>
      {people.map((v) => (
        <span key={v.principal} className="avatar" style={avatarStyle(v.principal)} aria-hidden="true">
          {v.name.slice(0, 1).toUpperCase()}
        </span>
      ))}
    </span>
  )
}

const thumbLabel = (index: number, flagged: number) => `Слайд ${String(index + 1)}${flagged > 0 ? `, не подтверждено: ${String(flagged)}` : ''}`

// Сколько значений на слайде не подтверждено докладом.
function ThumbFlag({ n }: { n: number }) {
  if (n === 0) {
    return null
  }
  return (
    <span className="thumb-flag" title={`Не подтверждено докладом: ${String(n)}`} aria-hidden="true">
      {n}
    </span>
  )
}

function ThumbItem({ slide, index, count, on, flash, drag, dropTarget, draggable, viewers, flagged, onSelect, onDragStart, onDragOver, onDrop, onDragEnd }: ItemProps) {
  const keyDown = useArrowKeys(count, index, onSelect)
  const dragOver = useCallback(
    (e: DragEvent) => {
      if (drag === null) {
        return
      }
      e.preventDefault()
      onDragOver(index)
    },
    [drag, index, onDragOver],
  )
  const drop = useCallback(
    (e: DragEvent) => {
      e.preventDefault()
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
    <li className={`${on ? 'on' : ''}${dropTarget ? ' drop-target' : ''}`.trim()}>
      <span className="tnum">{index + 1}</span>
      <button
        type="button"
        className={`thumb${on ? ' on' : ''}${flash ? ' flash' : ''}`}
        aria-current={on}
        aria-label={thumbLabel(index, flagged)}
        draggable={draggable}
        title={draggable ? 'Перетащите, чтобы поменять порядок слайдов' : undefined}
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
 * а после изъятия слайда сверху цель сдвигается на 1. null — слайд остаётся на месте.
 */
function dropIndex(slides: Slide[], id: string | null, target: number): number | null {
  const from = slides.findIndex((x) => x.id === id)
  const to = from < target ? target - 1 : target
  return from < 0 || to === from ? null : to
}

// Миниатюры слайдов: выбор, перетаскивание, стрелки клавиатуры.
export function Thumbs({ slides, current, onSelect, onMove, flash, cursors, unconfirmed }: Props) {
  const remote = useRemoteCursors(cursors)
  const bySlide = useMemo(() => {
    const m = new Map<string | null, RemoteCursor[]>()
    for (const c of remote) {
      m.set(c.slide, [...(m.get(c.slide) ?? []), c])
    }
    return m
  }, [remote])
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const end = useCallback(() => {
    setDrag(null)
    setOver(null)
  }, [])
  const drop = useCallback(
    (i: number) => {
      const to = dropIndex(slides, drag, i)
      if (drag !== null && to !== null) {
        onMove?.(drag, to)
      }
      end()
    },
    [drag, slides, onMove, end],
  )
  return (
    <ol className="thumbs" aria-label="Слайды">
      {slides.map((s, i) => (
        <ThumbItem
          key={s.id}
          slide={s}
          index={i}
          count={slides.length}
          on={i === current}
          flash={flash === s.id}
          drag={drag}
          dropTarget={over === i && drag !== null}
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

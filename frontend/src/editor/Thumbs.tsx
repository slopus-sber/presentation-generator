import { useCallback, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { Slide } from '../api/types'
import { SlideView } from '../components/SlideView'

type Props = {
  slides: Slide[]
  current: number
  onSelect: (i: number) => void
  // Нет — перетаскивание выключено (только просмотр).
  onMove?: ((id: string, to: number) => void) | undefined
  // Миниатюра, изменённая ассистентом.
  flash: string | null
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

function ThumbItem({ slide, index, count, on, flash, drag, dropTarget, draggable, onSelect, onDragStart, onDragOver, onDrop, onDragEnd }: ItemProps) {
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
    <li className={dropTarget ? 'drop-target' : ''}>
      <span className="tnum">{index + 1}</span>
      <button
        type="button"
        className={`thumb${on ? ' on' : ''}${flash ? ' flash' : ''}`}
        aria-current={on}
        aria-label={`Слайд ${index + 1}`}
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
export function Thumbs({ slides, current, onSelect, onMove, flash }: Props) {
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

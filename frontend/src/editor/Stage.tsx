// Copyright (c) 2026 SLOPUS Team
import { useState, type ComponentProps } from 'react'
import type { CheckEntry, Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import { CheckMarks } from './CheckMarks'

export { CheckHint } from './CheckMarks'
import { useCursorLayout, useLocalCursor } from './cursorHooks'
import type { CursorHub } from './cursorHub'
import { LiveCursors } from './LiveCursors'
import { useSlideWheel } from './useSlideWheel'

export type { CursorHub } from './cursorHub'

type Props = {
  count: number
  onSelect: (index: number) => void
  cursors: CursorHub
  slide: Slide
  n: number
  edit: ComponentProps<typeof SlideView>['edit']
  // Значения этого слайда, не подтверждённые докладом.
  unconfirmed: CheckEntry[]
  onOpenCheck: (e: CheckEntry) => void
}

// Открытый слайд с правкой на месте и курсорами других участников поверх него.
// Курсоры лежат рядом со слайдом, а не внутри: их перерисовка не считается изменением текста.
export function Stage({ cursors, slide, n, edit, count, onSelect, unconfirmed, onOpenCheck }: Props) {
  const stage = useSlideWheel(n - 1, count, onSelect)
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  useLocalCursor(cursors, slide.id, box)
  const layout = useCursorLayout(cursors, slide.id, box)
  return (
    <div ref={stage} className="stage-frame">
      <div className="stage-slide">
        <div ref={setBox}>
          <SlideView key={slide.id} slide={slide} n={n} edit={edit} />
        </div>
        <CheckMarks root={box} entries={unconfirmed} onOpen={onOpenCheck} />
        <LiveCursors layout={layout} />
      </div>
    </div>
  )
}

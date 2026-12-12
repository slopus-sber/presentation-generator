import { useState, type ComponentProps } from 'react'
import type { Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import { useCursorLayout, useLocalCursor } from './cursorHooks'
import type { CursorHub } from './cursorHub'
import { LiveCursors } from './LiveCursors'

export type { CursorHub } from './cursorHub'

type Props = { cursors: CursorHub; slide: Slide; n: number; edit: ComponentProps<typeof SlideView>['edit'] }

// Открытый слайд с правкой на месте и курсорами других участников поверх него.
// Курсоры лежат рядом со слайдом, а не внутри: их перерисовка не считается изменением текста.
export function Stage({ cursors, slide, n, edit }: Props) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  useLocalCursor(cursors, slide.id, box)
  const layout = useCursorLayout(cursors, slide.id, box)
  return (
    <div className="stage-slide">
      <div ref={setBox}>
        <SlideView key={slide.id} slide={slide} n={n} edit={edit} />
      </div>
      <LiveCursors layout={layout} />
    </div>
  )
}

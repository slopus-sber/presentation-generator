// Copyright (c) 2026 SLOPUS Team
import { useState, type ComponentProps } from 'react'
import type { CheckEntry, Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import { CheckMarks } from './CheckMarks'

export { CheckHint } from './CheckMarks'
import { useCursorLayout, useLocalCursor } from './cursorHooks'
import type { CursorHub } from './cursorHub'
import { LiveCursors } from './LiveCursors'
import { TargetLayer } from './TargetLayer'
import type { Targets } from './useTargets'

export { PickHint } from './TargetLayer'
export type { Targets } from './useTargets'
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
  // Выделение для ассистента; нет — только просмотр.
  sel: Targets | undefined
}

// Открытый слайд с правкой на месте и курсорами других участников поверх него.
// Курсоры лежат рядом со слайдом, а не внутри: их перерисовка не считается изменением текста.
export function Stage({ cursors, slide, n, edit, count, onSelect, unconfirmed, onOpenCheck, sel }: Props) {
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
        {sel && <TargetLayer root={box} slide={slide} targets={sel.targets} picking={sel.picking} onToggle={sel.toggle} onRemove={sel.remove} />}
      </div>
    </div>
  )
}

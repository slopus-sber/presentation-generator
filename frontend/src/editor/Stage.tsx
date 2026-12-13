// Copyright (c) 2026 SLOPUS Team
import { useRef, useState, type ComponentProps } from 'react'
import type { CheckEntry, Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import { CheckMarks } from './CheckMarks'

export { CheckHint } from './CheckMarks'
import { useCursorLayout, useLocalCursor } from './cursorHooks'
import type { CursorHub } from './cursorHub'
import { LiveCursors } from './LiveCursors'
import { AgentCursor } from './liveParts'
import { TargetLayer, type Targets } from './TargetLayer'

export { PickHint } from './TargetLayer'
export type { Targets } from './TargetLayer'
import { useSlideWheel } from './useSlideWheel'

export type { CursorHub } from './cursorHub'

interface Properties {
  count: number
  onSelect: (index: number) => void
  cursors: CursorHub
  slide: Slide
  n: number
  edit: ComponentProps<typeof SlideView>['edit']
  // Значения этого слайда, не подтверждённые докладом.
  unconfirmed: CheckEntry[]
  onOpenCheck: (entry: CheckEntry) => void
  // Выделение для ассистента; нет — только просмотр.
  sel: Targets | undefined
  // Курсор ассистента над слайдом: думает над правкой или печатает её.
  agent: { label: string; typing: boolean } | undefined
}

// Открытый слайд с правкой на месте и курсорами других участников поверх него.
// Курсоры лежат рядом со слайдом, а не внутри: их перерисовка не считается изменением текста.
export function Stage({ cursors, slide, n, edit, count, onSelect, unconfirmed, onOpenCheck, sel, agent }: Readonly<Properties>) {
  const stage = useSlideWheel(n - 1, count, onSelect)
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  useLocalCursor(cursors, slide.id, box)
  const layout = useCursorLayout(cursors, slide.id, box)
  const frame = useRef<HTMLDivElement | null>(null)
  return (
    <div ref={stage} className="stage-frame">
      <div ref={frame} className="stage-slide">
        <div ref={setBox}>
          <SlideView key={slide.id} slide={slide} n={n} edit={edit} />
        </div>
        <CheckMarks root={box} entries={unconfirmed} onOpen={onOpenCheck} />
        <LiveCursors layout={layout} />
        {agent && <AgentCursor frame={frame} typing={agent.typing} label={agent.label} />}
        {sel && <TargetLayer root={box} slide={slide} targets={sel.targets} picking={sel.picking} onToggle={sel.toggle} onRemove={sel.remove} />}
      </div>
    </div>
  )
}

// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { Slide, Target } from '../api/types'
import { targetKey, targetLabel } from '../lib/targets'
import type { Targets } from './useTargets'

interface ChipProperties {
  label: string
  target: Target
  onRemove: (target: Target) => void
}

function TargetChip({ label, target, onRemove }: Readonly<ChipProperties>) {
  const remove = useCallback(() => {
    onRemove(target)
  }, [onRemove, target])
  return (
    <li className="tchip">
      <span>{label}</span>
      <button type="button" className="tchip-x" onClick={remove} aria-label={`Снять выделение: ${label}`} title="Снять выделение">
        ×
      </button>
    </li>
  )
}

// Над полем ввода: что выделено на слайдах — к этому относится просьба.
export function TargetChips({ slides, sel }: Readonly<{ slides: Slide[]; sel: Targets }>) {
  const items = sel.targets.flatMap(target => {
    const label = targetLabel(slides, target)
    if (label === undefined) {
      return []
    }
    return [{ target, label }]
  })
  if (items.length === 0) {
    return false
  }
  return (
    <div className="chat-targets">
      <div className="chat-targets-head">
        <span>Просьба относится к выделенному</span>
        <button type="button" className="linkbtn" onClick={sel.clear}>
          Снять всё
        </button>
      </div>
      <ul>
        {items.map(({ target, label }) => (
          <TargetChip key={targetKey(target)} label={label} target={target} onRemove={sel.remove} />
        ))}
      </ul>
    </div>
  )
}

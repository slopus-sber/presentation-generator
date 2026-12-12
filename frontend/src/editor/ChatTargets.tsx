// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { Slide, Target } from '../api/types'
import { targetKey, targetLabel } from '../lib/targets'
import type { Targets } from './useTargets'

function TargetChip({ label, target, onRemove }: { label: string; target: Target; onRemove: (t: Target) => void }) {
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
export function TargetChips({ slides, sel }: { slides: Slide[]; sel: Targets }) {
  const items = sel.targets.flatMap((t) => {
    const label = targetLabel(slides, t)
    return label === undefined ? [] : [{ t, label }]
  })
  if (items.length === 0) {
    return null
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
        {items.map(({ t, label }) => (
          <TargetChip key={targetKey(t)} label={label} target={t} onRemove={sel.remove} />
        ))}
      </ul>
    </div>
  )
}

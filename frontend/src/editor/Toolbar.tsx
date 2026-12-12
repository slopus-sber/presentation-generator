import { useEffect, useRef, useState } from 'react'
import type { Slide, SlideKind } from '../api/types'
import { KIND_ITEMS, KIND_LABEL } from '../lib/ops'

const TEXT_KINDS: SlideKind[] = ['bullets', 'section', 'statement']
const VISUAL_KINDS: SlideKind[] = ['kpi', 'chart', 'progress', 'compare', 'focus', 'timeline', 'process', 'cards']
const CONVERTIBLE: SlideKind[] = [...TEXT_KINDS, ...VISUAL_KINDS, 'title', 'closing']

type Props = {
  slide: Slide | null
  index: number
  count: number
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  onAdd: (kind: SlideKind) => void
  onDuplicate: () => void
  onDelete: () => void
  onMove: (delta: number) => void
  onKind: (kind: SlideKind) => void
  onAddItem: () => void
  onUndo: () => void
  onRedo: () => void
  disabled: boolean
}

function AddMenu({ onAdd, disabled }: { onAdd: (k: SlideKind) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return (
    <div className="menu-wrap" ref={ref}>
      <button type="button" className="tool primary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} disabled={disabled}>
        <span className="ico plus" aria-hidden="true" />
        Слайд
      </button>
      {open && (
        <div className="menu kinds" role="menu">
          {[
            ['Текст', TEXT_KINDS],
            ['Схемы и диаграммы', VISUAL_KINDS],
          ].map(([group, kinds]) => (
            <div key={group as string} className="menu-group" role="group" aria-label={group as string}>
              <span className="menu-head">{group as string}</span>
              {(kinds as SlideKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onAdd(k)
                    setOpen(false)
                  }}
                >
                  <span className={`kind-ico k-${k}`} aria-hidden="true" />
                  {KIND_LABEL[k]}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Панель инструментов редактора: действия над текущим слайдом, отмена и повтор.
export function Toolbar(p: Props) {
  const s = p.slide
  const spec = s ? KIND_ITEMS[s.kind] : undefined
  const canItems = !!spec && spec.max > spec.min
  const itemsFull = !!spec && !!s && s.items.length >= spec.max
  return (
    <div className="toolbar" role="toolbar" aria-label="Панель инструментов">
      <div className="tgroup">
        <button type="button" className="tool" onClick={p.onUndo} disabled={!p.canUndo} title={p.undoLabel ? `Отменить: ${p.undoLabel} (Ctrl+Z)` : 'Отменить (Ctrl+Z)'}>
          <span className="ico undo" aria-hidden="true" />
          <span className="tlabel">Отменить</span>
        </button>
        <button type="button" className="tool" onClick={p.onRedo} disabled={!p.canRedo} title="Повторить (Ctrl+Shift+Z)">
          <span className="ico redo" aria-hidden="true" />
          <span className="tlabel">Повторить</span>
        </button>
      </div>
      <div className="tgroup">
        <AddMenu onAdd={p.onAdd} disabled={p.disabled} />
        <button type="button" className="tool" onClick={p.onDuplicate} disabled={p.disabled || !s}>
          <span className="ico copy" aria-hidden="true" />
          <span className="tlabel">Дублировать</span>
        </button>
        <button type="button" className="tool" onClick={() => p.onMove(-1)} disabled={p.disabled || p.index <= 0} title="Переместить слайд выше" aria-label="Переместить слайд выше">
          <span className="ico up" aria-hidden="true" />
          <span className="sr">Выше</span>
        </button>
        <button type="button" className="tool" onClick={() => p.onMove(1)} disabled={p.disabled || p.index >= p.count - 1} title="Переместить слайд ниже" aria-label="Переместить слайд ниже">
          <span className="ico down" aria-hidden="true" />
          <span className="sr">Ниже</span>
        </button>
        <button type="button" className="tool danger" onClick={p.onDelete} disabled={p.disabled || p.count <= 1}>
          <span className="ico trash" aria-hidden="true" />
          <span className="tlabel">Удалить</span>
        </button>
      </div>
      <div className="tgroup">
        <label className="tool select">
          <span className="tlabel">Вид слайда</span>
          <select value={s?.kind ?? 'bullets'} onChange={(e) => p.onKind(e.target.value as SlideKind)} disabled={p.disabled || !s} aria-label="Тип слайда">
            <optgroup label="Текст">
              {CONVERTIBLE.filter((k) => !VISUAL_KINDS.includes(k)).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </optgroup>
            <optgroup label="Схемы и диаграммы">
              {VISUAL_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <button type="button" className="tool" onClick={p.onAddItem} disabled={p.disabled || !canItems || !!itemsFull} title={itemsFull ? 'На слайде уже максимум пунктов' : undefined}>
          <span className="ico list" aria-hidden="true" />
          <span className="tlabel">{spec?.add ?? 'Добавить пункт'}</span>
        </button>
      </div>
    </div>
  )
}

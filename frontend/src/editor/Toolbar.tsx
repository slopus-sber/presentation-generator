import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import type { Slide, SlideKind, Transition } from '../api/types'
import { KIND_LABEL, MAX_ITEMS } from '../lib/ops'

const ADDABLE: SlideKind[] = ['bullets', 'kpi', 'section', 'statement']
const TRANSITIONS: [Transition, string][] = [
  ['none', 'Без эффекта'],
  ['fade', 'Плавно'],
  ['cover', 'Наплыв'],
  ['wipe', 'Стирание'],
]
const CONVERTIBLE: SlideKind[] = ['bullets', 'kpi', 'section', 'statement', 'title', 'closing']

type Props = {
  slide: Slide | null
  index: number
  count: number
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string | undefined
  onAdd: (kind: SlideKind) => void
  onDuplicate: () => void
  onDelete: () => void
  onMove: (delta: number) => void
  onKind: (kind: SlideKind) => void
  onTransition: (transition: Transition) => void
  onAddItem: () => void
  onUndo: () => void
  onRedo: () => void
  disabled: boolean
}

function AddMenu({ onAdd, disabled }: { onAdd: (k: SlideKind) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) {
      return
    }
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) {
        setOpen(false)
      }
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
      <button type="button" className="tool primary" aria-haspopup="menu" aria-expanded={open} onClick={() =>{  setOpen(!open); }} disabled={disabled}>
        <span className="ico plus" aria-hidden="true" />
        Слайд
      </button>
      {open && (
        <div className="menu" role="menu">
          {ADDABLE.map((k) => (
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
      )}
    </div>
  )
}

function TransitionSelect({ slide, disabled, onTransition }: Pick<Props, 'slide' | 'disabled' | 'onTransition'>) {
  const change = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    const option = TRANSITIONS[event.target.selectedIndex]
    if (option) {
      onTransition(option[0])
    }
  }, [onTransition])
  return (
    <label className="tool select">
      Переход
      <select aria-label="Переход к слайду" value={slide?.transition ?? 'none'} disabled={disabled || !slide} onChange={change}>
        {TRANSITIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  )
}

// Панель инструментов редактора: действия над текущим слайдом, отмена и повтор.
export function Toolbar(p: Props) {
  const s = p.slide
  const canItems = s && (s.kind === 'bullets' || s.kind === 'kpi')
  const itemsFull = s && s.items.length >= (s.kind === 'kpi' ? MAX_ITEMS.kpi : MAX_ITEMS.bullets)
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
        <button type="button" className="tool" onClick={p.onDuplicate} disabled={p.disabled || !s} title="Дублировать слайд">
          <span className="ico copy" aria-hidden="true" />
          <span className="tlabel">Дублировать</span>
        </button>
        <button type="button" className="tool" onClick={() =>{  p.onMove(-1); }} disabled={p.disabled || p.index <= 0} title="Переместить слайд выше" aria-label="Переместить слайд выше">
          <span className="ico up" aria-hidden="true" />
          <span className="sr">Выше</span>
        </button>
        <button type="button" className="tool" onClick={() =>{  p.onMove(1); }} disabled={p.disabled || p.index >= p.count - 1} title="Переместить слайд ниже" aria-label="Переместить слайд ниже">
          <span className="ico down" aria-hidden="true" />
          <span className="sr">Ниже</span>
        </button>
        <button type="button" className="tool danger" onClick={p.onDelete} disabled={p.disabled || p.count <= 1} title="Удалить слайд">
          <span className="ico trash" aria-hidden="true" />
          <span className="tlabel">Удалить</span>
        </button>
      </div>
      <div className="tgroup">
        <label className="tool select">
          <span className="tlabel">Вид слайда</span>
          <select value={s?.kind ?? 'bullets'} onChange={(e) =>{  p.onKind(e.target.value as SlideKind); }} disabled={p.disabled || !s} aria-label="Тип слайда">
            {CONVERTIBLE.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <TransitionSelect slide={s} disabled={p.disabled} onTransition={p.onTransition} />
      </div>
      <div className="tgroup">
        <button type="button" className="tool" onClick={p.onAddItem} disabled={p.disabled || !canItems || !!itemsFull} title={itemsFull ? 'На слайде уже максимум пунктов' : s?.kind === 'kpi' ? 'Добавить цифру' : 'Добавить пункт'}>
          <span className="ico list" aria-hidden="true" />
          <span className="tlabel">{s?.kind === 'kpi' ? 'Добавить цифру' : 'Добавить пункт'}</span>
        </button>
      </div>
    </div>
  )
}

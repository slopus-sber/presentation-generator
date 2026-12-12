import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import type { Slide, SlideKind, Transition } from '../api/types'
import { KIND_ITEMS, KIND_LABEL } from '../lib/ops'
import { useDismiss } from '../lib/useDismiss'

const TEXT_KINDS: SlideKind[] = ['bullets', 'columns', 'statement', 'section']
const VISUAL_KINDS: SlideKind[] = ['kpi', 'chart', 'pie', 'progress', 'compare', 'focus', 'timeline', 'process', 'cards']
// Меню «+ Слайд»: текстовые виды и схемы
const KIND_GROUPS: [string, SlideKind[]][] = [
  ['Текст', TEXT_KINDS],
  ['Схемы и диаграммы', VISUAL_KINDS],
]
// Вид слайда в выпадающем списке: текстовые, титул и финал — отдельно от схем
const KIND_OPTIONS: [string, SlideKind[]][] = [
  ['Текст', [...TEXT_KINDS, 'title', 'closing']],
  ['Схемы и диаграммы', VISUAL_KINDS],
]
// Порядок пунктов списка целиком: по нему selectedIndex переводится в вид слайда
const CONVERTIBLE: SlideKind[] = KIND_OPTIONS.flatMap(([, kinds]) => kinds)
const TRANSITIONS: [Transition, string][] = [
  ['none', 'Без эффекта'],
  ['fade', 'Плавно'],
  ['cover', 'Наплыв'],
  ['wipe', 'Стирание'],
]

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

function AddItem({ kind, onPick }: { kind: SlideKind; onPick: (k: SlideKind) => void }) {
  const click = useCallback(() => {
    onPick(kind)
  }, [onPick, kind])
  return (
    <button type="button" role="menuitem" onClick={click}>
      <span className={`kind-ico k-${kind}`} aria-hidden="true" />
      {KIND_LABEL[kind]}
    </button>
  )
}

function AddMenu({ onAdd, disabled }: { onAdd: (k: SlideKind) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
  }, [])
  useDismiss(open, ref, close)
  const toggle = useCallback(() => {
    setOpen((o) => !o)
  }, [])
  const pick = useCallback(
    (k: SlideKind) => {
      onAdd(k)
      setOpen(false)
    },
    [onAdd],
  )
  return (
    <div className="menu-wrap" ref={ref}>
      <button type="button" className="tool primary" aria-haspopup="menu" aria-expanded={open} onClick={toggle} disabled={disabled}>
        <span className="ico plus" aria-hidden="true" />
        {'Слайд'}
      </button>
      {open && (
        <div className="menu kinds" role="menu">
          {KIND_GROUPS.map(([group, kinds]) => (
            <div key={group} className="menu-group">
              <span className="menu-head">{group}</span>
              {kinds.map((k) => (
                <AddItem key={k} kind={k} onPick={pick} />
              ))}
            </div>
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
      {'Переход'}
      <select aria-label="Переход к слайду" value={slide?.transition ?? 'none'} disabled={disabled || slide === null} onChange={change}>
        {TRANSITIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  )
}

function KindSelect({ slide, disabled, onKind }: Pick<Props, 'slide' | 'disabled' | 'onKind'>) {
  const change = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const kind = CONVERTIBLE[event.target.selectedIndex]
      if (kind !== undefined) {
        onKind(kind)
      }
    },
    [onKind],
  )
  return (
    <label className="tool select">
      <span className="tlabel">Вид слайда</span>
      <select value={slide?.kind ?? 'bullets'} onChange={change} disabled={disabled || slide === null} aria-label="Тип слайда">
        {KIND_OPTIONS.map(([group, kinds]) => (
          <optgroup key={group} label={group}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  )
}

function SlideActions(p: Pick<Props, 'slide' | 'index' | 'count' | 'disabled' | 'onAdd' | 'onDuplicate' | 'onDelete' | 'onMove'>) {
  const { onMove } = p
  const up = useCallback(() => {
    onMove(-1)
  }, [onMove])
  const down = useCallback(() => {
    onMove(1)
  }, [onMove])
  return (
    <div className="tgroup">
      <AddMenu onAdd={p.onAdd} disabled={p.disabled} />
      <button type="button" className="tool" onClick={p.onDuplicate} disabled={p.disabled || p.slide === null} title="Дублировать слайд">
        <span className="ico copy" aria-hidden="true" />
        <span className="tlabel">Дублировать</span>
      </button>
      <button type="button" className="tool" onClick={up} disabled={p.disabled || p.index <= 0} title="Переместить слайд выше" aria-label="Переместить слайд выше">
        <span className="ico up" aria-hidden="true" />
        <span className="sr">Выше</span>
      </button>
      <button type="button" className="tool" onClick={down} disabled={p.disabled || p.index >= p.count - 1} title="Переместить слайд ниже" aria-label="Переместить слайд ниже">
        <span className="ico down" aria-hidden="true" />
        <span className="sr">Ниже</span>
      </button>
      <button type="button" className="tool danger" onClick={p.onDelete} disabled={p.disabled || p.count <= 1} title="Удалить слайд">
        <span className="ico trash" aria-hidden="true" />
        <span className="tlabel">Удалить</span>
      </button>
    </div>
  )
}

// Панель инструментов редактора: действия над текущим слайдом, отмена и повтор.
export function Toolbar(p: Props) {
  const s = p.slide
  const spec = s === null ? undefined : KIND_ITEMS[s.kind]
  const canItems = spec !== undefined && spec.max > spec.min
  const itemsFull = spec !== undefined && s !== null && s.items.length >= spec.max
  const undoTitle = p.undoLabel === undefined || p.undoLabel === '' ? 'Отменить (Ctrl+Z)' : `Отменить: ${p.undoLabel} (Ctrl+Z)`
  const itemLabel = spec?.add ?? 'Добавить пункт'
  return (
    <div className="toolbar" role="toolbar" aria-label="Панель инструментов">
      <div className="tgroup">
        <button type="button" className="tool" onClick={p.onUndo} disabled={!p.canUndo} title={undoTitle}>
          <span className="ico undo" aria-hidden="true" />
          <span className="tlabel">Отменить</span>
        </button>
        <button type="button" className="tool" onClick={p.onRedo} disabled={!p.canRedo} title="Повторить (Ctrl+Shift+Z)">
          <span className="ico redo" aria-hidden="true" />
          <span className="tlabel">Повторить</span>
        </button>
      </div>
      <SlideActions {...p} />
      <div className="tgroup">
        <KindSelect slide={s} disabled={p.disabled} onKind={p.onKind} />
        <TransitionSelect slide={s} disabled={p.disabled} onTransition={p.onTransition} />
      </div>
      <div className="tgroup">
        <button type="button" className="tool" onClick={p.onAddItem} disabled={p.disabled || !canItems || itemsFull} title={itemsFull ? 'На слайде уже максимум пунктов' : itemLabel}>
          <span className="ico list" aria-hidden="true" />
          <span className="tlabel">{itemLabel}</span>
        </button>
      </div>
    </div>
  )
}

// Copyright (c) 2026 SLOPUS Team
import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import type { Slide, SlideKind, Transition } from '../api/types'
import { classes } from '../components/slide-classes'
import { KIND_LABEL } from '../lib/ops'
import { useDismiss } from '../lib/useDismiss'

// Меню «+ Слайд»: виды по назначению
const KIND_GROUPS: [string, SlideKind[]][] = [
  ['Текст', ['bullets', 'checklist', 'chevrons', 'columns', 'statement', 'quote', 'section']],
  ['Цифры', ['kpi', 'blocks', 'focus', 'compare', 'progress', 'table']],
  ['Диаграммы', ['chart', 'line', 'pie', 'insights']],
  ['Схемы', ['timeline', 'process', 'cards']],
]
const TRANSITIONS: [Transition, string][] = [
  ['none', 'Без эффекта'],
  ['fade', 'Плавно'],
  ['cover', 'Наплыв'],
  ['wipe', 'Стирание'],
]

interface Properties {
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
  onTransition: (transition: Transition) => void
  onUndo: () => void
  onRedo: () => void
  disabled: boolean
  // Режим выделения элементов слайда для ассистента.
  picking: boolean
  onTogglePicking: () => void
}

function AddItem({ kind, onPick }: Readonly<{ kind: SlideKind; onPick: (k: SlideKind) => void }>) {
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

function AddMenu({ onAdd, disabled }: Readonly<{ onAdd: (k: SlideKind) => void; disabled: boolean }>) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
  }, [])
  useDismiss(open, menu, close)
  const toggle = useCallback(() => {
    setOpen(o => !o)
  }, [])
  const pick = useCallback(
    (k: SlideKind) => {
      onAdd(k)
      setOpen(false)
    },
    [onAdd],
  )
  return (
    <div className="menu-wrap" ref={menu}>
      <button type="button" className="tool primary" aria-label="Добавить слайд" aria-haspopup="menu" aria-expanded={open} onClick={toggle} disabled={disabled} title="Новый слайд появится после открытого">
        <span className="ico plus" aria-hidden="true" />
        {'Слайд'}
      </button>
      {open && (
        <div className="menu kinds" role="menu">
          {KIND_GROUPS.map(([group, kinds]) => (
            <div key={group} className="menu-group">
              <span className="menu-head">{group}</span>
              {kinds.map(k => (
                <AddItem key={k} kind={k} onPick={pick} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function TransitionSelect({ slide, disabled, onTransition }: Readonly<Pick<Properties, 'slide' | 'disabled' | 'onTransition'>>) {
  const change = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    const option = TRANSITIONS[event.target.selectedIndex]
    if (option) {
      onTransition(option[0])
    }
  }, [onTransition])
  return (
    <label className="tool select" title="Как слайд появляется при показе и в PowerPoint">
      {'Переход'}
      <select aria-label="Переход к слайду" value={slide?.transition ?? 'none'} disabled={disabled || slide === null} onChange={change}>
        {TRANSITIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  )
}

// Вид текущего слайда — только для справки: сменить его нельзя, другой вид — это новый слайд.
function KindBadge({ slide }: Readonly<{ slide: Slide | null }>) {
  if (slide === null) {
    return false
  }
  return (
    <span className="kind-badge" title="Вид слайда не меняется. Нужен другой вид — добавьте новый слайд кнопкой «Слайд».">
      <span className="tlabel">Вид слайда:</span>
      <b>{KIND_LABEL[slide.kind]}</b>
    </span>
  )
}

function SlideActions(p: Readonly<Pick<Properties, 'slide' | 'index' | 'count' | 'disabled' | 'onDuplicate' | 'onDelete' | 'onMove'>>) {
  const { onMove } = p
  const up = useCallback(() => {
    onMove(-1)
  }, [onMove])
  const down = useCallback(() => {
    onMove(1)
  }, [onMove])
  return (
    <div className="tgroup">
      <span className="slide-pos">
        Слайд {p.index + 1} из {p.count}
      </span>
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
function undoTitle(label: string | undefined): string {
  if (label === undefined || label === '') {
    return 'Отменить (Ctrl+Z)'
  }
  return `Отменить: ${label} (Ctrl+Z)`
}

export function Toolbar(p: Readonly<Properties>) {
  const s = p.slide
  return (
    <div className="toolbar" role="toolbar" aria-label="Панель инструментов">
      <div className="tgroup">
        <button type="button" className="tool" onClick={p.onUndo} disabled={!p.canUndo} title={undoTitle(p.undoLabel)}>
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
      </div>
      <div className="tgroup">
        <button
          type="button"
          className={classes('tool', p.picking && 'on')}
          onClick={p.onTogglePicking}
          disabled={p.disabled || p.slide === null}
          aria-pressed={p.picking}
          title="Выделить на слайде, что изменить, и написать просьбу ассистенту (Esc — выйти)"
        >
          <span className="ico pick" aria-hidden="true" />
          <span className="tlabel">Выделить для ассистента</span>
        </button>
      </div>
      <SlideActions {...p} />
      <div className="tgroup">
        <KindBadge slide={s} />
        <TransitionSelect slide={s} disabled={p.disabled} onTransition={p.onTransition} />
      </div>
    </div>
  )
}

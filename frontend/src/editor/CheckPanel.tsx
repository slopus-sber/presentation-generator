// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useRef } from 'react'
import type { CheckEntry, CheckReport } from '../api/types'
import { KIND_LABEL, entryKey } from '../lib/check'
import { plural } from '../lib/plural'

// Отчёт проверки: что на слайдах не подтверждено докладом и почему, ниже — что подтверждено
// и каким фрагментом доклада. Отметки на слайдах и этот отчёт описывают одно и то же.

type Props = {
  report: CheckReport | null
  entries: CheckEntry[]
  focus: string | null
  onSelect: (slideIndex: number) => void
  onClose: () => void
}

function Summary({ report, total, bad }: { report: CheckReport | null; total: number; bad: number }) {
  if (!report) {
    return <p className="check-sum">Проверка цифр, дат и фамилий появится у новых презентаций. Чтобы проверить эту, создайте её заново из того же доклада.</p>
  }
  if (!report.has_report) {
    return (
      <p className="check-sum warn">
        Презентация составлена по теме, без доклада: цифры, даты и фамилии сверить не с чем. Все они отмечены «не подтверждено» — проверьте их сами.
      </p>
    )
  }
  if (total === 0) {
    return <p className="check-sum">На слайдах нет цифр, дат и фамилий — проверять нечего.</p>
  }
  const checked = `Сверили с докладом ${String(total)} ${plural(total, ['значение', 'значения', 'значений'])}: цифры, даты и фамилии.`
  if (bad === 0) {
    return <p className="check-sum ok">{checked} Всё, что на слайдах, есть в докладе.</p>
  }
  return (
    <p className="check-sum warn">
      {checked} Не подтверждено: {bad}. Исправьте значение на слайде или убедитесь, что оно верное, — отметка пропадёт, когда значение совпадёт с докладом.
    </p>
  )
}

function Entry({ e, focused, onSelect }: { e: CheckEntry; focused: boolean; onSelect: (i: number) => void }) {
  const ref = useRef<HTMLLIElement>(null)
  const select = useCallback(() => {
    onSelect(e.slide - 1)
  }, [onSelect, e.slide])
  useEffect(() => {
    if (focused) {
      ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [focused])
  return (
    <li ref={ref}>
      <button type="button" className={`check-row${e.ok ? ' ok' : ''}${focused ? ' focus' : ''}`} onClick={select}>
        <span className="check-val">{e.text}</span>
        <span className="check-kind">
          {KIND_LABEL[e.kind]} · слайд {e.slide}
        </span>
        <span className="check-note">{e.note}</span>
        {e.quote !== '' && <q className="check-quote">{e.quote}</q>}
      </button>
    </li>
  )
}

export function CheckPanel({ report, entries, focus, onSelect, onClose }: Props) {
  const bad = entries.filter((e) => !e.ok)
  const good = entries.filter((e) => e.ok)
  return (
    <aside className="chat check" aria-label="Проверка по докладу">
      <div className="chat-head">
        <h2>Проверка по докладу</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Скрыть проверку" title="Скрыть проверку">
          <span className="ico close" aria-hidden="true" />
        </button>
      </div>
      <div className="check-body">
        <Summary report={report} total={entries.length} bad={bad.length} />
        {bad.length > 0 && (
          <>
            <h3 className="check-h">Не подтверждено</h3>
            <ul className="check-list">
              {bad.map((e) => (
                <Entry key={entryKey(e)} e={e} focused={focus === entryKey(e)} onSelect={onSelect} />
              ))}
            </ul>
          </>
        )}
        {good.length > 0 && (
          <details className="check-more">
            <summary>
              Подтверждено докладом: {good.length}
            </summary>
            <p className="check-hint">У каждого значения — фрагмент доклада, откуда оно взято.</p>
            <ul className="check-list">
              {good.map((e) => (
                <Entry key={entryKey(e)} e={e} focused={focus === entryKey(e)} onSelect={onSelect} />
              ))}
            </ul>
          </details>
        )}
      </div>
    </aside>
  )
}

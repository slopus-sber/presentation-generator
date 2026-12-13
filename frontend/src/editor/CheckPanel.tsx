// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useRef, type ChangeEvent } from 'react'
import type { CheckEntry, CheckReport } from '../api/types'
import { KIND_LABEL, entryKey } from '../lib/check'
import { classes } from '../components/slide-classes'
import { plural } from '../lib/plural'

// Отчёт проверки: что на слайдах не подтверждено докладом и почему, ниже — что подтверждено
// и каким фрагментом доклада. Отметки на слайдах и этот отчёт описывают одно и то же.

interface Properties {
  report: CheckReport | null
  entries: CheckEntry[]
  focus: string | null
  readOnly: boolean
  // Запрос на включение или выключение ещё идёт.
  switching: boolean
  onSwitch: (enabled: boolean) => Promise<void>
  onSelect: (slideIndex: number) => void
  onClose: () => void
}

function Summary({ report, total, bad }: Readonly<{ report: CheckReport | null; total: number; bad: number }>) {
  if (!report) {
    return <p className="check-sum">Проверка цифр, дат и фамилий появится у новых презентаций. Чтобы проверить эту, создайте её заново из того же доклада.</p>
  }
  if (!report.enabled) {
    return <OffSummary hasReport={report.has_report} />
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

function OffSummary({ hasReport }: Readonly<{ hasReport: boolean }>) {
  if (!hasReport) {
    return (
      <p className="check-sum">
        Проверка выключена: презентация составлена по теме, без доклада, — сверять цифры, даты и фамилии не с чем. Если включить её, все они будут отмечены «не подтверждено», чтобы вы проверили их сами.
      </p>
    )
  }
  return <p className="check-sum">Проверка выключена: цифры, даты и фамилии на слайдах не сверяются с докладом. Включите её, чтобы увидеть, что не подтверждено.</p>
}

// Переключатель проверки. У презентаций, созданных до проверки, его нет: сверять не по чему.
function CheckSwitch({ enabled, disabled, onSwitch }: Readonly<{ enabled: boolean; disabled: boolean; onSwitch: (enabled: boolean) => Promise<void> }>) {
  const change = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      void onSwitch(event.target.checked)
    },
    [onSwitch],
  )
  return (
    <label className={classes('check-switch', disabled && 'disabled')}>
      <input className="check-switch-input" type="checkbox" role="switch" checked={enabled} aria-checked={enabled} disabled={disabled} onChange={change} />
      <span className="check-switch-track" aria-hidden="true" />
      <span>Сверять цифры, даты и фамилии с докладом</span>
    </label>
  )
}

function Entry({ entry, focused, onSelect }: Readonly<{ entry: CheckEntry; focused: boolean; onSelect: (index: number) => void }>) {
  const row = useRef<HTMLLIElement>(null)
  const select = useCallback(() => {
    onSelect(entry.slide - 1)
  }, [onSelect, entry.slide])
  useEffect(() => {
    if (focused) {
      row.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [focused])
  return (
    <li ref={row}>
      <button type="button" className={classes('check-row', entry.ok && 'ok', focused && 'focus')} onClick={select}>
        <span className="check-val">{entry.text}</span>
        <span className="check-kind">
          {KIND_LABEL[entry.kind]} · слайд {entry.slide}
        </span>
        <span className="check-note">{entry.note}</span>
        {entry.quote !== '' && <q className="check-quote">{entry.quote}</q>}
      </button>
    </li>
  )
}

export function CheckPanel({ report, entries, focus, readOnly, switching, onSwitch, onSelect, onClose }: Readonly<Properties>) {
  const bad = entries.filter(entry => !entry.ok)
  const good = entries.filter(entry => entry.ok)
  return (
    <aside className="chat check" aria-label="Проверка по докладу">
      <div className="chat-head">
        <h2>Проверка по докладу</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Скрыть проверку" title="Скрыть проверку">
          <span className="ico close" aria-hidden="true" />
        </button>
      </div>
      <div className="check-body">
        {report && <CheckSwitch enabled={report.enabled} disabled={readOnly || switching} onSwitch={onSwitch} />}
        <Summary report={report} total={entries.length} bad={bad.length} />
        {bad.length > 0 && (
          <>
            <h3 className="check-h">Не подтверждено</h3>
            <ul className="check-list">
              {bad.map(entry => (
                <Entry key={entryKey(entry)} entry={entry} focused={focus === entryKey(entry)} onSelect={onSelect} />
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
              {good.map(entry => (
                <Entry key={entryKey(entry)} entry={entry} focused={focus === entryKey(entry)} onSelect={onSelect} />
              ))}
            </ul>
          </details>
        )}
      </div>
    </aside>
  )
}

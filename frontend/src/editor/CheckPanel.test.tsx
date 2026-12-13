// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CheckEntry, CheckReport } from '../api/types'
import { entryKey } from '../lib/check'
import { CheckPanel } from './CheckPanel'

function entry(slide: number, text: string, ok: boolean, quote = ''): CheckEntry {
  return { slide_id: `s${String(slide)}`, slide, item_id: null, part: 'title', cell: null, start: 0, end: text.length, kind: 'number', text, ok, note: ok ? 'есть в докладе' : 'в докладе нет', quote }
}

const BAD = entry(2, '15 школ', false)
const GOOD = entry(3, '7 садов', true, 'открыто 7 садов')
const ENTRIES = [BAD, GOOD]
const REPORT: CheckReport = { revision: 1, has_report: true, enabled: true, entries: ENTRIES }
const TOPIC: CheckReport = { ...REPORT, has_report: false }
const OFF: CheckReport = { ...REPORT, enabled: false, entries: [] }
const TOPIC_OFF: CheckReport = { ...OFF, has_report: false }
const NONE: CheckEntry[] = []
const ONLY_GOOD = [GOOD]
const onSelect = vi.fn<(index: number) => void>()
const onClose = vi.fn<() => void>()
const onSwitch = vi.fn<(enabled: boolean) => Promise<void>>(async () => {})
const SWITCH = { readOnly: false, switching: false, onSwitch }

afterEach(() => {
  cleanup()
  onSelect.mockClear()
  onSwitch.mockClear()
})

describe('CheckPanel: сводка', () => {
  it('без отчёта, без доклада и без значений — свои пояснения', () => {
    const { rerender } = render(<CheckPanel report={null} entries={NONE} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByText(/появится у новых презентаций/u)).toBeTruthy()
    rerender(<CheckPanel report={TOPIC} entries={NONE} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByText(/без доклада/u).className).toBe('check-sum warn')
    rerender(<CheckPanel report={REPORT} entries={NONE} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByText(/проверять нечего/u)).toBeTruthy()
  })

  it('всё подтверждено или есть неподтверждённые', () => {
    const { rerender } = render(<CheckPanel report={REPORT} entries={ONLY_GOOD} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByText(/Всё, что на слайдах, есть в докладе/u).className).toBe('check-sum ok')
    expect(screen.queryByText('Не подтверждено')).toBeNull()
    rerender(<CheckPanel report={REPORT} entries={ENTRIES} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByText(/Сверили с докладом 2 значения/u).textContent).toContain('Не подтверждено: 1')
  })
})

describe('CheckPanel: переключатель', () => {
  it('выключенная проверка объясняет, почему, и не показывает записей', () => {
    const { rerender } = render(<CheckPanel report={TOPIC_OFF} entries={NONE} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByRole('switch')).toHaveProperty('checked', false)
    expect(screen.getByText(/Проверка выключена: презентация составлена по теме/u)).toBeTruthy()
    rerender(<CheckPanel report={OFF} entries={NONE} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByText(/Проверка выключена: цифры, даты и фамилии на слайдах не сверяются/u)).toBeTruthy()
    expect(screen.queryByText('Не подтверждено')).toBeNull()
  })

  it('включает и выключает проверку', () => {
    const { rerender } = render(<CheckPanel report={OFF} entries={NONE} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Сверять цифры, даты и фамилии с докладом' }))
    expect(onSwitch).toHaveBeenCalledWith(true)
    rerender(<CheckPanel report={REPORT} entries={ENTRIES} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByRole('switch')).toHaveProperty('checked', true)
    fireEvent.click(screen.getByRole('switch'))
    expect(onSwitch).toHaveBeenLastCalledWith(false)
  })

  it('недоступен при просмотре и пока идёт запрос; без отчёта его нет', () => {
    const { rerender } = render(<CheckPanel report={REPORT} entries={ENTRIES} focus={null} {...SWITCH} readOnly onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByRole('switch')).toHaveProperty('disabled', true)
    rerender(<CheckPanel report={REPORT} entries={ENTRIES} focus={null} {...SWITCH} switching onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByRole('switch')).toHaveProperty('disabled', true)
    rerender(<CheckPanel report={null} entries={NONE} focus={null} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    expect(screen.queryByRole('switch')).toBeNull()
  })
})

describe('CheckPanel: записи', () => {
  it('щелчок ведёт на слайд, подтверждённые — с фрагментом доклада, фокус выделен и прокручен', () => {
    const scroll = vi.fn<() => void>()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: scroll, configurable: true })
    render(<CheckPanel report={REPORT} entries={ENTRIES} focus={entryKey(BAD)} {...SWITCH} onSelect={onSelect} onClose={onClose} />)
    const bad = screen.getByText('15 школ').closest('button')
    expect(bad?.className).toBe('check-row focus')
    expect(scroll).toHaveBeenCalledTimes(1)
    if (bad) {
      fireEvent.click(bad)
    }
    expect(onSelect).toHaveBeenCalledWith(1)
    expect(screen.getByText('7 садов').closest('button')?.className).toBe('check-row ok')
    expect(screen.getByText('открыто 7 садов').tagName).toBe('Q')
    expect(screen.getByText('Подтверждено докладом: 1')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Скрыть проверку'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

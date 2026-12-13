// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ExportFormat, ExportTarget, YandexStatus } from '../api/types'
import { ExportMenu } from './ExportMenu'

const CONNECTED: YandexStatus = { available: true, connected: true, login: 'ivanov' }

function menu(exporting: ExportTarget | null = null, disk: YandexStatus | null = null) {
  const handlers = {
    onExport: vi.fn<(format: ExportFormat) => void>(),
    onDisk: vi.fn<() => void>(),
    onDiskDisconnect: vi.fn<() => void>(),
  }
  render(<ExportMenu exporting={exporting} disabled={false} disk={disk} {...handlers} />)
  return handlers
}

const opener = () => screen.getByRole('button', { name: /Скачать|Готовим|Сохраняем/u })

function openMenu() {
  fireEvent.click(opener())
}

afterEach(() => {
  cleanup()
})

describe('ExportMenu', () => {
  it('выбор формата закрывает меню и запускает выгрузку', () => {
    const { onExport } = menu()
    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'PDF: Для печати и рассылки' }))
    expect(onExport).toHaveBeenCalledWith('pdf')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('пока файл готовится, кнопка занята и говорит, что происходит', () => {
    menu('disk')
    expect(opener().textContent).toBe('Сохраняем на Диск…')
    expect(opener()).toHaveProperty('disabled', true)
  })

  it('без входа в Яндекс предлагает войти; отключать нечего', () => {
    const { onDisk } = menu()
    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'На Яндекс Диск: Войти через Яндекс и сохранить презентацию' }))
    expect(onDisk).toHaveBeenCalledOnce()
    openMenu()
    expect(screen.queryByRole('menuitem', { name: 'Отключить Яндекс Диск' })).toBeNull()
  })

  it('с подключённым Диском показывает логин и даёт отключить', () => {
    const { onDiskDisconnect } = menu(null, CONNECTED)
    openMenu()
    expect(screen.getByRole('menuitem', { name: 'На Яндекс Диск: Сохранить презентацию на ваш Диск · ivanov' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Отключить Яндекс Диск' }))
    expect(onDiskDisconnect).toHaveBeenCalledOnce()
  })

  it('без логина подсказка без него', () => {
    menu(null, { ...CONNECTED, login: '' })
    openMenu()
    expect(screen.getByRole('menuitem', { name: 'На Яндекс Диск: Сохранить презентацию на ваш Диск' })).toBeTruthy()
  })
})

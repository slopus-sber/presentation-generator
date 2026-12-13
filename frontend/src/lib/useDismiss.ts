// Copyright (c) 2026 SLOPUS Team
import { useEffect, type RefObject } from 'react'

// Куда переводит фокус клавиша в открытом меню: индекс пункта или undefined — клавиша не наша.
function nextItem(key: string, current: number, count: number): number | undefined {
  switch (key) {
    case 'ArrowDown': {
      return (current + 1) % count
    }
    case 'ArrowUp': {
      return (current - 1 + count) % count
    }
    case 'Home': {
      return 0
    }
    case 'End': {
      return count - 1
    }
    default: {
      return undefined
    }
  }
}

// Пункт меню, на который клавиша переводит фокус с target, если target — пункт меню.
function itemAfter(key: string, target: EventTarget | null, list: readonly HTMLElement[]): HTMLElement | undefined {
  if (!(target instanceof HTMLElement)) {
    return undefined
  }
  const current = list.indexOf(target)
  if (current === -1) {
    return undefined
  }
  const next = nextItem(key, current, list.length)
  if (next === undefined) {
    return undefined
  }
  return list[next]
}

// Фокус пропал (ушёл на body) или остался внутри root: его пора вернуть на кнопку меню.
function focusInOrLost(root: HTMLElement | null): boolean {
  const active = document.activeElement
  if (active === null || active === document.body) {
    return true
  }
  return root?.contains(active) ?? false
}

/**
 * Всплывающее меню (кнопка с aria-haspopup и пункты role="menuitem" внутри menu):
 * закрывается по Escape и по щелчку вне его; с клавиатуры — фокус на первый пункт,
 * стрелки, Home и End, после закрытия фокус возвращается на кнопку меню.
 */
export function useDismiss(open: boolean, menu: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    const root = menu.current
    const items = () => [...(root?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const onMouse = (event: MouseEvent) => {
      if (event.target instanceof Node && !(root?.contains(event.target) ?? false)) {
        close()
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close()
        return
      }
      const next = itemAfter(event.key, event.target, items())
      if (next !== undefined) {
        event.preventDefault()
        next.focus()
      }
    }
    if (open) {
      items()[0]?.focus()
      document.addEventListener('mousedown', onMouse)
      document.addEventListener('keydown', onKey)
    }
    return () => {
      document.removeEventListener('mousedown', onMouse)
      document.removeEventListener('keydown', onKey)
      // Фокус был в меню или пропал вместе с пунктом — возвращаем на кнопку меню.
      if (open && focusInOrLost(root)) {
        root?.querySelector<HTMLElement>('[aria-haspopup]')?.focus()
      }
    }
  }, [open, menu, close])
}

// Copyright (c) 2026 SLOPUS Team
import { useEffect, type RefObject } from 'react'

// Куда переводит фокус клавиша в открытом меню: индекс пункта или null — клавиша не наша.
function nextItem(key: string, current: number, count: number): number | null {
  switch (key) {
    case 'ArrowDown':
      return (current + 1) % count
    case 'ArrowUp':
      return (current - 1 + count) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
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
 * Всплывающее меню (кнопка с aria-haspopup и пункты role="menuitem" внутри ref):
 * закрывается по Escape и по щелчку вне его; с клавиатуры — фокус на первый пункт,
 * стрелки, Home и End, после закрытия фокус возвращается на кнопку меню.
 */
export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    const root = ref.current
    const items = () => [...(root?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const onMouse = (e: MouseEvent) => {
      if (e.target instanceof Node && !(root?.contains(e.target) ?? false)) {
        close()
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close()
        return
      }
      const list = items()
      const target = e.target instanceof HTMLElement ? list.indexOf(e.target) : -1
      const next = target < 0 ? null : nextItem(e.key, target, list.length)
      if (next !== null) {
        e.preventDefault()
        list[next]?.focus()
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
  }, [open, ref, close])
}

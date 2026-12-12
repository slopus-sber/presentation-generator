import { useEffect, type RefObject } from 'react'

// Закрывает всплывающее меню по Escape и по щелчку вне его.
export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    const onEvent = (e: MouseEvent | KeyboardEvent) => {
      const outside = e.target instanceof Node && !(ref.current?.contains(e.target) ?? false)
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : outside) {
        close()
      }
    }
    if (open) {
      document.addEventListener('mousedown', onEvent)
      document.addEventListener('keydown', onEvent)
    }
    return () => {
      document.removeEventListener('mousedown', onEvent)
      document.removeEventListener('keydown', onEvent)
    }
  }, [open, ref, close])
}

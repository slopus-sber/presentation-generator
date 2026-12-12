import { useEffect, useRef } from 'react'
import type { Segment } from '../api/types'

// Поле правки текста прямо на слайде. Цифры из источника — неизменяемые «чипы» (data-fact),
// цифры без источника подсвечиваются (data-manual). DOM строится вручную: React не управляет
// содержимым contentEditable, иначе курсор прыгает при каждом вводе.

const NUM = /(\d[\d\s  .,]*\d|\d)(\s?%)?/g

function render(el: HTMLElement, segs: Segment[], highlightManual: boolean) {
  el.replaceChildren()
  for (const s of segs) {
    if (s.fact) {
      const chip = document.createElement('span')
      chip.className = 'fact'
      chip.contentEditable = 'false'
      chip.dataset.fact = s.fact
      chip.textContent = s.text
      chip.tabIndex = 0
      chip.setAttribute('role', 'button')
      chip.setAttribute('aria-label', `${s.text} — показать источник`)
      el.append(chip)
      continue
    }
    if (!highlightManual) {
      el.append(s.text)
      continue
    }
    let pos = 0
    for (const m of s.text.matchAll(NUM)) {
      el.append(s.text.slice(pos, m.index))
      const mark = document.createElement('span')
      mark.className = 'manual'
      mark.dataset.manual = '1'
      mark.title = 'Цифры нет в документе: проверьте её перед выступлением'
      mark.textContent = m[0]
      el.append(mark)
      pos = (m.index ?? 0) + m[0].length
    }
    el.append(s.text.slice(pos))
  }
}

function serialize(el: HTMLElement): Segment[] {
  const out: Segment[] = []
  const push = (text: string) => {
    if (!text) return
    const last = out[out.length - 1]
    if (last && !last.fact) last.text += text
    else out.push({ text })
  }
  el.childNodes.forEach((n) => {
    if (n instanceof HTMLElement && n.dataset.fact) out.push({ text: n.textContent ?? '', fact: n.dataset.fact })
    else if (n instanceof HTMLBRElement) push(' ')
    else push(n.textContent ?? '')
  })
  const cleaned = out.map((s) => (s.fact ? s : { text: s.text.replace(/\s+/g, ' ') }))
  const first = cleaned[0]
  if (first && !first.fact) first.text = first.text.trimStart()
  const last = cleaned[cleaned.length - 1]
  if (last && !last.fact) last.text = last.text.trimEnd()
  return cleaned.filter((s) => s.fact || s.text)
}

const same = (a: Segment[], b: Segment[]) =>
  a.length === b.length && a.every((s, i) => s.text === b[i].text && (s.fact ?? null) === (b[i].fact ?? null))

type Props = {
  segs: Segment[]
  onCommit: (segs: Segment[]) => void
  onFact?: (factId: string) => void
  onEnter?: (segs: Segment[]) => void // Enter: сохранить текст и создать следующий пункт одной правкой
  onBackspaceEmpty?: () => void
  placeholder: string
  className?: string
  label: string
  highlightManual?: boolean
  tag?: 'div' | 'h3' | 'p' | 'b' | 'span'
}

export function EditableText({ segs, onCommit, onFact, onEnter, onBackspaceEmpty, placeholder, className, label, highlightManual = true, tag = 'div' }: Props) {
  const ref = useRef<HTMLElement | null>(null)
  const skipBlur = useRef(false)

  useEffect(() => {
    const el = ref.current
    if (el && document.activeElement !== el) render(el, segs, highlightManual)
  }, [segs, highlightManual])

  const Tag = tag
  return (
    <Tag
      ref={(el: HTMLElement | null) => {
        ref.current = el
      }}
      className={`edit ${className ?? ''}`}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={label}
      data-placeholder={placeholder}
      spellCheck
      onBlur={(e) => {
        if (skipBlur.current) {
          skipBlur.current = false
          return
        }
        const next = serialize(e.currentTarget)
        if (!same(next, segs)) onCommit(next)
        else render(e.currentTarget, segs, highlightManual)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          if (onEnter) {
            skipBlur.current = true
            onEnter(serialize(e.currentTarget))
          }
          ;(e.currentTarget as HTMLElement).blur()
        } else if (e.key === 'Escape') {
          render(e.currentTarget, segs, highlightManual)
          ;(e.currentTarget as HTMLElement).blur()
        } else if (e.key === 'Backspace' && !e.currentTarget.textContent && onBackspaceEmpty) {
          e.preventDefault()
          onBackspaceEmpty()
        }
      }}
      onPaste={(e) => {
        e.preventDefault()
        document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\s+/g, ' '))
      }}
      onClick={(e) => {
        const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-fact]')
        if (chip?.dataset.fact) onFact?.(chip.dataset.fact)
      }}
    />
  )
}

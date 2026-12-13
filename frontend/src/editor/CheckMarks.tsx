// Copyright (c) 2026 SLOPUS Team
import { useCallback, useLayoutEffect, useState, type CSSProperties } from 'react'
import type { CheckEntry } from '../api/types'
import { plural } from '../lib/plural'

// Отметки «не подтверждено» поверх открытого слайда: подчёркивание значения и ярлык над ним.
// Лежат рядом со слайдом, а не внутри: текст слайда — поле правки, его DOM не трогаем.
// Место значения ищем по тексту внутри его поля (заголовок, подзаголовок или пункт).

interface Box { left: number; top: number; width: number; height: number }
interface Line extends Box { key: string }
interface Mark { key: string; entry: CheckEntry; lines: Line[]; tag: CSSProperties }

// Неразрывный и узкий неразрывный пробелы: в тексте слайда они на месте обычных.
const SPACES = /[\u00A0\u202F]/gu
const WORD = /[\p{L}\p{N}]/u

function scopeOf(root: HTMLElement, entry: CheckEntry): HTMLElement | null {
  if (entry.part === 'title') {
    return root.querySelector<HTMLElement>('.stitle')
  }
  if (entry.part === 'subtitle') {
    return root.querySelector<HTMLElement>('.ssub')
  }
  return root.querySelector<HTMLElement>(`[data-item="${CSS.escape(entry.item_id ?? '')}"]`)
}

function textNodes(scope: HTMLElement): { nodes: Text[]; starts: number[]; all: string } {
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  const starts: number[] = []
  let all = ''
  for (let node = walker.nextNode(); node instanceof Text; node = walker.nextNode()) {
    // Кнопки правки пунктов (+, ×) — не текст слайда.
    if (!node.parentElement?.closest('button')) {
      // Граница узлов — граница слов: цифра и подпись в соседних полях не слипаются.
      if (all !== '') {
        all += '\n'
      }
      starts.push(all.length)
      nodes.push(node)
      all += node.data
    }
  }
  return { nodes, starts, all }
}

function point(nodes: Text[], starts: number[], offset: number): [Text, number] | undefined {
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index]
    const start = starts[index]
    if (node && start !== undefined && offset >= start) {
      return [node, Math.min(offset - start, node.length)]
    }
  }
  return undefined
}

function rangeAt(nodes: Text[], starts: number[], start: number, end: number): Range | undefined {
  const from = point(nodes, starts, start)
  const to = point(nodes, starts, end)
  if (!from || !to) {
    return undefined
  }
  const range = document.createRange()
  range.setStart(...from)
  range.setEnd(...to)
  return range
}

/** Все вхождения значения целым словом: «8» в «18 апреля» не подходит. */
function rangesOf(scope: HTMLElement, text: string): Range[] {
  const { nodes, starts, all } = textNodes(scope)
  const hay = all.replaceAll(SPACES, ' ')
  const needle = text.replaceAll(SPACES, ' ')
  const out: Range[] = []
  if (needle === '') {
    return out
  }
  for (let index = hay.indexOf(needle); index !== -1; index = hay.indexOf(needle, index + 1)) {
    const end = index + needle.length
    const wholeWord = !WORD.test(hay[index - 1] ?? ' ') && !WORD.test(hay[end] ?? ' ')
    const range = wholeWord && rangeAt(nodes, starts, index, end)
    if (range instanceof Range) {
      out.push(range)
    }
  }
  return out
}

function linesOf(range: Range, base: DOMRect): Line[] {
  return [...range.getClientRects()]
    .filter(rect => rect.width > 0)
    .map(rect => {
      const left = rect.left - base.left
      const top = rect.top - base.top
      return { left, top, key: `${String(Math.round(left))}:${String(Math.round(top))}`, width: rect.width, height: rect.height }
    })
}

// Где на слайде стоит текст замечания; поле пропало — нигде.
function entryRanges(root: HTMLElement, entry: CheckEntry): Range[] {
  const scope = scopeOf(root, entry)
  if (!scope) {
    return []
  }
  return rangesOf(scope, entry.text)
}

function layout(root: HTMLElement, base: DOMRect, entries: CheckEntry[]): Mark[] {
  const marks = new Map<string, Mark>()
  for (const entry of entries) {
    for (const range of entryRanges(root, entry)) {
      const lines = linesOf(range, base)
      const first = lines[0]
      if (first) {
        marks.set(first.key, { entry, lines, key: first.key, tag: { left: first.left, top: first.top } })
      }
    }
  }
  return [...marks.values()]
}

interface Properties { root: HTMLElement | null; entries: CheckEntry[]; onOpen: (entry: CheckEntry) => void }

const noCleanup = () => {
  // Слайда ещё нет: подписываться не на что, убирать нечего.
}

function useMarks(root: HTMLElement | null, entries: CheckEntry[]): Mark[] {
  const [marks, setMarks] = useState<Mark[]>([])
  useLayoutEffect(() => {
    const host = root?.parentElement
    if (!root || !host) {
      return noCleanup
    }
    const update = () => {
      setMarks(layout(root, host.getBoundingClientRect(), entries))
    }
    // Слайд масштабируется под окно и ужимает текст: меряем после этого, при вводе и смене размера.
    const frame = requestAnimationFrame(update)
    const observer = new ResizeObserver(update)
    observer.observe(root)
    root.addEventListener('input', update)
    root.addEventListener('focusout', update)
    void document.fonts.ready.then(update)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      root.removeEventListener('input', update)
      root.removeEventListener('focusout', update)
    }
  }, [root, entries])
  if (!root || entries.length === 0) {
    return []
  }
  return marks
}

function MarkView({ mark, onOpen }: Readonly<{ mark: Mark; onOpen: (entry: CheckEntry) => void }>) {
  const open = useCallback(() => {
    onOpen(mark.entry)
  }, [onOpen, mark.entry])
  return (
    <div>
      {mark.lines.map(line => (
        <div key={line.key} className="cm-line" style={line} />
      ))}
      <button type="button" className="cm-tag" style={mark.tag} title={mark.entry.note} onClick={open}>
        не подтверждено
      </button>
    </div>
  )
}

export function CheckMarks({ root, entries, onOpen }: Readonly<Properties>) {
  const marks = useMarks(root, entries)
  if (marks.length === 0) {
    return false
  }
  return (
    <div className="check-marks">
      {marks.map(mark => (
        <MarkView key={mark.key} mark={mark} onOpen={onOpen} />
      ))}
    </div>
  )
}

/** Под слайдом: сколько значений на нём не подтверждено докладом и кнопка «Почему». */
export function CheckHint({ entries, onOpen }: Readonly<{ entries: CheckEntry[]; onOpen: (entry: CheckEntry | null) => void }>) {
  const open = useCallback(() => {
    const [first] = entries
    if (first) {
      onOpen(first)
    }
  }, [onOpen, entries])
  const count = entries.length
  if (count === 0) {
    return false
  }
  return (
    <p className="edit-hint warn check-hint-line">
      <span>
        На слайде {count} {plural(count, ['значение не подтверждено', 'значения не подтверждены', 'значений не подтверждены'])} докладом: {entries.map(entry => entry.text).join(', ')}.{' '}
        <button type="button" className="linkbtn" onClick={open}>
          Почему
        </button>
      </span>
    </p>
  )
}

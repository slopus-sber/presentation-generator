// Copyright (c) 2026 SLOPUS Team
import { useCallback, useLayoutEffect, useState, type CSSProperties } from 'react'
import type { CheckEntry } from '../api/types'
import { plural } from '../lib/plural'

// Отметки «не подтверждено» поверх открытого слайда: подчёркивание значения и ярлык над ним.
// Лежат рядом со слайдом, а не внутри: текст слайда — поле правки, его DOM не трогаем.
// Место значения ищем по тексту внутри его поля (заголовок, подзаголовок или пункт).

type Box = { left: number; top: number; width: number; height: number }
type Line = Box & { key: string }
type Mark = { key: string; entry: CheckEntry; lines: Line[]; tag: CSSProperties }

const SPACES = /[  ]/gu
const WORD = /[\p{L}\p{N}]/u

function scopeOf(root: HTMLElement, e: CheckEntry): HTMLElement | null {
  if (e.part === 'title') {
    return root.querySelector<HTMLElement>('.stitle')
  }
  if (e.part === 'subtitle') {
    return root.querySelector<HTMLElement>('.ssub')
  }
  return root.querySelector<HTMLElement>(`[data-item="${CSS.escape(e.item_id ?? '')}"]`)
}

function textNodes(scope: HTMLElement): { nodes: Text[]; starts: number[]; all: string } {
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  const starts: number[] = []
  let all = ''
  for (let n = walker.nextNode(); n instanceof Text; n = walker.nextNode()) {
    // Кнопки правки пунктов (+, ×) — не текст слайда.
    if (n.parentElement?.closest('button')) {
      continue
    }
    // Граница узлов — граница слов: цифра и подпись в соседних полях не слипаются.
    all += all === '' ? '' : '\n'
    starts.push(all.length)
    nodes.push(n)
    all += n.data
  }
  return { nodes, starts, all }
}

function point(nodes: Text[], starts: number[], offset: number): [Text, number] | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]
    const start = starts[i]
    if (node && start !== undefined && offset >= start) {
      return [node, Math.min(offset - start, node.length)]
    }
  }
  return null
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
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) {
    const end = i + needle.length
    if (WORD.test(hay[i - 1] ?? ' ') || WORD.test(hay[end] ?? ' ')) {
      continue
    }
    const a = point(nodes, starts, i)
    const b = point(nodes, starts, end)
    if (a && b) {
      const r = document.createRange()
      r.setStart(...a)
      r.setEnd(...b)
      out.push(r)
    }
  }
  return out
}

function layout(root: HTMLElement, base: DOMRect, entries: CheckEntry[]): Mark[] {
  const marks = new Map<string, Mark>()
  for (const e of entries) {
    const scope = scopeOf(root, e)
    if (!scope) {
      continue
    }
    for (const r of rangesOf(scope, e.text)) {
      const lines = [...r.getClientRects()]
        .filter((x) => x.width > 0)
        .map((x) => {
          const left = x.left - base.left
          const top = x.top - base.top
          return { key: `${String(Math.round(left))}:${String(Math.round(top))}`, left, top, width: x.width, height: x.height }
        })
      const first = lines[0]
      if (first) {
        marks.set(first.key, { key: first.key, entry: e, lines, tag: { left: first.left, top: first.top } })
      }
    }
  }
  return [...marks.values()]
}

type Props = { root: HTMLElement | null; entries: CheckEntry[]; onOpen: (e: CheckEntry) => void }

const NO_CLEANUP = () => null

function useMarks(root: HTMLElement | null, entries: CheckEntry[]): Mark[] {
  const [marks, setMarks] = useState<Mark[]>([])
  useLayoutEffect(() => {
    const host = root?.parentElement
    if (!root || !host) {
      return NO_CLEANUP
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
  return root && entries.length > 0 ? marks : []
}

function MarkView({ mark, onOpen }: { mark: Mark; onOpen: (e: CheckEntry) => void }) {
  const open = useCallback(() => {
    onOpen(mark.entry)
  }, [onOpen, mark.entry])
  return (
    <div>
      {mark.lines.map((b) => (
        <div key={b.key} className="cm-line" style={b} />
      ))}
      <button type="button" className="cm-tag" style={mark.tag} title={mark.entry.note} onClick={open}>
        не подтверждено
      </button>
    </div>
  )
}

export function CheckMarks({ root, entries, onOpen }: Props) {
  const marks = useMarks(root, entries)
  if (marks.length === 0) {
    return null
  }
  return (
    <div className="check-marks">
      {marks.map((m) => (
        <MarkView key={m.key} mark={m} onOpen={onOpen} />
      ))}
    </div>
  )
}

/** Под слайдом: сколько значений на нём не подтверждено докладом и кнопка «Почему». */
export function CheckHint({ entries, onOpen }: { entries: CheckEntry[]; onOpen: (e: CheckEntry | null) => void }) {
  const first = entries[0] ?? null
  const open = useCallback(() => {
    onOpen(first)
  }, [onOpen, first])
  const n = entries.length
  if (n === 0) {
    return null
  }
  return (
    <p className="edit-hint warn check-hint-line">
      <span>
        На слайде {n} {plural(n, ['значение не подтверждено', 'значения не подтверждены', 'значений не подтверждены'])} докладом: {entries.map((e) => e.text).join(', ')}.{' '}
        <button type="button" className="linkbtn" onClick={open}>
          Почему
        </button>
      </span>
    </p>
  )
}

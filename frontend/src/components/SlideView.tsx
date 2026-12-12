import type { Item, Segment, Slide } from '../api/types'
import { EditableText } from './EditableText'
import { newId, plain, text } from '../lib/ops'

// Слайд в фирменном стиле. Один компонент рисует миниатюры, обложки в кабинете и редактируемый слайд.

const NUM = /(\d[\d\s  .,]*\d|\d)(\s?%)?/g

const plainLen = (segs: Segment[]) => plain(segs).trim().length

function Static({ segs }: { segs: Segment[] }) {
  return (
    <>
      {segs.map((s, i) => {
        if (s.fact) return <span key={i} className="fact">{s.text}</span>
        const parts: React.ReactNode[] = []
        let pos = 0
        for (const m of s.text.matchAll(NUM)) {
          parts.push(s.text.slice(pos, m.index))
          parts.push(<span key={`${i}-${m.index}`} className="manual">{m[0]}</span>)
          pos = (m.index ?? 0) + m[0].length
        }
        parts.push(s.text.slice(pos))
        return <span key={i}>{parts}</span>
      })}
    </>
  )
}

type EditProps = {
  onChange: (s: Slide) => void
  onFact: (factId: string) => void
}

export function SlideView({ slide, n, edit }: { slide: Slide; n: number; edit?: EditProps }) {
  const dark = slide.kind === 'statement'
  const full = slide.kind === 'title' || slide.kind === 'closing' || slide.kind === 'section'
  const logo = dark ? '/brand/logo-white.svg' : full ? '/brand/logo-color.svg' : '/brand/sign.png'

  const field = (segs: Segment[], set: (v: Segment[]) => void, label: string, placeholder: string, className: string, extra?: Partial<React.ComponentProps<typeof EditableText>>) =>
    edit ? (
      <EditableText segs={segs} onCommit={set} onFact={edit.onFact} label={label} placeholder={placeholder} className={className} {...extra} />
    ) : (
      <div className={className}>
        <Static segs={segs} />
      </div>
    )

  const setItem = (i: number, patch: Partial<Item>) =>
    edit?.onChange({ ...slide, items: slide.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) })
  const addItemAfter = (i: number, current: Segment[]) => {
    if (!edit) return
    const items = slide.items.map((it, j) => (j === i ? { ...it, text: current } : it))
    if (items.length >= (slide.kind === 'kpi' ? 4 : 6)) {
      edit.onChange({ ...slide, items })
      return
    }
    const item: Item = { id: newId(), text: [], value: slide.kind === 'kpi' ? text('0') : [] }
    items.splice(i + 1, 0, item)
    edit.onChange({ ...slide, items })
    // фокус на новый пункт после перерисовки
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${item.id}"] .edit`)?.focus(), 30)
  }
  const removeItem = (i: number) => {
    if (!edit || slide.items.length <= 1) return
    const prev = slide.items[i - 1]
    edit.onChange({ ...slide, items: slide.items.filter((_, j) => j !== i) })
    if (prev) window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${prev.id}"] .edit`)?.focus(), 30)
  }

  return (
    <div className={`slide k-${slide.kind}${dark ? ' dark' : ''}${edit ? ' editing' : ''}`}>
      <img className={full || dark ? 'slogo' : 'slogo sign'} src={logo} alt="" />
      <div className="sbody">
        {field(slide.title, (v) => edit?.onChange({ ...slide, title: v }), 'Заголовок слайда', 'Заголовок', 'stitle', { tag: 'h3' })}
        {(slide.kind === 'title' || slide.kind === 'section' || slide.kind === 'closing') &&
          (edit || slide.subtitle.length > 0) &&
          field(slide.subtitle, (v) => edit?.onChange({ ...slide, subtitle: v }), 'Подзаголовок', slide.kind === 'section' ? 'Подзаголовок раздела' : 'Докладчик, должность', 'ssub')}
        {slide.kind === 'bullets' && (
          <ul className="sbullets">
            {slide.items.map((it, i) => (
              <li key={it.id} data-item={it.id}>
                {field(it.text, (v) => setItem(i, { text: v }), `Пункт ${i + 1}`, 'Текст пункта', 'sitem', {
                  onEnter: (segs) => addItemAfter(i, segs),
                  onBackspaceEmpty: () => removeItem(i),
                })}
              </li>
            ))}
          </ul>
        )}
        {slide.kind === 'kpi' && (
          <div className="skpi" style={{ gridTemplateColumns: `repeat(${Math.max(1, slide.items.length)}, minmax(0, 1fr))` }}>
            {slide.items.map((it, i) => (
              <div key={it.id} className={`card${plainLen(it.value) > 8 ? ' long' : ''}`} data-item={it.id}>
                {field(it.value, (v) => setItem(i, { value: v }), `Цифра ${i + 1}`, '0', 'kval', { tag: 'b' })}
                {field(it.text, (v) => setItem(i, { text: v }), `Подпись к цифре ${i + 1}`, 'подпись', 'cap', {
                  onBackspaceEmpty: () => removeItem(i),
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      {n > 1 && <span className="snum">{n}</span>}
    </div>
  )
}

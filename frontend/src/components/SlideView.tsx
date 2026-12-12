import type { Item, Segment, Slide } from '../api/types'
import { EditableText } from './EditableText'
import { MAX_ITEMS, newId, plain } from '../lib/ops'

// Слайд в фирменном стиле. Один компонент рисует миниатюры, обложки в кабинете и редактируемый слайд.

const plainLen = (segs: Segment[]) => plain(segs).trim().length

type EditProps = {
  onChange: (s: Slide) => void
}

export function SlideView({ slide, n, edit }: { slide: Slide; n?: number; edit?: EditProps | undefined }) {
  const dark = slide.kind === 'statement'
  const full = slide.kind === 'title' || slide.kind === 'closing' || slide.kind === 'section'
  const logo = dark ? '/brand/logo-white.svg' : full ? '/brand/logo-color.svg' : '/brand/sign.png'

  const field = (segs: Segment[], set: (v: Segment[]) => void, label: string, placeholder: string, className: string, extra?: Partial<React.ComponentProps<typeof EditableText>>) =>
    edit ? (
      <EditableText segs={segs} onCommit={set} label={label} placeholder={placeholder} className={className} {...extra} />
    ) : (
      <div className={className}>{plain(segs)}</div>
    )

  const setItem = (i: number, patch: Partial<Item>) =>
    edit?.onChange({ ...slide, items: slide.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) })
  const addItemAfter = (i: number, current: Segment[]) => {
    if (!edit) {
      return
    }
    const items = slide.items.map((it, j) => (j === i ? { ...it, text: current } : it))
    if (items.length >= (slide.kind === 'kpi' ? MAX_ITEMS.kpi : MAX_ITEMS.bullets)) {
      edit.onChange({ ...slide, items })
      return
    }
    const item: Item = { id: newId(), text: [], value: [] }
    items.splice(i + 1, 0, item)
    edit.onChange({ ...slide, items })
    // фокус на новый пункт после перерисовки
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${item.id}"] .edit`)?.focus(), 30)
  }
  const removeItem = (i: number) => {
    if (!edit || slide.items.length <= 1) {
      return
    }
    const prev = slide.items[i - 1]
    edit.onChange({ ...slide, items: slide.items.filter((_, j) => j !== i) })
    if (prev) {
      window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${prev.id}"] .edit`)?.focus(), 30)
    }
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
                  onEnter: (segs) =>{  addItemAfter(i, segs); },
                  onBackspaceEmpty: () =>{  removeItem(i); },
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
                  // пустая карточка удаляется Backspace, карточка с цифрой — нет
                  onBackspaceEmpty: () => {
                    if (!plainLen(it.value)) {
                      removeItem(i)
                    }
                  },
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      {n !== undefined && n > 1 && <span className="snum">{n}</span>}
    </div>
  )
}

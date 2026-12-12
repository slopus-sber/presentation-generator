import type { Item, Segment, Slide } from '../api/types'
import { EditableText } from './EditableText'
import { blankItem, chartHorizontal, KIND_ITEMS, parseNumber, plain } from '../lib/ops'

// Слайд в фирменном стиле. Один компонент рисует миниатюры, обложки в кабинете и редактируемый слайд.
// Визуальные виды повторяют вёрстку экспорта (backend render_pptx.py), чтобы в PowerPoint было то же, что в редакторе.

const plainLen = (segs: Segment[]) => plain(segs).trim().length

type EditProps = {
  onChange: (s: Slide) => void
}

/** Доля полосы прогресса: проценты — от 100, остальные числа — от наибольшего. */
function share(it: Item, top: number) {
  const raw = plain(it.value)
  const v = parseNumber(raw) ?? 0
  const pct = (raw.includes('%') || raw.includes('процент')) && top <= 100
  const s = pct ? v / 100 : top > 0 ? v / top : 0
  return Math.max(0, Math.min(1, s))
}

export function SlideView({ slide, n, edit }: { slide: Slide; n: number; edit?: EditProps }) {
  const dark = slide.kind === 'statement'
  const full = slide.kind === 'title' || slide.kind === 'closing' || slide.kind === 'section'
  const logo = dark ? '/brand/logo-white.svg' : full ? '/brand/logo-color.svg' : '/brand/sign.png'
  const spec = KIND_ITEMS[slide.kind]

  const field = (segs: Segment[], set: (v: Segment[]) => void, label: string, placeholder: string, className: string, extra?: Partial<React.ComponentProps<typeof EditableText>>) =>
    edit ? (
      <EditableText segs={segs} onCommit={set} label={label} placeholder={placeholder} className={className} {...extra} />
    ) : (
      <div className={className}>{plain(segs)}</div>
    )

  const setItem = (i: number, patch: Partial<Item>) =>
    edit?.onChange({ ...slide, items: slide.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) })
  const addItemAfter = (i: number, current: Segment[]) => {
    if (!edit) return
    const items = slide.items.map((it, j) => (j === i ? { ...it, text: current } : it))
    if (items.length >= (spec?.max ?? 6)) {
      edit.onChange({ ...slide, items })
      return
    }
    const item = slide.kind === 'focus' ? { ...blankItem('bullets') } : blankItem(slide.kind)
    items.splice(i + 1, 0, item)
    edit.onChange({ ...slide, items })
    // фокус на новый пункт после перерисовки
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${item.id}"] .edit`)?.focus(), 30)
  }
  const removeItem = (i: number) => {
    if (!edit || slide.items.length <= (spec?.min ?? 1)) return
    const prev = slide.items[i - 1]
    edit.onChange({ ...slide, items: slide.items.filter((_, j) => j !== i) })
    if (prev) window.setTimeout(() => document.querySelector<HTMLElement>(`[data-item="${prev.id}"] .edit`)?.focus(), 30)
  }

  // Поля пункта: значение (цифра, дата, заголовок блока) и текст (подпись, описание).
  const value = (it: Item, i: number, label: string, placeholder: string, className: string) =>
    field(it.value, (v) => setItem(i, { value: v }), `${label} ${i + 1}`, placeholder, className, { tag: 'b' })
  const caption = (it: Item, i: number, label: string, placeholder: string, className: string, enter = false) =>
    field(it.text, (v) => setItem(i, { text: v }), `${label} ${i + 1}`, placeholder, className, {
      // Пункт целиком удаляем, только если пусто и значение: иначе Backspace в пустой подписи стёр бы и цифру.
      onBackspaceEmpty: () => {
        if (!plain(it.value).trim()) removeItem(i)
      },
      ...(enter ? { onEnter: (segs: Segment[]) => addItemAfter(i, segs) } : {}),
    })

  const numbers = slide.items.map((it) => parseNumber(plain(it.value)) ?? 0)
  const top = Math.max(0, ...numbers)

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
                {value(it, i, 'Цифра', '0', 'kval')}
                {caption(it, i, 'Подпись к цифре', 'подпись', 'cap')}
              </div>
            ))}
          </div>
        )}
        {slide.kind === 'chart' && (
          <div className={`schart${chartHorizontal(slide.items) ? ' horizontal' : ''}`} style={{ ['--n' as string]: slide.items.length }}>
            {slide.items.map((it, i) => (
              <div key={it.id} className="col" data-item={it.id}>
                <div className="track">
                  {value(it, i, 'Значение', '0', 'cval')}
                  <div className="bar" style={{ ['--v' as string]: top > 0 ? Math.max(0.02, numbers[i] / top) : 0 }} />
                </div>
                {caption(it, i, 'Подпись столбца', 'подпись', 'clabel')}
              </div>
            ))}
          </div>
        )}
        {slide.kind === 'progress' && (
          <div className="sprogress">
            {slide.items.map((it, i) => (
              <div key={it.id} className="row" data-item={it.id}>
                {caption(it, i, 'Что измерено', 'что измерено', 'plabel')}
                <div className="track">
                  <div className="bar" style={{ width: `${Math.max(4, share(it, top) * 100)}%` }} />
                </div>
                {value(it, i, 'Доля', '0 %', 'pval')}
              </div>
            ))}
          </div>
        )}
        {slide.kind === 'compare' && (
          <div className="scompare">
            {slide.items.slice(0, 2).map((it, i) => (
              <div key={it.id} className={`card${i === 1 ? ' after' : ''}`} data-item={it.id}>
                {value(it, i, 'Значение', '0', 'kval')}
                {caption(it, i, 'Подпись', 'подпись', 'cap')}
              </div>
            ))}
            <span className="arrow" aria-hidden="true" />
          </div>
        )}
        {slide.kind === 'timeline' && (
          <ol className="stimeline" style={{ ['--n' as string]: slide.items.length }}>
            {slide.items.map((it, i) => (
              <li key={it.id} data-item={it.id}>
                {value(it, i, 'Дата', 'Дата', 'tdate')}
                <span className="dot" aria-hidden="true" />
                {caption(it, i, 'Событие', 'событие', 'ttext', true)}
              </li>
            ))}
          </ol>
        )}
        {slide.kind === 'process' && (
          <ol className="sprocess" style={{ ['--n' as string]: slide.items.length }}>
            {slide.items.map((it, i) => (
              <li key={it.id} data-item={it.id} className={`step s${i}`}>
                <span className="num">{String(i + 1).padStart(2, '0')}</span>
                {value(it, i, 'Название этапа', 'Этап', 'phead')}
                {caption(it, i, 'Описание этапа', 'описание', 'ptext', true)}
              </li>
            ))}
          </ol>
        )}
        {slide.kind === 'cards' && (
          <ol className={`scards c${slide.items.length <= 3 ? slide.items.length : slide.items.length === 4 ? 2 : 3}`}>
            {slide.items.map((it, i) => (
              <li key={it.id} data-item={it.id}>
                <span className={`badge${i % 2 ? ' alt' : ''}`}>{i + 1}</span>
                {(edit || plainLen(it.value) > 0) && value(it, i, 'Заголовок блока', 'Заголовок', 'bhead')}
                {caption(it, i, 'Описание блока', 'описание', 'btext', true)}
              </li>
            ))}
          </ol>
        )}
        {slide.kind === 'focus' && slide.items.length > 0 && (
          <div className="sfocus">
            <div className="main" data-item={slide.items[0].id}>
              {value(slide.items[0], 0, 'Главная цифра', '0', 'fval')}
              {field(slide.items[0].text, (v) => setItem(0, { text: v }), 'Подпись к главной цифре', 'подпись', 'fcap')}
            </div>
            <ul className="points">
              {slide.items.slice(1).map((it, j) => (
                <li key={it.id} data-item={it.id} className={j % 2 ? 'alt' : ''}>
                  {caption(it, j + 1, 'Пояснение', 'пояснение', 'ftext', true)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {n > 1 && <span className="snum">{n}</span>}
    </div>
  )
}

// Copyright (c) 2026 SLOPUS Team
import { useLayoutEffect, useRef } from 'react'
import type { Slide } from '../api/types'
import { slideStyle } from '../lib/slideTypography'
import { ItemTools } from './ItemTools'
import { classes } from './slide-classes'
import { field, itemActions, plainLength, type EditProperties, type KindProperties } from './slideParts'
import { SlideVisual } from './slideVisuals'
import './slide.css'

// Слайд в фирменном стиле. Один компонент рисует миниатюры, обложки в кабинете и редактируемый слайд.
// Слайд вёрстается на холсте 960×540 (1 px = 1 pt слайда PPTX 33,87 × 19,05 см) с геометрией и кеглями
// из макетов шаблона и render_pptx.py, а затем масштабируется под ширину контейнера. Так миниатюра —
// уменьшенная копия слайда: браузер не поднимает мелкий шрифт до минимального кегля и не ломает переносы.
// Визуальные виды (диаграмма, доли, шкала и т. п.) повторяют вёрстку экспорта, чтобы в PowerPoint было то же, что в редакторе.

const CANVAS_WIDTH = 960
// Пороги кеглей — те же, что в backend/services/generator/src/pg_generator/render_pptx.py
const TITLE_SLIDE_LONG_CHARS = 70
const STATEMENT_LONG_CHARS = 60
const MIN_FIT = 0.5
const FIT_STEP = 0.05

/** Класс кегля заголовка, если генератор PPTX задаёт его сам; иначе кегль макета. */
function titleSizeClass(slide: Slide): string {
  const n = plainLength(slide.title)
  if (slide.kind === 'title' || slide.kind === 'closing') {
    if (n > TITLE_SLIDE_LONG_CHARS) {
      return ' size-28'
    }
    return ' size-32'
  }
  if (slide.kind === 'statement' && n > STATEMENT_LONG_CHARS) {
    return ' size-36'
  }
  return ''
}

/**
 * Масштабирует холст под ширину слайда и ужимает текст, который не помещается в рамку плейсхолдера, —
 * как «Сжать текст при переполнении» в PowerPoint (генератор включает его для заголовка и текста).
 */
function fitText(canvas: HTMLElement | null) {
  // Кнопки пунктов выступают за края пункта: на время замера прячем, чтобы не ужимать текст из-за них
  if (!canvas) {
    return
  }
  canvas.classList.add('measuring')
  for (const box of canvas.querySelectorAll<HTMLElement>('[data-fit]')) {
    let k = 1
    box.style.setProperty('--fit', '1')
    while (box.scrollHeight > box.clientHeight + 1 && k > MIN_FIT) {
      k -= FIT_STEP
      box.style.setProperty('--fit', k.toFixed(2))
    }
  }
  canvas.classList.remove('measuring')
}

function useCanvas() {
  const frame = useRef<HTMLDivElement | null>(null)
  const canvas = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const update = () => {
      if (frame.current && canvas.current) {
        const scale = frame.current.clientWidth / CANVAS_WIDTH
        canvas.current.style.transform = `scale(${String(scale)})`
        // Кнопки правки на холсте держат экранный размер при любом масштабе слайда
        let unscale = 1
        if (scale > 0) {
          unscale = 1 / scale
        }
        canvas.current.style.setProperty('--unscale', String(unscale))
      }
    }
    update()
    const observer = new ResizeObserver(update)
    if (frame.current) {
      observer.observe(frame.current)
    }
    // Пока грузится Geologica, текст меряется запасным шрифтом: перемеряем после загрузки.
    const unmounted = new AbortController()
    void (async () => {
      await document.fonts.ready
      if (!unmounted.signal.aborted) {
        fitText(canvas.current)
      }
    })()
    return () => {
      unmounted.abort()
      observer.disconnect()
    }
  }, [])
  // Текст меняется при каждой перерисовке слайда: подгоняем кегль после каждой
  useLayoutEffect(() => {
    fitText(canvas.current)
  })
  return { frame, canvas }
}

function Bullets({ slide, editing, actions }: Readonly<KindProperties>) {
  return (
    <div className="sbody-box" data-fit="">
      <ul className="sbullets">
        {slide.items.map((it, index) => (
          <li key={it.id} data-item={it.id}>
            {field(editing, {
              segs: it.text,
              set: segs => {
                actions.setItem(index, { text: segs })
              },
              label: `Пункт ${String(index + 1)}`,
              placeholder: 'Текст пункта',
              className: 'sitem',
              extra: {
                onEnter: segs => {
                  actions.addItemAfter(index, segs)
                },
                onBackspaceEmpty: () => {
                  actions.removeItem(index)
                },
              },
            })}
            {editing && <ItemTools slide={slide} i={index} actions={actions} />}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Kpi({ slide, editing, actions }: Readonly<KindProperties>) {
  // Раскладка и кегли — как в _kpi_cards генератора: больше трёх карточек — мельче шрифт
  const n = slide.items.length
  return (
    <div className={`skpi cols-${String(Math.max(1, n))}`}>
      {slide.items.map((it, index) => (
        <div key={it.id} className="card" data-item={it.id}>
          {field(editing, {
            segs: it.value,
            set: segs => {
              actions.setItem(index, { value: segs })
            },
            label: `Цифра ${String(index + 1)}`,
            placeholder: '0',
            className: 'kval',
            extra: { tag: 'b' },
          })}
          {field(editing, {
            segs: it.text,
            set: segs => {
              actions.setItem(index, { text: segs })
            },
            label: `Подпись к цифре ${String(index + 1)}`,
            placeholder: 'подпись',
            className: 'cap',
            extra: {
              // пустая карточка удаляется Backspace, карточка с цифрой — нет
              onBackspaceEmpty: () => {
                if (!plainLength(it.value)) {
                  actions.removeItem(index)
                }
              },
            },
          })}
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </div>
      ))}
    </div>
  )
}

// Титульный, финальный и раздел: полный логотип и подзаголовок.
const FULL_KINDS: ReadonlySet<Slide['kind']> = new Set(['title', 'closing', 'section'])

// Логотип макета: полный — на титуле и разделе, знак — на контентных, белый знак — на заливке
function slideLogo(kind: Slide['kind']): string {
  if (kind === 'statement' || kind === 'quote') {
    return '/brand/sign-white.png'
  }
  if (FULL_KINDS.has(kind)) {
    return '/brand/logo-color.svg'
  }
  return '/brand/sign-color.png'
}

function subtitlePlaceholder(kind: Slide['kind']): string {
  if (kind === 'section') {
    return 'Подзаголовок раздела'
  }
  return 'Докладчик, должность'
}

function Subtitle({ slide, edit }: Readonly<{ slide: Slide; edit?: EditProperties | undefined }>) {
  const editing = edit !== undefined
  return (
    (editing || slide.subtitle.length > 0) && (
      <div className="ssub-box" data-fit="">
        {field(editing, {
          segs: slide.subtitle,
          set: segs => {
            edit?.onChange({ ...slide, subtitle: segs })
          },
          label: 'Подзаголовок',
          placeholder: subtitlePlaceholder(slide.kind),
          className: 'ssub',
        })}
      </div>
    )
  )
}

export function SlideView({ slide, n, edit }: Readonly<{ slide: Slide; n?: number; edit?: EditProperties | undefined }>) {
  const dark = slide.kind === 'statement'
  const logo = slideLogo(slide.kind)
  const { frame, canvas } = useCanvas()
  const actions = itemActions(slide, edit)
  const editing = edit !== undefined

  return (
    <div ref={frame} className={classes('slide', `k-${slide.kind}`, dark && 'dark', editing && 'editing')}>
      <div ref={canvas} className="scanvas" style={slideStyle(slide)}>
        <img className="slogo" src={logo} alt="" />
        <div className={`stitle-box${titleSizeClass(slide)}`} data-fit="">
          {field(editing, {
            segs: slide.title,
            set: segs => {
              edit?.onChange({ ...slide, title: segs })
            },
            label: 'Заголовок слайда',
            placeholder: 'Заголовок',
            className: 'stitle',
            extra: { tag: 'h3' },
          })}
        </div>
        {FULL_KINDS.has(slide.kind) && <Subtitle slide={slide} edit={edit} />}
        {slide.kind === 'bullets' && <Bullets slide={slide} editing={editing} actions={actions} />}
        {slide.kind === 'kpi' && <Kpi slide={slide} editing={editing} actions={actions} />}
        <SlideVisual slide={slide} editing={editing} actions={actions} />
        {n !== undefined && n > 1 && <span className="snum">{n}</span>}
      </div>
    </div>
  )
}

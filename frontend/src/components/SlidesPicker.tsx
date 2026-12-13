// Copyright (c) 2026 SLOPUS Team
import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import { useDismiss } from '../lib/useDismiss'
import { classes } from './slide-classes'
import { clampSlides as clamp, MAX_SLIDES, MIN_SLIDES, slidesOk } from './slidesLimits'

// Сколько слайдов: «Автоматически» (0 — число выбирает нейросеть) или своё число.
const MANUAL_DEFAULT = 10
const DIGITS = 2

interface StepperProperties {
  value: number
  onChange: (count: number) => void
}

// Набранное число; поле пустое — прежнее.
function typedOr(text: string, value: number): number {
  if (text === '') {
    return value
  }
  return Number(text)
}

// Своё число: кнопки − и + и поле, в которое можно вписать число.
function Stepper({ value, onChange }: Readonly<StepperProperties>) {
  const [text, setText] = useState(String(value))
  const set = useCallback(
    (count: number) => {
      setText(String(count))
      onChange(count)
    },
    [onChange],
  )
  const less = useCallback(() => {
    set(clamp(value - 1))
  }, [set, value])
  const more = useCallback(() => {
    set(clamp(value + 1))
  }, [set, value])
  const typed = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const digits = event.target.value.replaceAll(/\D/gu, '').slice(0, DIGITS)
      setText(digits)
      // 0 значит «Автоматически»: набранный ноль не должен переключать режим.
      if (Number(digits) > 0) {
        onChange(Number(digits))
      }
    },
    [onChange],
  )
  // Число вне пределов поправляем, когда человек закончил ввод.
  const blur = useCallback(() => {
    set(clamp(typedOr(text, value)))
  }, [set, text, value])
  return (
    <div className="stepper">
      <button type="button" onClick={less} disabled={value <= MIN_SLIDES} aria-label="Меньше слайдов">
        −
      </button>
      <input type="text" inputMode="numeric" value={text} onChange={typed} onBlur={blur} aria-label={`Количество слайдов, от ${String(MIN_SLIDES)} до ${String(MAX_SLIDES)}`} />
      <button type="button" onClick={more} disabled={value >= MAX_SLIDES} aria-label="Больше слайдов">
        +
      </button>
    </div>
  )
}

interface OptionProperties {
  checked: boolean
  label: string
  hint: string
  onPick: () => void
}

function Option({ checked, label, hint, onPick }: Readonly<OptionProperties>) {
  return (
    <label className={classes('slides-option', checked && 'on')}>
      <input type="radio" name="slides-mode" checked={checked} onChange={onPick} />
      <span className="menu-text">
        {label}
        <small className="menu-hint">{hint}</small>
      </span>
    </label>
  )
}

interface Properties {
  slides: number
  busy: boolean
  onChange: (count: number) => void
}

// Своё число по умолчанию: при «Автоматически» — MANUAL_DEFAULT.
function manualStart(slides: number): number {
  if (slides === 0) {
    return MANUAL_DEFAULT
  }
  return slides
}

// Надпись на кнопке: «авто» или число.
function countLabel(slides: number): string {
  if (slides === 0) {
    return 'авто'
  }
  return String(slides)
}

export function SlidesPicker({ slides, busy, onChange }: Readonly<Properties>) {
  const [open, setOpen] = useState(false)
  // Последнее своё число: вернётся, если снова выбрать «Задать вручную».
  const [manual, setManual] = useState(() => manualStart(slides))
  const menu = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
    // Закрыли по Escape, не дописав число: поле уже не поправит его само.
    if (!slidesOk(slides)) {
      onChange(clamp(slides))
    }
  }, [slides, onChange])
  useDismiss(open, menu, close)
  const toggle = useCallback(() => {
    setOpen(shown => !shown)
  }, [])
  const auto = slides === 0
  const pickAuto = useCallback(() => {
    onChange(0)
  }, [onChange])
  const pickManual = useCallback(() => {
    onChange(manual)
  }, [onChange, manual])
  const setNumber = useCallback(
    (count: number) => {
      setManual(count)
      onChange(count)
    },
    [onChange],
  )
  return (
    <div className="menu-wrap slides-picker" ref={menu}>
      <button type="button" className="btn ghost" aria-haspopup="dialog" aria-expanded={open} onClick={toggle} disabled={busy}>
        Слайдов: <b>{countLabel(slides)}</b>
        <span className="caret" aria-hidden="true" />
      </button>
      {open && (
        <dialog open className="menu slides-pop" aria-label="Количество слайдов">
          <Option checked={auto} label="Автоматически" hint="Подберём число по объёму материала" onPick={pickAuto} />
          <div className="slides-manual">
            <Option checked={!auto} label="Задать вручную" hint={`От ${String(MIN_SLIDES)} до ${String(MAX_SLIDES)}, вместе с титульным и финальным`} onPick={pickManual} />
            <Stepper value={manual} onChange={setNumber} />
          </div>
        </dialog>
      )}
    </div>
  )
}

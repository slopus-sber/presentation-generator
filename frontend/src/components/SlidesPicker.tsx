import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import { useDismiss } from '../lib/useDismiss'
import { clampSlides as clamp, MAX_SLIDES, MIN_SLIDES, slidesOk } from './slidesLimits'

// Сколько слайдов: «Автоматически» (0 — число выбирает нейросеть) или своё число.
const MANUAL_DEFAULT = 10
const DIGITS = 2

type StepperProps = { value: number; onChange: (n: number) => void }

// Своё число: кнопки − и + и поле, в которое можно вписать число.
function Stepper({ value, onChange }: StepperProps) {
  const [text, setText] = useState(String(value))
  const set = useCallback(
    (n: number) => {
      setText(String(n))
      onChange(n)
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
    (e: ChangeEvent<HTMLInputElement>) => {
      const digits = e.target.value.replaceAll(/\D/gu, '').slice(0, DIGITS)
      setText(digits)
      if (digits !== '') {
        onChange(Number(digits))
      }
    },
    [onChange],
  )
  // Число вне пределов поправляем, когда человек закончил ввод.
  const blur = useCallback(() => {
    set(clamp(Number(text === '' ? value : text)))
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

type OptionProps = { checked: boolean; label: string; hint: string; onPick: () => void }

function Option({ checked, label, hint, onPick }: OptionProps) {
  return (
    <label className={`slides-option${checked ? ' on' : ''}`}>
      <input type="radio" name="slides-mode" checked={checked} onChange={onPick} />
      <span className="menu-text">
        {label}
        <small className="menu-hint">{hint}</small>
      </span>
    </label>
  )
}

type Props = { slides: number; busy: boolean; onChange: (n: number) => void }

export function SlidesPicker({ slides, busy, onChange }: Props) {
  const [open, setOpen] = useState(false)
  // Последнее своё число: вернётся, если снова выбрать «Задать вручную».
  const [manual, setManual] = useState(slides === 0 ? MANUAL_DEFAULT : slides)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
    // Закрыли по Escape, не дописав число: поле уже не поправит его само.
    if (!slidesOk(slides)) {
      onChange(clamp(slides))
    }
  }, [slides, onChange])
  useDismiss(open, ref, close)
  const toggle = useCallback(() => {
    setOpen((o) => !o)
  }, [])
  const auto = slides === 0
  const pickAuto = useCallback(() => {
    onChange(0)
  }, [onChange])
  const pickManual = useCallback(() => {
    onChange(manual)
  }, [onChange, manual])
  const setNumber = useCallback(
    (n: number) => {
      setManual(n)
      onChange(n)
    },
    [onChange],
  )
  return (
    <div className="menu-wrap slides-picker" ref={ref}>
      <button type="button" className="btn ghost" aria-haspopup="dialog" aria-expanded={open} onClick={toggle} disabled={busy}>
        Слайдов: <b>{auto ? 'авто' : slides}</b>
        <span className="caret" aria-hidden="true" />
      </button>
      {open && (
        <dialog open className="menu slides-pop" aria-label="Количество слайдов">
          <Option checked={auto} label="Автоматически" hint="Нейросеть подберёт число по объёму материала" onPick={pickAuto} />
          <Option checked={!auto} label="Задать вручную" hint={`От ${String(MIN_SLIDES)} до ${String(MAX_SLIDES)}, вместе с титульным и финальным`} onPick={pickManual} />
          {!auto && <Stepper value={slides} onChange={setNumber} />}
          <button type="button" className="btn primary small slides-done" onClick={close}>
            Готово
          </button>
        </dialog>
      )}
    </div>
  )
}

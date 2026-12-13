// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api, errorText } from '../api/http'
import { Header } from '../components/Header'
import { classes } from '../components/slide-classes'
import { plural } from '../lib/plural'
import { useSession } from '../lib/sessionContext'

const providers = [
  { id: 'vk', label: 'ВКонтакте' },
  { id: 'yandex', label: 'Яндекс' },
]

// Пустая строка — ошибки нет.
function loginError(reason: string | null) {
  if (reason === null) {
    return ''
  }
  if (reason === 'cancelled') {
    return 'Вход отменён. Можно попробовать снова или войти по почте.'
  }
  if (reason === 'expired') {
    return 'Сеанс входа истёк. Начните вход заново.'
  }
  if (reason === 'blocked') {
    return 'Ваш аккаунт заблокирован. Обратитесь к администратору сервиса.'
  }
  if (reason === 'disabled') {
    return 'Этот способ входа пока недоступен.'
  }
  return 'Не удалось войти. Попробуйте ещё раз или войдите по почте.'
}

function SocialLogin({ next, busy }: Readonly<{ next: string; busy: boolean }>) {
  // undefined — список способов входа ещё загружается.
  const [enabled, setEnabled] = useState<string[]>()
  useEffect(() => {
    api
      .providers()
      .then(setEnabled)
      .catch(() => {
        setEnabled([])
      })
  }, [])
  const unavailable = providers.filter(({ id }) => enabled?.includes(id) !== true)
  return (
    <div className="social-login">
      {providers.map(({ id, label }) => {
        const className = `btn social-${id}`
        const href = `/api/auth/${id}/start?next=${encodeURIComponent(next)}`
        if (busy || enabled?.includes(id) !== true) {
          return (
            <button key={id} type="button" className={className} disabled>
              Войти через {label}
            </button>
          )
        }
        return (
          <a key={id} className={className} href={href}>
            Войти через {label}
          </a>
        )
      })}
      {enabled !== undefined && unavailable.length > 0 && (
        <span className="hint">Пока недоступен вход через {unavailable.map(({ label }) => label).join(' и ')}.</span>
      )}
    </div>
  )
}

type Mode = 'login' | 'register'

function Tab({ mode, current, label, onPick }: Readonly<{ mode: Mode; current: Mode; label: string; onPick: (m: Mode) => void }>) {
  const click = useCallback(() => {
    onPick(mode)
  }, [onPick, mode])
  return (
    <button type="button" role="tab" aria-selected={mode === current} className={classes(mode === current && 'on')} onClick={click}>
      {label}
    </button>
  )
}

interface FieldProperties {
  label: string
  type: string
  value: string
  onValue: (value: string) => void
  autoComplete: string
  hint?: string | undefined
  required?: boolean
  maxLength?: number
  minLength?: number | undefined
}

function Field({ label, onValue, hint, ...input }: Readonly<FieldProperties>) {
  const change = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      onValue(event.target.value)
    },
    [onValue],
  )
  return (
    <label className="field">
      <span className="label">{label}</span>
      <input {...input} onChange={change} />
      {hint !== undefined && <span className="hint">{hint}</span>}
    </label>
  )
}

// Только путь внутри сайта: «//evil.com» и «/\\evil.com» браузер считает чужим адресом.
function nextPath(raw: string) {
  if (/^\/(?![/\\])/u.test(raw) && !raw.startsWith('/login')) {
    return raw
  }
  return '/projects'
}

type Form = Readonly<{ email: string; password: string; name: string }>

function send(mode: Mode, form: Form) {
  if (mode === 'login') {
    return api.login(form.email, form.password)
  }
  return api.register(form.email, form.password, form.name)
}

/** Куда перейти после входа: в список — с числом перенесённых презентаций. */
function afterLogin(next: string, moved: number) {
  if (next !== '/projects' || moved <= 0) {
    return next
  }
  return `${next}?moved=${String(moved)}`
}

function useAuthSubmit(mode: Mode, form: Form, next: string) {
  const [searchParameters] = useSearchParams()
  const navigate = useNavigate()
  const { setUser } = useSession()
  const [error, setError] = useState(() => loginError(searchParameters.get('oauth_error')))
  const [busy, setBusy] = useState(false)
  const submit = useCallback(
    (event: { preventDefault: () => void }) => {
      event.preventDefault()
      void (async () => {
        setBusy(true)
        setError('')
        try {
          const answer = await send(mode, form)
          setUser(answer.user)
          await navigate(afterLogin(next, answer.moved))
        } catch (submitError) {
          setError(errorText(submitError))
        } finally {
          setBusy(false)
        }
      })()
    },
    [mode, form, next, navigate, setUser],
  )
  return { error, busy, submit }
}

function movedLabel(moved: number) {
  if (moved <= 0) {
    return ''
  }
  return ` (${String(moved)} ${plural(moved, ['презентация', 'презентации', 'презентаций'])})`
}

const MIN_PASSWORD = 8

// Что меняется на странице между входом и регистрацией.
const MODE_TEXT = {
  login: { title: 'Вход в генератор презентаций', submit: 'Войти', password: 'current-password', rules: {} },
  register: {
    title: 'Создайте аккаунт',
    submit: 'Зарегистрироваться',
    password: 'new-password',
    rules: { minLength: MIN_PASSWORD, hint: `Не короче ${String(MIN_PASSWORD)} символов` },
  },
} as const

export function Auth() {
  const [searchParameters] = useSearchParams()
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const next = nextPath(searchParameters.get('next') ?? '')
  const { error, busy, submit } = useAuthSubmit(mode, { email, password, name }, next)
  const movedText = movedLabel(Number(searchParameters.get('moved') ?? 0))
  const register = mode === 'register'
  const text = MODE_TEXT[mode]
  return (
    <div className="page auth">
      <Header />
      <main className="wrap narrow">
        <div className="auth-card">
          <h1 className="auth-title">{text.title}</h1>
          <div className="tabs" role="tablist">
            <Tab mode="login" current={mode} label="Вход" onPick={setMode} />
            <Tab mode="register" current={mode} label="Регистрация" onPick={setMode} />
          </div>
          <p className="hint">Войдите, чтобы презентации сохранились за вами и были доступны с другого компьютера. Созданные без входа тоже перейдут в аккаунт{movedText}.</p>
          <SocialLogin next={next} busy={busy} />
          <div className="email-divider hint">или по почте</div>
          <form className="form" onSubmit={submit}>
            {register && <Field label="Как к вам обращаться" type="text" value={name} onValue={setName} autoComplete="name" maxLength={200} />}
            <Field label="Электронная почта" type="email" value={email} onValue={setEmail} autoComplete="email" required />
            <Field
              label="Пароль"
              type="password"
              value={password}
              onValue={setPassword}
              autoComplete={text.password}
              required
              {...text.rules}
            />
            {error !== '' && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
            <button className="btn primary big" type="submit" disabled={busy}>
              {text.submit}
            </button>
          </form>
        </div>
      </main>
    </div>
  )
}

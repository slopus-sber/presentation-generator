// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api, errorText } from '../api/http'
import { Header } from '../components/Header'
import { plural } from '../lib/plural'
import { useSession } from '../lib/sessionContext'

const providers = [
  { id: 'vk', label: 'ВКонтакте' },
  { id: 'yandex', label: 'Яндекс' },
]

function loginError(reason: string | null) {
  if (reason === null) { return null }
  if (reason === 'cancelled') { return 'Вход отменён. Можно попробовать снова или войти по почте.' }
  if (reason === 'expired') { return 'Сеанс входа истёк. Начните вход заново.' }
  if (reason === 'disabled') { return 'Этот способ входа пока недоступен.' }
  return 'Не удалось войти. Попробуйте ещё раз или войдите по почте.'
}

function SocialLogin({ next, busy }: { next: string; busy: boolean }) {
  const [enabled, setEnabled] = useState<string[] | null>(null)
  useEffect(() => {
    api.providers().then(setEnabled).catch(() => { setEnabled([]) })
  }, [])
  const unavailable = providers.filter(({ id }) => enabled?.includes(id) !== true)
  return (
    <div className="social-login">
      {providers.map(({ id, label }) => {
        const className = `btn social-${id}`
        const href = `/api/auth/${id}/start?next=${encodeURIComponent(next)}`
        return !busy && enabled?.includes(id) === true ? (
          <a key={id} className={className} href={href}>Войти через {label}</a>
        ) : (
          <button key={id} type="button" className={className} disabled>Войти через {label}</button>
        )
      })}
      {enabled !== null && unavailable.length > 0 && (
        <span className="hint">Пока недоступен вход через {unavailable.map(({ label }) => label).join(' и ')}.</span>
      )}
    </div>
  )
}

type Mode = 'login' | 'register'

function Tab({ mode, current, label, onPick }: { mode: Mode; current: Mode; label: string; onPick: (m: Mode) => void }) {
  const click = useCallback(() => {
    onPick(mode)
  }, [onPick, mode])
  return (
    <button type="button" role="tab" aria-selected={mode === current} className={mode === current ? 'on' : ''} onClick={click}>
      {label}
    </button>
  )
}

type FieldProps = {
  label: string
  type: string
  value: string
  onValue: (v: string) => void
  autoComplete: string
  hint?: string | undefined
  required?: boolean
  maxLength?: number
  minLength?: number | undefined
}

function Field({ label, onValue, hint, ...input }: FieldProps) {
  const change = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      onValue(e.target.value)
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
  return /^\/(?![/\\])/u.test(raw) && !raw.startsWith('/login') ? raw : '/projects'
}

function useAuthSubmit(mode: Mode, form: { email: string; password: string; name: string }, next: string) {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { setUser } = useSession()
  const [error, setError] = useState(() => loginError(params.get('oauth_error')))
  const [busy, setBusy] = useState(false)
  const submit = useCallback(
    (e: { preventDefault: () => void }) => {
      e.preventDefault()
      void (async () => {
        setBusy(true)
        setError(null)
        try {
          const res = mode === 'login' ? await api.login(form.email, form.password) : await api.register(form.email, form.password, form.name)
          setUser(res.user)
          const moved = res.moved > 0 ? `?moved=${res.moved}` : ''
          await navigate(`${next}${next === '/projects' ? moved : ''}`)
        } catch (error_) {
          setError(errorText(error_))
        } finally {
          setBusy(false)
        }
      })()
    },
    [mode, form, next, navigate, setUser],
  )
  return { error, busy, submit }
}

const movedLabel = (moved: number) => (moved > 0 ? ` (${moved} ${plural(moved, ['презентация', 'презентации', 'презентаций'])})` : '')

export function Auth() {
  const [params] = useSearchParams()
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const next = nextPath(params.get('next') ?? '')
  const { error, busy, submit } = useAuthSubmit(mode, { email, password, name }, next)
  const movedText = movedLabel(Number(params.get('moved') ?? 0))
  const register = mode === 'register'
  return (
    <div className="page auth">
      <Header />
      <main className="wrap narrow">
        <div className="auth-card">
          <h1 className="auth-title">{register ? 'Создайте аккаунт' : 'Вход в генератор презентаций'}</h1>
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
              autoComplete={register ? 'new-password' : 'current-password'}
              minLength={register ? 8 : undefined}
              required
              hint={register ? 'Не короче 8 символов' : undefined}
            />
            {error !== null && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
            <button className="btn primary big" type="submit" disabled={busy}>
              {register ? 'Зарегистрироваться' : 'Войти'}
            </button>
          </form>
        </div>
      </main>
    </div>
  )
}

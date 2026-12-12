import { useCallback, useState, type ChangeEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api, errorText } from '../api/http'
import { Header } from '../components/Header'
import { plural } from '../lib/plural'
import { useSession } from '../lib/sessionContext'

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
  const navigate = useNavigate()
  const { setUser } = useSession()
  const [error, setError] = useState<string | null>(null)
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

export function Auth() {
  const [params] = useSearchParams()
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const { error, busy, submit } = useAuthSubmit(mode, { email, password, name }, nextPath(params.get('next') ?? ''))
  const moved = Number(params.get('moved') ?? 0)
  const movedText = moved > 0 ? ` (${moved} ${plural(moved, ['презентация', 'презентации', 'презентаций'])})` : ''
  const register = mode === 'register'
  return (
    <div className="page auth">
      <Header />
      <main className="wrap narrow">
        <div className="auth-card">
          <div className="tabs" role="tablist">
            <Tab mode="login" current={mode} label="Вход" onPick={setMode} />
            <Tab mode="register" current={mode} label="Регистрация" onPick={setMode} />
          </div>
          <p className="hint">Войдите, чтобы презентации сохранились за вами и были доступны с другого компьютера. Созданные без входа тоже перейдут в аккаунт{movedText}.</p>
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

import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api } from '../api/http'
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

export function Auth() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { setUser } = useSession()
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState(() => loginError(params.get('oauth_error')))
  const [busy, setBusy] = useState(false)
  const next = params.get('next') ?? '/projects'

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = mode === 'login' ? await api.login(email, password) : await api.register(email, password, name)
      setUser(res.user)
      const moved = res.moved ? `?moved=${res.moved}` : ''
      navigate(next.startsWith('/') ? `${next}${next === '/projects' ? moved : ''}` : '/projects')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const moved = Number(params.get('moved') || 0)
  return (
    <div className="page auth">
      <Header />
      <main className="wrap narrow">
        <div className="auth-card">
          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>
              Вход
            </button>
            <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')}>
              Регистрация
            </button>
          </div>
          <p className="hint">Войдите, чтобы презентации сохранились за вами и были доступны с другого компьютера. Созданные без входа тоже перейдут в аккаунт{moved ? ` (${moved} ${plural(moved, ['презентация', 'презентации', 'презентаций'])})` : ''}.</p>
          <SocialLogin next={next} busy={busy} />
          {error !== null && <p className="alert" role="alert">{error}</p>}
          <div className="email-divider hint">или по почте</div>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            {mode === 'register' && (
              <label className="field">
                <span className="label">Как к вам обращаться</span>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={200} />
              </label>
            )}
            <label className="field">
              <span className="label">Электронная почта</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </label>
            <label className="field">
              <span className="label">Пароль</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                minLength={mode === 'register' ? 8 : undefined}
                required
              />
              {mode === 'register' && <span className="hint">Не короче 8 символов</span>}
            </label>
            <button className="btn primary big" type="submit" disabled={busy}>
              {mode === 'login' ? 'Войти' : 'Зарегистрироваться'}
            </button>
          </form>
        </div>
      </main>
    </div>
  )
}

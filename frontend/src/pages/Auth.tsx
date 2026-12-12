import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api } from '../api/http'
import { Header } from '../components/Header'
import { plural } from '../lib/plural'
import { useSession } from '../lib/sessionContext'

export function Auth() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { setUser } = useSession()
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Только путь внутри сайта: «//evil.com» и «/\\evil.com» браузер считает чужим адресом
  const rawNext = params.get('next') ?? ''
  const next = /^\/(?![/\\])/u.test(rawNext) && !rawNext.startsWith('/login') ? rawNext : '/projects'

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = mode === 'login' ? await api.login(email, password) : await api.register(email, password, name)
      setUser(res.user)
      const moved = res.moved ? `?moved=${res.moved}` : ''
      navigate(`${next}${next === '/projects' ? moved : ''}`)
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
            <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() =>{  setMode('login'); }}>
              Вход
            </button>
            <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''} onClick={() =>{  setMode('register'); }}>
              Регистрация
            </button>
          </div>
          <p className="hint">Войдите, чтобы презентации сохранились за вами и были доступны с другого компьютера. Созданные без входа тоже перейдут в аккаунт{moved ? ` (${moved} ${plural(moved, ['презентация', 'презентации', 'презентаций'])})` : ''}.</p>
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
                <input type="text" value={name} onChange={(e) =>{  setName(e.target.value); }} autoComplete="name" maxLength={200} />
              </label>
            )}
            <label className="field">
              <span className="label">Электронная почта</span>
              <input type="email" value={email} onChange={(e) =>{  setEmail(e.target.value); }} autoComplete="email" required />
            </label>
            <label className="field">
              <span className="label">Пароль</span>
              <input
                type="password"
                value={password}
                onChange={(e) =>{  setPassword(e.target.value); }}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                minLength={mode === 'register' ? 8 : undefined}
                required
              />
              {mode === 'register' && <span className="hint">Не короче 8 символов</span>}
            </label>
            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
            <button className="btn primary big" type="submit" disabled={busy}>
              {mode === 'login' ? 'Войти' : 'Зарегистрироваться'}
            </button>
          </form>
        </div>
      </main>
    </div>
  )
}

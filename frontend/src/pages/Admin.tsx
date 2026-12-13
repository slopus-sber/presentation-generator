// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { ApiError, api, errorText } from '../api/http'
import type { AdminUser } from '../api/types'
import { Brand } from '../components/Header'

const UNAUTHORIZED = 401

function AdminHeader({ onLogout }: Readonly<{ onLogout?: (() => void) | undefined }>) {
  return (
    <header className="top">
      <Brand />
      <span className="product">Управление пользователями</span>
      {onLogout !== undefined && (
        <nav className="account" aria-label="Администратор">
          <button type="button" className="btn ghost small" onClick={onLogout}>
            Выйти
          </button>
        </nav>
      )}
    </header>
  )
}

function Field({ label, name, type, value, onValue, autoComplete }: Readonly<{ label: string; name: string; type: string; value: string; onValue: (value: string) => void; autoComplete: string }>) {
  const change = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      onValue(event.target.value)
    },
    [onValue],
  )
  return (
    <label className="field">
      <span className="label">{label}</span>
      <input name={name} type={type} value={value} onChange={change} autoComplete={autoComplete} required maxLength={200} />
    </label>
  )
}

function AdminLogin({ onDone }: Readonly<{ onDone: () => void }>) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = useCallback(
    (event: { preventDefault: () => void }) => {
      event.preventDefault()
      void (async () => {
        setBusy(true)
        setError('')
        try {
          await api.adminLogin(login, password)
          onDone()
        } catch (loginError) {
          setError(errorText(loginError))
        } finally {
          setBusy(false)
        }
      })()
    },
    [login, password, onDone],
  )
  return (
    <main className="wrap narrow">
      <form className="auth-card form" onSubmit={submit}>
        <h1 className="auth-title">Вход для администратора</h1>
        <Field label="Логин" name="login" type="text" value={login} onValue={setLogin} autoComplete="username" />
        <Field label="Пароль" name="password" type="password" value={password} onValue={setPassword} autoComplete="current-password" />
        {error !== '' && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary big" type="submit" disabled={busy}>
          Войти
        </button>
      </form>
    </main>
  )
}

// Что показывает строка и что делает её кнопка: у активного и у заблокированного.
const ROW = {
  active: { status: 'Активен', action: 'Заблокировать', button: 'btn small danger', row: undefined, send: 'adminBlock' },
  blocked: { status: 'Заблокирован', action: 'Разблокировать', button: 'btn small ghost', row: 'blocked', send: 'adminUnblock' },
} as const

function rowOf(user: AdminUser) {
  if (user.blocked) {
    return ROW.blocked
  }
  return ROW.active
}

function nameOf(user: AdminUser) {
  if (user.name === '') {
    return '—'
  }
  return user.name
}

function UserRow({ user, onChange }: Readonly<{ user: AdminUser; onChange: () => void }>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const row = rowOf(user)
  const toggle = useCallback(() => {
    void (async () => {
      setBusy(true)
      setError('')
      try {
        await api[row.send](user.id)
        onChange()
      } catch (toggleError) {
        setError(errorText(toggleError))
      } finally {
        setBusy(false)
      }
    })()
  }, [row, user.id, onChange])
  return (
    <tr className={row.row}>
      <td>{nameOf(user)}</td>
      <td>{user.email ?? 'Вход через ВКонтакте или Яндекс'}</td>
      <td>{new Date(user.created_at).toLocaleDateString('ru-RU')}</td>
      <td>{row.status}</td>
      <td>
        <button type="button" className={row.button} disabled={busy} onClick={toggle}>
          {row.action}
        </button>
        {error !== '' && (
          <span className="alert" role="alert">
            {error}
          </span>
        )}
      </td>
    </tr>
  )
}

function UserTable({ users, onChange }: Readonly<{ users: AdminUser[]; onChange: () => void }>) {
  if (users.length === 0) {
    return <p className="hint">Пока никто не зарегистрировался.</p>
  }
  return (
    <table className="admin-users">
      <thead>
        <tr>
          <th scope="col">Имя</th>
          <th scope="col">Почта</th>
          <th scope="col">Зарегистрирован</th>
          <th scope="col">Состояние</th>
          <th scope="col">Действие</th>
        </tr>
      </thead>
      <tbody>
        {users.map(user => (
          <UserRow key={user.id} user={user} onChange={onChange} />
        ))}
      </tbody>
    </table>
  )
}

// checking — проверяем сессию администратора, login — нужен вход, users — список.
type View = 'checking' | 'login' | 'users'

function useAdminUsers() {
  const [view, setView] = useState<View>('checking')
  const [users, setUsers] = useState<AdminUser[]>([])
  const [error, setError] = useState('')
  const load = useCallback(() => {
    void (async () => {
      try {
        setUsers(await api.adminUsers())
        setView('users')
      } catch (loadError) {
        if (loadError instanceof ApiError && loadError.status === UNAUTHORIZED) {
          setView('login')
          return
        }
        setError(errorText(loadError))
      }
    })()
  }, [])
  useEffect(load, [load])
  const loggedIn = useCallback(() => {
    setError('')
    load()
  }, [load])
  const logout = useCallback(() => {
    void (async () => {
      try {
        await api.adminLogout()
        setView('login')
      } catch (logoutError) {
        setError(errorText(logoutError, 'Не получилось выйти. Попробуйте ещё раз.'))
      }
    })()
  }, [])
  return { view, users, error, load, loggedIn, logout }
}

// Страница администратора: вход и блокировка пользователей.
export function Admin() {
  const { view, users, error, load, loggedIn, logout } = useAdminUsers()
  return (
    <div className="page auth">
      {view === 'users' && <AdminHeader onLogout={logout} />}
      {view !== 'users' && <AdminHeader />}
      {error !== '' && (
        <p className="alert wrap" role="alert">
          {error}
        </p>
      )}
      {view === 'login' && <AdminLogin onDone={loggedIn} />}
      {view === 'users' && (
        <main className="wrap admin-panel">
          <h1>Пользователи</h1>
          <p className="hint">Заблокированный пользователь не может войти, а открытые им страницы сразу перестают работать. Его презентации сохраняются.</p>
          <div className="admin-table">
            <UserTable users={users} onChange={load} />
          </div>
        </main>
      )}
    </div>
  )
}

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

function UserRow({ user, onChange }: Readonly<{ user: AdminUser; onChange: (user: AdminUser) => void }>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const toggle = useCallback(() => {
    void (async () => {
      setBusy(true)
      setError('')
      try {
        onChange(await api.adminSetBlocked(user.id, !user.blocked))
      } catch (toggleError) {
        setError(errorText(toggleError))
      } finally {
        setBusy(false)
      }
    })()
  }, [user, onChange])
  const contact = user.email ?? 'Вход через ВКонтакте или Яндекс'
  return (
    <tr className={user.blocked ? 'blocked' : undefined}>
      <td>{user.name === '' ? '—' : user.name}</td>
      <td>{contact}</td>
      <td>{new Date(user.created_at).toLocaleDateString('ru-RU')}</td>
      <td>{user.blocked ? 'Заблокирован' : 'Активен'}</td>
      <td>
        <button type="button" className={`btn small ${user.blocked ? 'ghost' : 'danger'}`} disabled={busy} onClick={toggle}>
          {user.blocked ? 'Разблокировать' : 'Заблокировать'}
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

function UserTable({ users, onChange }: Readonly<{ users: AdminUser[]; onChange: (user: AdminUser) => void }>) {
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
        {users.map((user) => (
          <UserRow key={user.id} user={user} onChange={onChange} />
        ))}
      </tbody>
    </table>
  )
}

// Пользователи для админки: undefined — проверяем сессию, null — нужен вход.
function useAdminUsers() {
  const [users, setUsers] = useState<AdminUser[] | null>()
  const [error, setError] = useState('')
  const load = useCallback(() => {
    api
      .adminUsers()
      .then(setUsers)
      .catch((loadError: unknown) => {
        if (loadError instanceof ApiError && loadError.status === UNAUTHORIZED) {
          setUsers(null)
          return
        }
        setError(errorText(loadError))
      })
  }, [])
  useEffect(load, [load])
  const replace = useCallback((changed: AdminUser) => {
    setUsers((list) => list?.map((user) => (user.id === changed.id ? changed : user)))
  }, [])
  const loggedIn = useCallback(() => {
    setError('')
    load()
  }, [load])
  const logout = useCallback(() => {
    void (async () => {
      try {
        await api.adminLogout()
        setUsers(null)
      } catch (logoutError) {
        setError(errorText(logoutError, 'Не получилось выйти. Попробуйте ещё раз.'))
      }
    })()
  }, [])
  return { users, error, loggedIn, replace, logout }
}

// Страница администратора: вход и блокировка пользователей.
export function Admin() {
  const { users, error, loggedIn, replace, logout } = useAdminUsers()
  const signedIn = users !== null && users !== undefined
  return (
    <div className="page auth">
      <AdminHeader onLogout={signedIn ? logout : undefined} />
      {error !== '' && (
        <p className="alert wrap" role="alert">
          {error}
        </p>
      )}
      {users === null && <AdminLogin onDone={loggedIn} />}
      {signedIn && (
        <main className="wrap">
          <h1 className="auth-title">Пользователи</h1>
          <p className="hint">Заблокированный пользователь не может войти, а открытые им страницы сразу перестают работать. Его презентации сохраняются.</p>
          <UserTable users={users} onChange={replace} />
        </main>
      )}
    </div>
  )
}

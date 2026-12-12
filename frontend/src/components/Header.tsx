import { Link, NavLink, useLocation, useNavigate } from 'react-router'
import { api } from '../api/http'
import { useSession } from '../lib/sessionContext'

export function Brand() {
  return (
    <Link to="/" className="brand" aria-label="На главную">
      <img src="/brand/logo-color.svg" alt="Министерство образования Свердловской области" />
    </Link>
  )
}

export function AccountNav() {
  const { user, setUser } = useSession()
  const navigate = useNavigate()
  const loc = useLocation()
  return (
    <nav className="account" aria-label="Аккаунт">
      <NavLink to="/projects" className="navlink">
        Мои презентации
      </NavLink>
      {user ? (
        <>
          <span className="who">{user.name || user.email}</span>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              void (async () => {
                try {
                  await api.logout()
                  setUser(null)
                  await navigate('/')
                } catch (e) {
                  window.alert(e instanceof Error ? e.message : 'Не получилось выйти. Попробуйте ещё раз.')
                }
              })()
            }}
          >
            Выйти
          </button>
        </>
      ) : (
        <Link to={loc.pathname === '/login' ? '/login' : `/login?next=${encodeURIComponent(loc.pathname)}`} className="btn ghost small">
          Войти
        </Link>
      )}
    </nav>
  )
}

export function Header() {
  return (
    <header className="top">
      <Brand />
      <span className="product">Генератор презентаций</span>
      <AccountNav />
    </header>
  )
}

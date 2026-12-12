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
          <span className="who" title={user.email}>
            Вы вошли как <b>{user.name || user.email}</b>
          </span>
          <button
            type="button"
            className="btn ghost small"
            onClick={async () => {
              await api.logout()
              setUser(null)
              navigate('/')
            }}
          >
            Выйти
          </button>
        </>
      ) : (
        <Link to={`/login?next=${encodeURIComponent(loc.pathname)}`} className="btn ghost small">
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

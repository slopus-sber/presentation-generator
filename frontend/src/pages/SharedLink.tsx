import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api } from '../api/http'
import { AccountNav, Brand } from '../components/Header'

// Ссылка-приглашение /s/:token: сервер запоминает посетителя участником, и мы открываем проект.
export function SharedLink() {
  const { token = '' } = useParams()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .openShared(token)
      .then((r) => !cancelled && navigate(`/p/${r.id}`, { replace: true }))
      .catch((e) => !cancelled && setError((e as Error).message))
    return () => {
      cancelled = true
    }
  }, [token, navigate])

  return (
    <div className="page">
      <header className="top">
        <Brand />
        <AccountNav />
      </header>
      <main className="wrap narrow center-box">
        {error ? (
          <>
            <h1>Не получается открыть презентацию</h1>
            <p className="lead">{error.replace(/\.$/u, '')}. Попросите у автора новую ссылку.</p>
            <Link to="/" className="btn primary">
              Создать свою презентацию
            </Link>
          </>
        ) : (
          <p className="lead">Открываем презентацию…</p>
        )}
      </main>
    </div>
  )
}

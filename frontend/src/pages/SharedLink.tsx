// Copyright (c) 2026 SLOPUS Team
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, errorText } from '../api/http'
import { AccountNav, Brand } from '../components/Header'

// Ссылка-приглашение /s/:token: сервер запоминает посетителя участником, и мы открываем проект.
export function SharedLink() {
  const { token = '' } = useParams()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const r = await api.openShared(token)
        if (!cancelled) {
          await navigate(`/p/${r.id}`, { replace: true })
        }
      } catch (e) {
        if (!cancelled) {
          setError(errorText(e))
        }
      }
    })()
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
        {error === null ? (
          <p className="lead">Открываем презентацию…</p>
        ) : (
          <>
            <h1>Не получается открыть презентацию</h1>
            <p className="lead">{error.replace(/\.$/u, '')}. Попросите у автора новую ссылку.</p>
            <Link to="/" className="btn primary">
              Создать свою презентацию
            </Link>
          </>
        )}
      </main>
    </div>
  )
}

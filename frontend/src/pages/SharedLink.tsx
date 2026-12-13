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
    const visit = new AbortController()
    void (async () => {
      try {
        const shared = await api.openShared(token)
        if (!visit.signal.aborted) {
          await navigate(`/p/${shared.id}`, { replace: true })
        }
      } catch (openError) {
        if (!visit.signal.aborted) {
          setError(errorText(openError))
        }
      }
    })()
    return () => {
      visit.abort()
    }
  }, [token, navigate])

  return (
    <div className="page">
      <header className="top">
        <Brand />
        <AccountNav />
      </header>
      <main className="wrap narrow center-box">
        {error === null && <p className="lead">Открываем презентацию…</p>}
        {error !== null && (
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

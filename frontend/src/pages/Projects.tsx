import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { api } from '../api/http'
import type { ProjectBrief } from '../api/types'
import { Header } from '../components/Header'
import { SlideView } from '../components/SlideView'
import { plural } from '../lib/plural'
import { useSession } from '../lib/sessionContext'

const fmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

export function Projects() {
  const { user, ready } = useSession()
  const [items, setItems] = useState<ProjectBrief[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [params] = useSearchParams()
  const moved = Number(params.get('moved') || 0)

  useEffect(() => {
    api
      .projects()
      .then(setItems)
      .catch((e) => setError(e.message))
  }, [user])

  const remove = async (p: ProjectBrief) => {
    if (!window.confirm(`Удалить презентацию «${p.title}»? Восстановить её будет нельзя.`)) return
    try {
      await api.deleteProject(p.id)
      setItems((list) => list?.filter((x) => x.id !== p.id) ?? null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="page cabinet">
      <Header />
      <main className="wrap">
        <div className="cabinet-head">
          <h1>Мои презентации</h1>
          <Link to="/" className="btn primary">
            Новая презентация
          </Link>
        </div>
        {moved > 0 && (
          <p className="note-box">
            Презентации, созданные без входа, теперь в вашем аккаунте: {moved}.
          </p>
        )}
        {ready && !user && (
          <p className="note-box">
            Вы не вошли: презентации привязаны к этому браузеру. <Link to="/login?next=/projects">Войдите или зарегистрируйтесь</Link>, чтобы открыть их на другом компьютере — они перейдут в ваш аккаунт.
          </p>
        )}
        {error && <p className="alert">{error}</p>}
        {items === null ? (
          <p className="hint">Загружаем…</p>
        ) : items.length === 0 ? (
          <div className="empty-list">
            <p>Здесь появятся ваши презентации.</p>
            <Link to="/" className="btn primary">
              Создать первую
            </Link>
          </div>
        ) : (
          <ul className="grid">
            {items.map((p) => (
              <li key={p.id} className="pcard">
                <Link to={`/p/${p.id}`} className="pcover" tabIndex={-1} aria-hidden="true">
                  {p.cover ? <SlideView slide={p.cover} n={1} /> : <div className="slide placeholder">{p.status === 'error' ? 'Не получилось' : 'Готовим…'}</div>}
                </Link>
                <div className="pmeta">
                  <Link to={`/p/${p.id}`} className="ptitle stretched">
                    {p.title}
                  </Link>
                  <span className="pdate">
                    {fmt.format(new Date(p.updated_at))}
                    {p.slide_count > 0 && ` · ${p.slide_count} ${plural(p.slide_count, ['слайд', 'слайда', 'слайдов'])}`}
                    {p.status === 'generating' && ' · готовится'}
                    {p.status === 'error' && ' · ошибка'}
                  </span>
                </div>
                <div className="pactions">
                  <Link to={`/p/${p.id}`} className="btn primary small">
                    Открыть
                  </Link>
                  <button type="button" className="icon-btn danger" onClick={() => remove(p)} aria-label={`Удалить «${p.title}»`} title="Удалить">
                    <span className="ico trash" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  )
}

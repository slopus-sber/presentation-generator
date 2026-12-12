import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { api } from '../api/http'
import type { ProjectBrief } from '../api/types'
import { Header } from '../components/Header'
import { SlideView } from '../components/SlideView'
import { plural } from '../lib/plural'
import { useSession } from '../lib/sessionContext'

const fmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
const ROLE_LABEL = { editor: 'можно редактировать', viewer: 'только просмотр' } as const
const isMine = (p: ProjectBrief) => !p.role || p.role === 'owner'

export function Projects() {
  const { user, ready } = useSession()
  const [items, setItems] = useState<ProjectBrief[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [params] = useSearchParams()
  const moved = Number(params.get('moved') || 0)

  const load = useCallback(() => {
    void (async () => {
      try {
        setItems(await api.projects())
        setError(null)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Не получилось загрузить список')
      }
    })()
  }, [])
  useEffect(load, [user, load])

  // Пока что-то готовится, обновляем список сами: статус «готовится» сменится без перезагрузки
  const generating = items?.some((p) => p.status === 'generating') ?? false
  useEffect(() => {
    const t = generating ? window.setInterval(load, 5000) : undefined
    return () => {
      window.clearInterval(t)
    }
  }, [generating, load])

  const remove = async (p: ProjectBrief) => {
    if (!window.confirm(`Удалить презентацию «${p.title}»? Восстановить её будет нельзя.`)) {
      return
    }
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
        {error && (
          <p className="alert" role="alert">
            {error}{' '}
            <button type="button" className="linkbtn" onClick={load}>
              Повторить
            </button>
          </p>
        )}
        {items === null ? (
          !error && <p className="hint">Загружаем…</p>
        ) : items.length === 0 ? (
          <div className="empty-list">
            <p>Здесь появятся ваши презентации.</p>
            <Link to="/" className="btn primary">
              Создать первую
            </Link>
          </div>
        ) : (
          <>
            {!items.some(isMine) && (
              <div className="empty-list">
                <p>Своих презентаций пока нет.</p>
                <Link to="/" className="btn primary">
                  Создать первую
                </Link>
              </div>
            )}
            <ProjectGrid items={items.filter(isMine)} onRemove={remove} />
            {items.some((p) => !isMine(p)) && (
              <>
                <h2 className="section-title">Доступные по ссылке</h2>
                <ProjectGrid items={items.filter((p) => !isMine(p))} />
              </>
            )}
          </>
        )}
      </main>
    </div>
  )
}

function ProjectGrid({ items, onRemove }: { items: ProjectBrief[]; onRemove?: (p: ProjectBrief) => void }) {
  if (items.length === 0) {
    return null
  }
  return (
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
              {p.role && p.role !== 'owner' && ` · ${ROLE_LABEL[p.role]}`}
              {p.role === 'owner' && p.access && p.access !== 'private' && ' · открыт доступ по ссылке'}
            </span>
          </div>
          <div className="pactions">
            <Link to={`/p/${p.id}`} className="btn primary small">
              Открыть
            </Link>
            {onRemove && (
              <button type="button" className="icon-btn danger" onClick={() =>{  onRemove(p); }} aria-label={`Удалить «${p.title}»`} title="Удалить">
                <span className="ico trash" aria-hidden="true" />
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}

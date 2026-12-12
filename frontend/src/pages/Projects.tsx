import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { api, errorText } from '../api/http'
import type { ProjectBrief } from '../api/types'
import { Header } from '../components/Header'
import { SlideView } from '../components/SlideView'
import { plural } from '../lib/plural'
import { useSession } from '../lib/sessionContext'

const fmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
const ROLE_LABEL = { editor: 'можно редактировать', viewer: 'только просмотр' } as const
const isMine = (p: ProjectBrief) => p.role === undefined || p.role === 'owner'
const isShared = (p: ProjectBrief) => !isMine(p)

// Список проектов: загрузка, автообновление, пока что-то готовится, и удаление.
function useProjects() {
  const [items, setItems] = useState<ProjectBrief[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    void (async () => {
      try {
        setItems(await api.projects())
        setError(null)
      } catch (e) {
        setError(errorText(e, 'Не получилось загрузить список'))
      }
    })()
  }, [])
  useEffect(() => {
    load()
  }, [load])

  // Пока что-то готовится, обновляем список сами: статус «готовится» сменится без перезагрузки.
  const generating = items?.some((p) => p.status === 'generating') ?? false
  useEffect(() => {
    const t = generating ? window.setInterval(load, 5000) : undefined
    return () => {
      window.clearInterval(t)
    }
  }, [generating, load])

  const remove = useCallback((p: ProjectBrief) => {
    if (!window.confirm(`Удалить презентацию «${p.title}»? Восстановить её будет нельзя.`)) {
      return
    }
    void (async () => {
      try {
        await api.deleteProject(p.id)
        setItems((list) => list?.filter((x) => x.id !== p.id) ?? null)
      } catch (e) {
        setError(errorText(e))
      }
    })()
  }, [])
  return { items, error, load, remove }
}

function EmptyList({ text }: { text: string }) {
  return (
    <div className="empty-list">
      <p>{text}</p>
      <Link to="/" className="btn primary">
        Создать первую
      </Link>
    </div>
  )
}

function ProjectList({ items, onRemove }: { items: ProjectBrief[]; onRemove: (p: ProjectBrief) => void }) {
  const mine = useMemo(() => items.filter((p) => isMine(p)), [items])
  const shared = useMemo(() => items.filter((p) => isShared(p)), [items])
  if (items.length === 0) {
    return <EmptyList text="Здесь появятся ваши презентации." />
  }
  return (
    <>
      {mine.length === 0 && <EmptyList text="Своих презентаций пока нет." />}
      <ProjectGrid items={mine} onRemove={onRemove} />
      {shared.length > 0 && (
        <>
          <h2 className="section-title">Доступные по ссылке</h2>
          <ProjectGrid items={shared} />
        </>
      )}
    </>
  )
}

// Вход или выход меняет набор проектов: страница монтируется заново и перечитывает список.
export function Projects() {
  const { user } = useSession()
  return <ProjectsPage key={user?.id ?? 'guest'} />
}

function ProjectsPage() {
  const { user, ready } = useSession()
  const { items, error, load, remove } = useProjects()
  const [params] = useSearchParams()
  const moved = Number(params.get('moved') ?? 0)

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
        {moved > 0 && <p className="note-box">Презентации, созданные без входа, теперь в вашем аккаунте: {moved}.</p>}
        {ready && !user && (
          <p className="note-box">
            Вы не вошли: презентации привязаны к этому браузеру. <Link to="/login?next=/projects">Войдите или зарегистрируйтесь</Link>, чтобы открыть их на другом компьютере — они перейдут в ваш аккаунт.
          </p>
        )}
        {error !== null && (
          <p className="alert" role="alert">
            {error}{' '}
            <button type="button" className="linkbtn" onClick={load}>
              Повторить
            </button>
          </p>
        )}
        {items === null ? error === null && <p className="hint">Загружаем…</p> : <ProjectList items={items} onRemove={remove} />}
      </main>
    </div>
  )
}

function metaText(p: ProjectBrief) {
  const parts = [fmt.format(new Date(p.updated_at))]
  if (p.slide_count > 0) {
    parts.push(`${p.slide_count} ${plural(p.slide_count, ['слайд', 'слайда', 'слайдов'])}`)
  }
  if (p.status === 'generating') {
    parts.push('готовится')
  }
  if (p.status === 'error') {
    parts.push('ошибка')
  }
  if (p.role !== undefined && p.role !== 'owner') {
    parts.push(ROLE_LABEL[p.role])
  }
  if (p.role === 'owner' && p.access !== undefined && p.access !== 'private') {
    parts.push('открыт доступ по ссылке')
  }
  return parts.join(' · ')
}

function ProjectCard({ p, onRemove }: { p: ProjectBrief; onRemove?: ((p: ProjectBrief) => void) | undefined }) {
  const remove = useCallback(() => {
    onRemove?.(p)
  }, [onRemove, p])
  return (
    <li className="pcard">
      <Link to={`/p/${p.id}`} className="pcover" tabIndex={-1} aria-hidden="true">
        {p.cover ? <SlideView slide={p.cover} n={1} /> : <div className="slide placeholder">{p.status === 'error' ? 'Не получилось' : 'Готовим…'}</div>}
      </Link>
      <div className="pmeta">
        <Link to={`/p/${p.id}`} className="ptitle stretched">
          {p.title}
        </Link>
        <span className="pdate">{metaText(p)}</span>
      </div>
      <div className="pactions">
        <Link to={`/p/${p.id}`} className="btn primary small">
          Открыть
        </Link>
        {onRemove && (
          <button type="button" className="icon-btn danger" onClick={remove} aria-label={`Удалить «${p.title}»`} title="Удалить">
            <span className="ico trash" aria-hidden="true" />
          </button>
        )}
      </div>
    </li>
  )
}

function ProjectGrid({ items, onRemove }: { items: ProjectBrief[]; onRemove?: (p: ProjectBrief) => void }) {
  if (items.length === 0) {
    return null
  }
  return (
    <ul className="grid">
      {items.map((p) => (
        <ProjectCard key={p.id} p={p} onRemove={onRemove} />
      ))}
    </ul>
  )
}

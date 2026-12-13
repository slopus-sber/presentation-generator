// Copyright (c) 2026 SLOPUS Team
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
// Пока что-то готовится, список перечитывается так часто.
const REFRESH_MS = 5000

// Список проектов: загрузка, автообновление, пока что-то готовится, и удаление.
function useProjects() {
  const [items, setItems] = useState<ProjectBrief[]>()
  // Пустая строка — ошибки нет.
  const [error, setError] = useState('')
  const load = useCallback(() => {
    void (async () => {
      try {
        setItems(await api.projects())
        setError('')
      } catch (loadError) {
        setError(errorText(loadError, 'Не получилось загрузить список'))
      }
    })()
  }, [])
  useEffect(() => {
    load()
  }, [load])

  // Пока что-то готовится, обновляем список сами: статус «готовится» сменится без перезагрузки.
  const generating = items?.some(p => p.status === 'generating') ?? false
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    if (generating) {
      timer = globalThis.setInterval(load, REFRESH_MS)
    }
    return () => {
      globalThis.clearInterval(timer)
    }
  }, [generating, load])

  const remove = useCallback((p: ProjectBrief) => {
    if (!globalThis.confirm(`Удалить презентацию «${p.title}»? Восстановить её будет нельзя.`)) {
      return
    }
    void (async () => {
      try {
        await api.deleteProject(p.id)
        setItems(list => list?.filter(x => x.id !== p.id))
      } catch (removeError) {
        setError(errorText(removeError))
      }
    })()
  }, [])
  return { items, error, load, remove }
}

function EmptyList({ text }: Readonly<{ text: string }>) {
  return (
    <div className="empty-list">
      <span className="empty-ico" aria-hidden="true" />
      <h2>{text}</h2>
      <p>Напишите тему или прикрепите доклад — первые слайды будут готовы через пару минут.</p>
      <Link to="/" className="btn primary">
        <span className="ico plus" aria-hidden="true" /> Создать презентацию
      </Link>
    </div>
  )
}

// Первая плитка сетки — как «Пустая презентация» в привычных редакторах.
function NewCard() {
  return (
    <li className="pcard pnew">
      <Link to="/" className="pnew-link">
        <span className="pnew-plus" aria-hidden="true">
          <span className="ico plus" />
        </span>
        <b>Новая презентация</b>
        <span className="pdate">По теме или по докладу</span>
      </Link>
    </li>
  )
}

function ProjectList({ items, onRemove }: Readonly<{ items: ProjectBrief[]; onRemove: (p: ProjectBrief) => void }>) {
  const mine = useMemo(() => items.filter(p => isMine(p)), [items])
  const shared = useMemo(() => items.filter(p => isShared(p)), [items])
  if (items.length === 0) {
    return <EmptyList text="Здесь появятся ваши презентации" />
  }
  return (
    <>
      {mine.length === 0 && <EmptyList text="Своих презентаций пока нет" />}
      {mine.length > 0 && <h2 className="section-title">Мои</h2>}
      <ProjectGrid items={mine} onRemove={onRemove} withNew />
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
  const [searchParameters] = useSearchParams()
  const moved = Number(searchParameters.get('moved') ?? 0)

  return (
    <div className="page cabinet">
      <Header />
      <main className="wrap">
        <div className="cabinet-head">
          <div>
            <h1>Мои презентации</h1>
            <p className="hint">Нажмите на карточку, чтобы открыть презентацию и продолжить работу.</p>
          </div>
          <Link to="/" className="btn primary">
            <span className="ico plus" aria-hidden="true" /> Новая презентация
          </Link>
        </div>
        {moved > 0 && <p className="note-box">Презентации, созданные без входа, теперь в вашем аккаунте: {moved}.</p>}
        {ready && !user && (
          <p className="note-box">
            Вы не вошли: презентации привязаны к этому браузеру. <Link to="/login?next=/projects">Войдите или зарегистрируйтесь</Link>, чтобы открыть их на другом компьютере — они перейдут в ваш аккаунт.
          </p>
        )}
        {error !== '' && (
          <p className="alert" role="alert">
            {error}{' '}
            <button type="button" className="linkbtn" onClick={load}>
              Повторить
            </button>
          </p>
        )}
        {items === undefined && error === '' && <p className="hint">Загружаем…</p>}
        {items !== undefined && <ProjectList items={items} onRemove={remove} />}
      </main>
    </div>
  )
}

function metaText(p: ProjectBrief) {
  const parts = [fmt.format(new Date(p.updated_at))]
  if (p.slide_count > 0) {
    parts.push(`${String(p.slide_count)} ${plural(p.slide_count, ['слайд', 'слайда', 'слайдов'])}`)
  }
  if (p.role !== undefined && p.role !== 'owner') {
    parts.push(ROLE_LABEL[p.role])
  }
  if (p.role === 'owner' && p.access !== undefined && p.access !== 'private') {
    parts.push('открыт доступ по ссылке')
  }
  return parts.join(' · ')
}

const STATUS = { generating: ['Готовится…', 'busy'], error: ['Не получилось', 'bad'] } as const

function StatusPill({ p }: Readonly<{ p: ProjectBrief }>) {
  if (p.status !== 'generating' && p.status !== 'error') {
    return false
  }
  const [text, cls] = STATUS[p.status]
  return <span className={`pstatus ${cls}`}>{text}</span>
}

function ProjectCard({ p, onRemove }: Readonly<{ p: ProjectBrief; onRemove?: ((p: ProjectBrief) => void) | undefined }>) {
  const remove = useCallback(() => {
    onRemove?.(p)
  }, [onRemove, p])
  return (
    <li className="pcard">
      <div className="pcover">
        {p.cover && <SlideView slide={p.cover} n={1} />}
        {!p.cover && <div className="slide placeholder" />}
        <StatusPill p={p} />
      </div>
      <div className="pmeta">
        <Link to={`/p/${p.id}`} className="ptitle stretched">
          {p.title}
        </Link>
        <span className="pdate">{metaText(p)}</span>
      </div>
      {onRemove && (
        <button type="button" className="icon-btn danger pdelete" onClick={remove} aria-label={`Удалить «${p.title}»`} title="Удалить">
          <span className="ico trash" aria-hidden="true" />
        </button>
      )}
    </li>
  )
}

function ProjectGrid({ items, onRemove, withNew = false }: Readonly<{ items: ProjectBrief[]; onRemove?: (p: ProjectBrief) => void; withNew?: boolean }>) {
  if (items.length === 0) {
    return false
  }
  return (
    <ul className="grid">
      {withNew && <NewCard />}
      {items.map(p => (
        <ProjectCard key={p.id} p={p} onRemove={onRemove} />
      ))}
    </ul>
  )
}

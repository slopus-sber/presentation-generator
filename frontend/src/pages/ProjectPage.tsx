// Copyright (c) 2026 SLOPUS Team
import { Link, useParams } from 'react-router'
import { AccountNav, Brand } from '../components/Header'
import { ProjectEditor } from '../editor/ProjectEditor'
import { useEditor } from '../editor/useEditor'

const reload = () => {
  globalThis.location.reload()
}

function ProjectError({ error, missing }: Readonly<{ error: string; missing: boolean }>) {
  return (
    <div className="page">
      <header className="top">
        <Brand />
        <AccountNav />
      </header>
      <main className="wrap narrow center-box">
        {missing && (
          <>
            <h1>Презентация не найдена</h1>
            <p className="lead">Её удалили, или она создана в другом браузере. Войдите в аккаунт, чтобы увидеть все свои презентации. Если вам прислали ссылку, попросите автора открыть доступ.</p>
            <Link to="/" className="btn primary">
              Создать новую
            </Link>
          </>
        )}
        {!missing && (
          <>
            <h1>Не получилось открыть презентацию</h1>
            <p className="lead">{error}</p>
            <button type="button" className="btn primary" onClick={reload}>
              Попробовать ещё раз
            </button>
          </>
        )}
      </main>
    </div>
  )
}

export function ProjectPage() {
  const { id = '' } = useParams()
  const editor = useEditor(id)
  const { state } = editor
  if (state.error !== null && !state.project) {
    return <ProjectError error={state.error} missing={state.errorStatus === 404 || state.errorStatus === 403} />
  }
  return <ProjectEditor id={id} editor={editor} />
}

// Copyright (c) 2026 SLOPUS Team
import { useCallback, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, errorText } from '../api/http'
import { Composer, type ComposerValue } from '../components/Composer'
import { Header } from '../components/Header'

function About() {
  return (
    <section className="features" aria-label="Возможности">
      <div>
        <span className="feat-ico f-brand" aria-hidden="true" />
        <h2>Редактирование</h2>
        <p>Правьте слайды на сайте или в PowerPoint.</p>
      </div>
      <div>
        <span className="feat-ico f-doc" aria-hidden="true" />
        <h2>Текст выступления</h2>
        <p>Скачайте речь для каждого слайда в одном файле Word.</p>
      </div>
      <div>
        <span className="feat-ico f-lock" aria-hidden="true" />
        <h2>Защита данных</h2>
        <p>Скроем имена и контакты перед отправкой ассистенту.</p>
      </div>
    </section>
  )
}

export function Landing() {
  const navigate = useNavigate()
  const [value, setValue] = useState<ComposerValue>({ prompt: '', files: [], slides: 0, speaker: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = useCallback(() => {
    void (async () => {
      setBusy(true)
      setError(null)
      try {
        const project = await api.createProject(value)
        await navigate(`/p/${project.id}`)
      } catch (createError) {
        setError(errorText(createError))
        setBusy(false)
      }
    })()
  }, [value, navigate])

  return (
    <div className="page landing">
      <Header />
      <main>
        <section className="hero">
          <h1>Из доклада <span className="hero-accent">в презентацию</span></h1>
          <p className="lead">Прикрепите файл или напишите тему. Ассистент создаст презентацию в фирменном стиле Министерства образования Свердловской области.</p>
          <Composer value={value} onChange={setValue} onSubmit={submit} busy={busy} error={error} />
        </section>

        <About />
      </main>
      <footer className="foot">
        Министерство образования Свердловской области · Генератор презентаций · <Link to="/help">Как пользоваться</Link>
      </footer>
    </div>
  )
}

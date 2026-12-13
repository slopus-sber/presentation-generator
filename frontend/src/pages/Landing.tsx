// Copyright (c) 2026 SLOPUS Team
import { useCallback, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, errorText } from '../api/http'
import { Composer, type ComposerValue } from '../components/Composer'
import { Header } from '../components/Header'

// Три шага от темы до файла: человек сразу видит, где он и что будет дальше.
function Guide() {
  return (
    <ol className="guide" aria-label="Как это работает">
      <li className="now">
        <b>Опишите задачу</b>
        <span>Тема, текст доклада или файлы</span>
      </li>
      <li>
        <b>Проверьте слайды</b>
        <span>Правьте на слайде или попросите ассистента</span>
      </li>
      <li>
        <b>Скачайте</b>
        <span>Файл для PowerPoint, готовый к выступлению</span>
      </li>
    </ol>
  )
}

// Описание сервиса под формой: статичный текст.
function About() {
  return (
    <section className="features" aria-label="Возможности">
      <div>
        <span className="feat-ico f-doc" aria-hidden="true" />
        <h2>По докладу или по теме</h2>
        <p>Прикрепите доклад — слайды соберутся по нему. Доклада нет — напишите тему, и содержание подготовит ассистент.</p>
      </div>
      <div>
        <span className="feat-ico f-brand" aria-hidden="true" />
        <h2>Фирменный стиль министерства</h2>
        <p>Шрифт, цвета и логотип — как в фирменном стиле министерства. Файл открывается в PowerPoint, весь текст можно править.</p>
      </div>
      <div>
        <span className="feat-ico f-lock" aria-hidden="true" />
        <h2>Без персональных данных</h2>
        <p>ФИО, телефоны и адреса почты из ваших материалов не покидают сервис.</p>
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
          <h1>Презентация по докладу или по теме — за пару минут</h1>
          <p className="lead">Опишите, о чём выступление, — слайды соберутся сами. Потом их можно поправить и скачать для PowerPoint.</p>
          <Guide />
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

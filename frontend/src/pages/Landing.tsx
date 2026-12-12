import { useCallback, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, errorText } from '../api/http'
import { Composer, type ComposerValue } from '../components/Composer'
import { Header } from '../components/Header'

// Описание сервиса под формой: статичный текст.
function About() {
  return (
    <>
      <section className="features">
        <div>
          <h2>По докладу или по теме</h2>
          <p>Прикрепите доклад — слайды соберутся по нему. Доклада нет — напишите тему, и содержание подготовит ассистент.</p>
        </div>
        <div>
          <h2>Фирменный стиль министерства</h2>
          <p>Шрифт, цвета и логотип — как в фирменном стиле министерства. Файл открывается в PowerPoint, весь текст можно править.</p>
        </div>
        <div>
          <h2>Без персональных данных</h2>
          <p>ФИО, телефоны и адреса почты из ваших материалов не покидают сервис.</p>
        </div>
      </section>

      <section className="steps-row" aria-label="Как это работает">
        <ol>
          <li>
            <b>Опишите задачу</b>
            <span>Тема, текст доклада или файлы</span>
          </li>
          <li>
            <b>Проверьте слайды</b>
            <span>Правьте на слайде или словами в чате</span>
          </li>
          <li>
            <b>Скачайте презентацию</b>
            <span>Готово к выступлению</span>
          </li>
        </ol>
      </section>
    </>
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
      } catch (e) {
        setError(errorText(e))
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
          <p className="lead">Слайды собираются на официальном шаблоне министерства. Дальше их можно поправить в редакторе или попросить ассистента в чате и скачать для PowerPoint.</p>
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

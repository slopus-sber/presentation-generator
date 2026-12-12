import { useState } from 'react'
import { useNavigate } from 'react-router'
import { api } from '../api/http'
import { Composer, type ComposerValue } from '../components/Composer'
import { Header } from '../components/Header'

const EXAMPLES = ['История Китая', 'Итоги учебного года для родительского собрания', 'Профориентация школьников: тренды 2026 года', 'Безопасность детей в интернете']

export function Landing() {
  const navigate = useNavigate()
  const [value, setValue] = useState<ComposerValue>({ prompt: '', files: [], slides: 10, speaker: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const project = await api.createProject(value)
      navigate(`/p/${project.id}`)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="page landing">
      <Header />
      <main>
        <section className="hero">
          <h1>Презентация по докладу или по теме — за пару минут</h1>
          <p className="lead">Слайды собираются на официальном шаблоне министерства. Дальше их можно поправить в редакторе или попросить ассистента в чате и скачать PPTX.</p>
          <Composer value={value} onChange={setValue} onSubmit={submit} busy={busy} error={error} />
          <div className="examples" aria-label="Примеры тем">
            <span>Попробуйте:</span>
            {EXAMPLES.map((e) => (
              <button key={e} type="button" className="chip" onClick={() => setValue({ ...value, prompt: e })} disabled={busy}>
                {e}
              </button>
            ))}
          </div>
        </section>

        <section className="features">
          <div>
            <h2>Цифры только из доклада</h2>
            <p>Если вы прикрепили доклад, каждое число на слайде взято из него. Нажмите на цифру в редакторе — покажем абзац, откуда она.</p>
          </div>
          <div>
            <h2>Фирменный стиль министерства</h2>
            <p>Шрифт Geologica, цвета и логотип из брендбука. PPTX открывается в PowerPoint, весь текст редактируется.</p>
          </div>
          <div>
            <h2>Без персональных данных</h2>
            <p>ФИО, телефоны и email заменяются метками до отправки в нейросеть и возвращаются только в готовые слайды.</p>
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
              <b>Скачайте PPTX</b>
              <span>Готово к выступлению</span>
            </li>
          </ol>
        </section>
      </main>
      <footer className="foot">Министерство образования Свердловской области · Генератор презентаций</footer>
    </div>
  )
}

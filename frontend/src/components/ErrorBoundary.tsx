// Copyright (c) 2026 SLOPUS Team
import { Component, type ReactNode } from 'react'

interface State {
  failed: boolean
}

// Сбой отрисовки не должен оставлять пустой белый экран: показываем понятный текст и кнопку.
// Правки к этому моменту уже ушли на сервер или остались в очереди редактора.
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  private readonly reload = () => {
    globalThis.location.reload()
  }

  override render() {
    if (!this.state.failed) {
      return this.props.children
    }
    return (
      <main className="wrap narrow center-box">
        <h1>Что-то пошло не так</h1>
        <p className="lead">Страница перестала отвечать. Обновите её — сохранённые правки никуда не денутся.</p>
        <button type="button" className="btn primary" onClick={this.reload}>
          Обновить страницу
        </button>
      </main>
    )
  }
}

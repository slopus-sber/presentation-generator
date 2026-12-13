// Copyright (c) 2026 SLOPUS Team
import { useCallback, type FocusEvent, type KeyboardEvent } from 'react'
import type { Deck, Op, Project } from '../api/types'
import { MAX_TITLE, plain } from '../lib/ops'
import type { EditorState } from './editorState'

// Enter сохраняет название, Esc возвращает прежнее; оба выходят из поля.
const blurOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
  if (event.key === 'Escape') {
    event.currentTarget.value = event.currentTarget.defaultValue
  }
  if (event.key === 'Enter' || event.key === 'Escape') {
    event.currentTarget.blur()
  }
}

// Название презентации. Титульный слайд с тем же названием переименовываем вместе с ней.
function TitleField({ deck, commit }: Readonly<{ deck: Deck; commit: (ops: Op[], label: string) => void }>) {
  const blur = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      const title = event.target.value.trim()
      if (title === '' || title === deck.title) {
        return
      }
      const ops: Op[] = [{ type: 'set_title', title }]
      const cover = deck.slides.find(x => x.kind === 'title' && plain(x.title).trim() === deck.title.trim())
      if (cover) {
        ops.push({ type: 'update_slide', slide: { ...cover, title: [{ text: title }] } })
      }
      commit(ops, 'переименование')
    },
    [deck, commit],
  )
  return <input key={deck.title} className="title-input" defaultValue={deck.title} maxLength={MAX_TITLE} aria-label="Название презентации" title="Нажмите, чтобы переименовать" onBlur={blur} onKeyDown={blurOnEnter} />
}

function saveState(state: EditorState, readOnly: boolean) {
  if (readOnly) {
    return { text: 'Только просмотр', cls: 'ro' }
  }
  if (state.socket === 'closed') {
    return { text: 'Нет связи — правки сохранятся при подключении', cls: 'bad' }
  }
  if (state.pending.length > 0) {
    return { text: 'Сохраняем…', cls: '' }
  }
  return { text: 'Сохранено', cls: 'ok' }
}

// Название презентации и состояние сохранения.
export function DocumentTitle({ state, project, readOnly, commit }: Readonly<{ state: EditorState; project: Project | null; readOnly: boolean; commit: (ops: Op[], label: string) => void }>) {
  const { deck } = state
  const save = saveState(state, readOnly)
  return (
    <div className="doc-title">
      {deck && !readOnly && <TitleField deck={deck} commit={commit} />}
      {(!deck || readOnly) && <span className="title-input static">{deck?.title ?? project?.title ?? 'Загружаем…'}</span>}
      {deck && <span className={`save ${save.cls}`}>{save.text}</span>}
    </div>
  )
}

// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { Slide } from '../api/types'
import { canAddAfter, KIND_ITEMS } from '../lib/ops'
import type { Actions } from './slideParts'

// Кнопки пункта при правке слайда: «+» на стыке с соседним пунктом добавляет новый сразу после этого,
// «×» в углу удаляет пункт. Появляются при наведении на пункт и когда курсор в нём; лишних нет:
// у полного слайда нет «+», у слайда с минимумом пунктов — «×».

interface Properties {
  slide: Slide
  i: number
  actions: Actions
  // Номер пункта для подсказок, если он не i + 1 (у таблицы шапка не считается строкой).
  position?: number
}

export function ItemTools({ slide, i, actions, position = i + 1 }: Readonly<Properties>) {
  const { insertAfter, removeItem } = actions
  const insert = useCallback(() => {
    insertAfter(i)
  }, [insertAfter, i])
  const remove = useCallback(() => {
    removeItem(i)
  }, [removeItem, i])
  const spec = KIND_ITEMS[slide.kind]
  if (!spec) {
    return null
  }
  const n = slide.items.length
  const add = spec.add
  const removeLabel = add.replace('Добавить', 'Удалить')
  return (
    <span className="item-tools">
      {canAddAfter(slide, i) && (
        <button type="button" className="item-add" title={add} aria-label={`${add} после номера ${String(position)}`} onClick={insert}>
          <span aria-hidden="true">+</span>
        </button>
      )}
      {n > spec.min && (
        <button type="button" className="item-del" title={removeLabel} aria-label={`${removeLabel} ${String(position)}`} onClick={remove}>
          <span aria-hidden="true">×</span>
        </button>
      )}
    </span>
  )
}

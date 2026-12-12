// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { Slide } from '../api/types'
import { KIND_ITEMS } from '../lib/ops'
import type { Actions } from './slideParts'

// Кнопки пункта при правке слайда: «+» на стыке с соседним пунктом добавляет новый сразу после этого,
// «×» в углу удаляет пункт. Появляются при наведении на пункт и когда курсор в нём; лишних нет:
// у полного слайда нет «+», у слайда с минимумом пунктов — «×».

// num — номер пункта для подсказок, если он не i + 1 (у таблицы шапка не считается строкой)
type Props = { slide: Slide; i: number; actions: Actions; num?: number }

export function ItemTools({ slide, i, actions, num = i + 1 }: Props) {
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
      {n < spec.max && (
        <button type="button" className="item-add" title={add} aria-label={`${add} после номера ${String(num)}`} onClick={insert}>
          <span aria-hidden="true">+</span>
        </button>
      )}
      {n > spec.min && (
        <button type="button" className="item-del" title={removeLabel} aria-label={`${removeLabel} ${String(num)}`} onClick={remove}>
          <span aria-hidden="true">×</span>
        </button>
      )}
    </span>
  )
}

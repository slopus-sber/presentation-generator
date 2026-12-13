// Copyright (c) 2026 SLOPUS Team
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { Op, Slide } from '../api/types'
import { item, slide } from '../test/factories'
import { useSlideActions } from './useSlideActions'

const SLIDES: Slide[] = [slide('a', 'title'), slide('b', 'bullets', [item('i1', '', 'пункт')]), slide('c', 'closing')]

function actions(index: number, open: Slide | null = SLIDES[index] ?? null) {
  const commit = vi.fn<(ops: Op[], label: string) => void>()
  const setCurrent = vi.fn<(index: number) => void>()
  const { result } = renderHook(() => useSlideActions({ slide: open, slides: SLIDES, index, commit, setCurrent }))
  return { act: result.current, commit, setCurrent }
}

describe('useSlideActions', () => {
  it('перестановка кнопками не выходит за края списка', () => {
    const { act, commit, setCurrent } = actions(1)
    act.onMove(1)
    expect(commit).toHaveBeenCalledWith([{ type: 'move_slide', id: 'b', index: 2 }], 'перестановка слайда')
    expect(setCurrent).toHaveBeenCalledWith(2)
    const edge = actions(2)
    edge.act.onMove(1)
    expect(edge.commit).not.toHaveBeenCalled()
    actions(0, null).act.onMove(1)
  })

  it('перетаскивание: открытый слайд остаётся открытым', () => {
    const own = actions(1)
    own.act.onThumbMove('b', 0)
    expect(own.setCurrent).toHaveBeenCalledWith(0)
    // Перенесли другой слайд перед открытым — открытый сдвигается вместе со списком.
    const other = actions(1)
    other.act.onThumbMove('c', 0)
    expect(other.commit).toHaveBeenCalledWith([{ type: 'move_slide', id: 'c', index: 0 }], 'перестановка слайда')
    expect(other.setCurrent).toHaveBeenCalledWith(2)
    const none = actions(0, null)
    none.act.onThumbMove('c', 0)
    expect(none.setCurrent).not.toHaveBeenCalled()
  })

  it('новый слайд и копия встают после открытого, у копии новые id', () => {
    const { act, commit, setCurrent } = actions(1)
    act.onAdd('bullets')
    act.onDuplicate()
    const calls: [Op[], string][] = commit.mock.calls
    expect(calls[0]?.[0][0]).toMatchObject({ type: 'insert_slide', index: 2 })
    const copy = calls[1]?.[0][0]
    expect(copy?.type).toBe('insert_slide')
    if (copy?.type === 'insert_slide') {
      expect(copy.slide.id).not.toBe('b')
      expect(copy.slide.items[0]?.id).not.toBe('i1')
      expect(copy.slide.items[0]?.text).toEqual(SLIDES[1]?.items[0]?.text)
    }
    expect(setCurrent).toHaveBeenCalledWith(2)
  })

})

describe('useSlideActions: удаление и правки', () => {
  it('удаление открывает предыдущий слайд; правки меняют открытый', () => {
    const { act, commit, setCurrent } = actions(1)
    act.onDelete()
    expect(commit).toHaveBeenCalledWith([{ type: 'delete_slide', id: 'b' }], 'удаление слайда')
    expect(setCurrent).toHaveBeenCalledWith(0)
    act.onTransition('fade')
    act.onNotes('Скажу про школы')
    act.edit.onChange(slide('b', 'bullets'))
    const labels = commit.mock.calls.map(([, label]) => label)
    expect(labels).toEqual(['удаление слайда', 'смена перехода', 'заметки', 'правка текста'])
  })

  it('без открытого слайда действия над ним ничего не делают', () => {
    const { act, commit } = actions(0, null)
    act.onDuplicate()
    act.onDelete()
    act.onNotes('x')
    expect(commit).not.toHaveBeenCalled()
  })
})

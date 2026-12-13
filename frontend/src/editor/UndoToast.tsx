// Copyright (c) 2026 SLOPUS Team
// Подсказка после удаления слайда; логика — useDeleteUndo в pageHooks.
export function UndoToast({ n, onRestore, onClose }: Readonly<{ n: number; onRestore: () => void; onClose: () => void }>) {
  return (
    <output className="undo-toast">
      <span>Слайд {n} удалён</span>
      <button type="button" className="linkbtn" onClick={onRestore}>
        Вернуть
      </button>
      <button type="button" className="icon-btn" onClick={onClose} aria-label="Закрыть подсказку">
        <span className="ico close" aria-hidden="true" />
      </button>
    </output>
  )
}

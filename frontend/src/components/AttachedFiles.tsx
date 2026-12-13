// Copyright (c) 2026 SLOPUS Team
// Прикреплённые к запросу файлы: имя, размер и кнопка «убрать».
import { useCallback } from 'react'

const KB = 1024
const MB = 1_048_576

function sizeLabel(bytes: number): string {
  if (bytes > MB) {
    return `${(bytes / MB).toFixed(1)} МБ`
  }
  return `${String(Math.ceil(bytes / KB))} КБ`
}

function FileRow({ file, index, busy, onRemove }: Readonly<{ file: File; index: number; busy: boolean; onRemove: (index: number) => void }>) {
  const remove = useCallback(() => {
    onRemove(index)
  }, [onRemove, index])
  return (
    <li>
      <span className="ficon" aria-hidden="true" />
      <span className="fname">{file.name}</span>
      <span className="fsize">{sizeLabel(file.size)}</span>
      <button type="button" className="x" aria-label={`Убрать файл ${file.name}`} onClick={remove} disabled={busy}>
        ×
      </button>
    </li>
  )
}

export function AttachedFiles({ files, busy, onRemove }: Readonly<{ files: File[]; busy: boolean; onRemove: (index: number) => void }>) {
  if (files.length === 0) {
    return false
  }
  return (
    <ul className="files">
      {files.map((file, index) => (
        <FileRow key={`${file.name}:${String(file.size)}`} file={file} index={index} busy={busy} onRemove={onRemove} />
      ))}
    </ul>
  )
}

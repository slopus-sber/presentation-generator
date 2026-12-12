# Экспорт презентации

Решение от 2026-12-12: экспорт в нескольких форматах строится от одного источника — PPTX, собранного `render_pptx.render` по шаблону министерства. Остальные форматы — конвертация этого файла, поэтому брендбук и факты в них те же, что в PPTX.

## Как устроено

- `POST /api/projects/{id}/exports` с телом `{"format": "pptx" | "pdf"}` (без тела — `pptx`). Если файл этого формата для текущей ревизии уже есть — `{"ready": true, "export_id"}`, иначе ставится `ExportJob(format=…)`, ответ `{"ready": false, "run_id"}`.
- Готовность приходит по WebSocket: `{"t": "export", "ok", "export_id", "format"}`. Скачивание — `GET /api/exports/{id}/file`, MIME и расширение берутся из `exports.format` (`pg_core.storage.EXPORT_MIME`).
- Таблица `exports` хранит `format` (миграция `0003_export_format`); кэш — по паре (ревизия, формат).
- generator: `pipeline.export` собирает PPTX, для PDF вызывает `pg_generator.convert.pptx_to_pdf` и кладёт файл в `projects/{id}/exports/{run}.{format}`.
- Язык текста — русский (решение 2026-12-12): `render_pptx._set_language` после сборки ставит `lang="ru-RU"` каждому фрагменту текста, концам абзацев и стилям по умолчанию в слайдах, заметках, диаграммах (`c:lang`), макетах и мастере. python-pptx пишет текст без языка, и PowerPoint проверял орфографию по языку системы — весь текст был подчёркнут красным; титульные макеты шаблона к тому же размечены `en-US`. Проверка — `tests/test_pptx_language.py`.

## PDF через LibreOffice

- `soffice --headless --convert-to pdf`, на каждый запуск — временный каталог и свой профиль (`-env:UserInstallation`), чтобы параллельные конвертации не блокировали друг друга. Таймаут — 180 с.
- Путь к `soffice`: `SOFFICE_PATH`, затем `PATH`, затем `/Applications/LibreOffice.app` (macOS). Нет LibreOffice — задание падает с понятной пользователю ошибкой, PPTX работает как прежде.
- В образе generator ставится `libreoffice-impress-nogui` и статические начертания Geologica из брендбука (`services/generator/fonts/`, лицензия OFL). Без них LibreOffice подставит DejaVu Sans.
- Тема шаблона ссылается на `Geologica Roman` и `Geologica Roman Medium`; статические файлы из брендбука fontconfig видит именно под этими семействами (`fc-match 'Geologica Roman Medium'` → `Geologica-Medium.ttf`), алиасы не нужны. Не переименовывай семейство в `Geologica` — получится DejaVu.
- Локально без Docker: `brew install --cask libreoffice` и установить шрифты из `services/generator/fonts/` в систему.

## Кандидаты в следующие форматы

Все строятся из того же PPTX или из документа `Deck`, без LLM:

- **PNG-картинки слайдов (ZIP)** — PDF → PNG (`pdftoppm` из poppler); для мессенджеров и вставки в документы.
- **DOCX «тезисы и заметки докладчика»** — текст слайдов и `notes` из `Deck` через python-docx; для подготовки к выступлению.
- **ODP** — `soffice --convert-to odp`, для ведомственных машин на отечественных ОС с LibreOffice/Р7-Офис.
- **Раздаточный PDF** (несколько слайдов на листе A4) — `pdf:impress_pdf_Export` с параметрами раздатки или пересборка через pypdf.
- **Google Slides** — загрузка PPTX по API; требует OAuth, обсуждать с заказчиком.

Яндекс Диск уже сделан — [yandex-disk.md](yandex-disk.md).

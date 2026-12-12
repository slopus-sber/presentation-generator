"""Конвертация собранного PPTX в другие форматы через LibreOffice.

Используется soffice --headless.

PDF получается из того же PPTX, что отдаётся на скачивание, поэтому совпадает с ним
по макетам, палитре и тексту. Шрифт Geologica должен быть установлен в системе
(в образе generator он ставится из брендбука, см. services/generator/fonts/).
"""

import asyncio
import logging
import os
import shutil
import tempfile
from pathlib import Path

# Сколько ждать одну конвертацию: soffice стартует за 2-5 с,
# крупная презентация — до минуты.
TIMEOUT_S = 180

log = logging.getLogger(__name__)

_MAC_SOFFICE = "/Applications/LibreOffice.app/Contents/MacOS/soffice"
# Язык документа для LibreOffice: от него зависит десятичный разделитель
# в подписях диаграмм. В английской локали (по умолчанию в контейнере)
# «71,4» из встроенной таблицы выходит в PDF как «71.4».
_LOCALE = {"LC_ALL": "ru_RU.UTF-8", "LANG": "ru_RU.UTF-8"}


class ConvertError(ValueError):
    """Конвертация не удалась; текст понятен пользователю."""


def find_soffice() -> str | None:
    """Путь к soffice.

    Порядок: переменная SOFFICE_PATH, затем PATH, затем установка на macOS.
    """
    explicit = os.environ.get("SOFFICE_PATH")
    if explicit:
        return explicit if Path(explicit).exists() else None
    for name in ("soffice", "libreoffice"):
        found = shutil.which(name)
        if found:
            return found
    return _MAC_SOFFICE if Path(_MAC_SOFFICE).exists() else None


async def pptx_to_pdf(data: bytes) -> bytes:
    """PDF из PPTX; без LibreOffice или при сбое — ConvertError для пользователя."""
    soffice = find_soffice()
    if soffice is None:
        msg = "Экспорт в PDF недоступен: на сервере не установлен LibreOffice."
        raise ConvertError(msg)
    with tempfile.TemporaryDirectory(prefix="pg-pdf-") as tmp:
        work = Path(tmp)
        src = work / "deck.pptx"
        src.write_bytes(data)
        # Свой профиль на каждый запуск: иначе параллельные soffice
        # блокируют друг друга.
        profile = (work / "profile").as_uri()
        proc = await asyncio.create_subprocess_exec(
            soffice,
            f"-env:UserInstallation={profile}",
            "--headless",
            "--norestore",
            "--nolockcheck",
            "--convert-to",
            "pdf:impress_pdf_Export",
            "--outdir",
            str(work),
            str(src),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env={**os.environ, "HOME": tmp, **_LOCALE},
        )
        try:
            async with asyncio.timeout(TIMEOUT_S):
                _, stderr = await proc.communicate()
        except TimeoutError:
            proc.kill()
            await proc.wait()
            msg = "Не получилось собрать PDF: конвертация заняла слишком много времени."
            raise ConvertError(msg) from None
        out = work / "deck.pdf"
        if proc.returncode != 0 or not out.exists():
            log.error(
                "soffice завершился с кодом %s: %s",
                proc.returncode,
                stderr.decode(errors="replace").strip()[-2000:],
            )
            msg = "Не получилось собрать PDF. Попробуйте ещё раз."
            raise ConvertError(msg)
        return out.read_bytes()

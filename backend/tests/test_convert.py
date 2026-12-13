"""Конвертация в PDF: где искать LibreOffice и что видит пользователь при сбое."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from pg_generator import convert


def test_find_soffice_order(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("SOFFICE_PATH", raising=False)
    monkeypatch.setattr(convert, "_MAC_SOFFICE", str(tmp_path / "нет"))
    monkeypatch.setattr("pg_generator.convert.shutil.which", lambda _name: None)
    assert convert.find_soffice() is None
    monkeypatch.setattr(
        "pg_generator.convert.shutil.which", lambda name: f"/usr/bin/{name}"
    )
    assert convert.find_soffice() == "/usr/bin/soffice"
    # Явный путь важнее всего; несуществующий — LibreOffice нет.
    exe = tmp_path / "soffice"
    exe.write_bytes(b"")
    monkeypatch.setenv("SOFFICE_PATH", str(exe))
    assert convert.find_soffice() == str(exe)
    monkeypatch.setenv("SOFFICE_PATH", str(tmp_path / "нет.exe"))
    assert convert.find_soffice() is None


class FakeProcess:
    """soffice: пишет PDF рядом с исходником, падает или зависает."""

    def __init__(self, args: tuple[str, ...], mode: str) -> None:
        self.args = args
        self.mode = mode
        self.returncode: int | None = None
        self.killed = False

    async def communicate(self) -> tuple[bytes, bytes]:
        if self.mode == "hang":
            await asyncio.Event().wait()
        if self.mode == "fail":
            self.returncode = 1
            return b"", "ошибка конвертации".encode()
        outdir = Path(self.args[self.args.index("--outdir") + 1])
        (outdir / "deck.pdf").write_bytes(b"%PDF-1.7")
        self.returncode = 0
        return b"", b""

    def kill(self) -> None:
        self.killed = True

    async def wait(self) -> int:
        return -9


def _fake(monkeypatch: pytest.MonkeyPatch, mode: str) -> list[FakeProcess]:
    started: list[FakeProcess] = []

    async def exec_(*args: str, **_options: Any) -> FakeProcess:
        proc = FakeProcess(args, mode)
        started.append(proc)
        return proc

    monkeypatch.setattr(convert, "find_soffice", lambda: "soffice")
    monkeypatch.setattr("pg_generator.convert.asyncio.create_subprocess_exec", exec_)
    return started


@pytest.mark.asyncio
async def test_pdf_ok(monkeypatch: pytest.MonkeyPatch) -> None:
    started = _fake(monkeypatch, "ok")
    assert await convert.pptx_to_pdf(b"PK") == b"%PDF-1.7"
    args = started[0].args
    assert args[0] == "soffice"
    assert "--headless" in args
    assert args[1].startswith("-env:UserInstallation=file:")


@pytest.mark.asyncio
async def test_pdf_failures(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake(monkeypatch, "fail")
    with pytest.raises(convert.ConvertError, match="Не получилось подготовить PDF"):
        await convert.pptx_to_pdf(b"PK")

    started = _fake(monkeypatch, "hang")
    monkeypatch.setattr(convert, "TIMEOUT_S", 0.05)
    with pytest.raises(convert.ConvertError, match="слишком долго"):
        await convert.pptx_to_pdf(b"PK")
    assert started[0].killed

    monkeypatch.setattr(convert, "find_soffice", lambda: None)
    with pytest.raises(convert.ConvertError, match="PDF сейчас недоступен"):
        await convert.pptx_to_pdf(b"PK")

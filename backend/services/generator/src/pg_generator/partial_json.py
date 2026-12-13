"""Разбор недописанного JSON: модель ещё пишет ответ, а черновик нужен уже сейчас.

Строка, оборванная на середине, возвращается как есть; ключ без значения,
незаконченное число или литерал отбрасываются; незакрытые объекты и массивы
считаются закрытыми. Для итогового ответа используется обычный json.loads.
"""

import contextlib
from typing import Any

_WS = " \t\r\n"
_ESCAPES = {
    '"': '"',
    "\\": "\\",
    "/": "/",
    "b": "\b",
    "f": "\f",
    "n": "\n",
    "r": "\r",
    "t": "\t",
}
_LITERALS = {"true": True, "false": False, "null": None}
_HEX_DIGITS = 4


class _TruncatedError(Exception):
    """Текст кончился раньше значения: его нельзя показать."""


class _Parser:
    """Разбор JSON, который ещё дописывается: обрывает значения на конце текста."""

    def __init__(self, text: str) -> None:
        """Начинает разбор текста с начала."""
        self.s = text
        self.i = 0

    def ws(self) -> None:
        """Пропускает пробелы."""
        while self.i < len(self.s) and self.s[self.i] in _WS:
            self.i += 1

    def peek(self) -> str:
        """Следующий значимый символ; текст кончился — _TruncatedError."""
        self.ws()
        if self.i >= len(self.s):
            raise _TruncatedError
        return self.s[self.i]

    def value(self) -> object:
        """Любое значение JSON с текущего места."""
        match self.peek():
            case "{":
                result: object = self.obj()
            case "[":
                result = self.arr()
            case '"':
                result = self.string()[0]
            case _:
                result = self.scalar()
        return result

    def obj(self) -> dict[str, Any]:
        """Объект JSON; недописанный — те поля, что успели прийти."""
        self.i += 1
        out: dict[str, Any] = {}
        more = True
        with contextlib.suppress(_TruncatedError):
            while more:
                more = self._field(out)
        return out

    def _field(self, out: dict[str, Any]) -> bool:
        """Читает в out очередное поле объекта; False — объект кончился."""
        c = self.peek()
        if c in "},":
            self.i += 1
            return c == ","
        if c != '"':
            msg = f"ожидался ключ в позиции {self.i}"
            raise ValueError(msg)
        key, closed = self.string()
        # Ключ без двоеточия — поле ещё не дописано.
        complete = closed and self.peek() == ":"
        if complete:
            self.i += 1
            out[key] = self.value()
        return complete

    def arr(self) -> list[Any]:
        """Массив JSON; недописанный — те элементы, что успели прийти."""
        self.i += 1
        out: list[Any] = []
        while True:
            try:
                c = self.peek()
            except _TruncatedError:
                return out
            if c == "]":
                self.i += 1
                return out
            if c == ",":
                self.i += 1
                continue
            try:
                out.append(self.value())
            except _TruncatedError:
                return out

    def string(self) -> tuple[str, bool]:
        """Строка и признак, что закрывающая кавычка уже написана."""
        self.i += 1
        buf: list[str] = []
        s = self.s
        while self.i < len(s):
            c = s[self.i]
            if c == '"':
                self.i += 1
                return "".join(buf), True
            if c != "\\":
                buf.append(c)
                self.i += 1
                continue
            if self.i + 1 >= len(s):
                break
            e = s[self.i + 1]
            if e == "u":
                code = s[self.i + 2 : self.i + 2 + _HEX_DIGITS]
                if len(code) < _HEX_DIGITS:
                    break
                buf.append(chr(int(code, 16)))
                self.i += 2 + _HEX_DIGITS
            else:
                buf.append(_ESCAPES.get(e, e))
                self.i += 2
        self.i = len(s)
        return "".join(buf), False

    def scalar(self) -> object:
        """Число, true, false или null."""
        start = self.i
        while self.i < len(self.s) and self.s[self.i] not in ",]} \t\r\n":
            self.i += 1
        if self.i >= len(self.s):
            # Число или литерал мог быть дописан не до конца.
            raise _TruncatedError
        token = self.s[start : self.i]
        if token in _LITERALS:
            return _LITERALS[token]
        try:
            return float(token) if any(ch in token for ch in ".eE") else int(token)
        except ValueError as e:
            msg = f"неверное значение {token!r}"
            raise ValueError(msg) from e


def parse(text: str) -> object:
    """Значение из начала JSON-текста; None — значения ещё нет или текст не JSON."""
    start = text.find("{")
    if start == -1:
        return None
    try:
        return _Parser(text[start:]).value()
    except (_TruncatedError, ValueError, RecursionError):
        return None

# LLM: провайдеры и глубина рассуждения

Решение 2026-12-12: GigaChat-4 (Cloud.ru) заменён на **DeepSeek V4.1 Flash**.

| Роль | Провайдер | `LLM_*_MODEL` | Особенности |
|---|---|---|---|
| основной | OpenRouter, `https://openrouter.ai/api/v1` | `deepseek/deepseek-v4.1-flash-1017` | платный; принимает `max_completion_tokens`, `response_format` json_schema, поток |
| запасной | opencode-go, `https://opencode.ai/inference/go/openai/v1` | `deepseek-v4.1-flash` (в `/models` это версия 1017; id с `-1017` он не принимает) | подписка; без заголовка `x-opencode-session` отвечает 400 `MissingSessionID`; `User-Agent` — свой (`omp/19.4.9`) |

- Оба — `openai_compat` (`pg_generator/llm.py`). Запасной включается, если задан `LLM_FALLBACK_BASE_URL`: `FallbackProvider` отправляет ему тот же запрос при любой `LLMError` основного, кроме `ContentFilterError` и `OutputLimitError` — они от провайдера не зависят, их обрабатывает `composer`.
- Проверки текста фильтром тем перед генерацией нет (убрана 2026-12-12 вместе с `screen.drop_blocked`): материалы уходят в модель целиком, без выброшенных абзацев.
- `x-opencode-session` — новый UUID на каждый вызов `complete_json` (общий для его повторов), а не на проект: opencode просит стабильный ID «на разговор». Если начнёт резать — передавать ID проекта.
- Ключи — только в `.env` (`LLM_API_KEY`, `LLM_FALLBACK_API_KEY`).
- SOCKS-прокси (2026-12-13): `OPENROUTER_PROXY_HOST` и `OPENROUTER_PROXY_PORT`. Если заданы оба, запросы провайдера, у которого `LLM_*_BASE_URL` ведёт на хост `openrouter.ai`, идут через `socks5h://host:port` (`llm.socks_proxy`, `httpx[socks]`); имя `openrouter.ai` разрешает прокси. Хотя бы одно пустое — напрямую. Запасной opencode-go всегда ходит напрямую. Порт не число 1–65535 — generator не стартует. Логина и пароля у прокси нет; понадобятся — добавить переменные и вставить их в адрес.

## reasoning_effort

`LLM_REASONING_EFFORT` и `LLM_FALLBACK_REASONING_EFFORT` (пусто — по умолчанию у провайдера) уходят в тело запроса основному и запасному провайдеру. Замер 2026-12-12 на `samples/doklad-itogi-ege-2025.txt` (3,8 тыс. знаков), без потока; токены — ответ вместе с рассуждением:

| Провайдер | effort | 8 слайдов | 12 слайдов |
|---|---|---|---|
| opencode-go | low | 81 с, 8,2 тыс. | 123 с, 11,9 тыс. |
| opencode-go | по умолчанию | 101 с, 10,1 тыс. | 173 с, 17,6 тыс. |
| opencode-go | high | 150 с, 15,5 тыс. | 288 с, 29,1 тыс. |
| opencode-go | max | 514 с: упёрся в лимит (26 тыс., `length`), прошёл со второго раза | 282 с, 29,5 тыс. |
| OpenRouter | по умолчанию | 22 с, 7,1 тыс. | — |
| OpenRouter | low | 21 с, 4,8 тыс. + запрос-исправление 1,8 тыс. | — |
| OpenRouter | high | 29 с, 9,8 тыс. | — |

Во всех прогонах проверка фактов прошла без предупреждений. Значение по умолчанию у OpenRouter — между low и high (вероятно, medium).

Выбрано (2026-12-12): **`high` у обоих провайдеров**. На OpenRouter это 29 с на 8 слайдов; на opencode-go — 150 с на 8 и 288 с на 12, то есть даже после сбоя основного генерация укладывается в 25 минут. `low` на OpenRouter уже потребовал запроса-исправления; `max` упирается в лимит ответа. На длинных докладах opencode-go с `high` может подойти к лимиту времени — тогда понизить `LLM_FALLBACK_REASONING_EFFORT`.

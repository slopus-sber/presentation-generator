СТЕНД -https://generator.yakovlev05.ru/

# presentation-generator

ИИ-ассистент Министерства образования Свердловской области: текст доклада или файлы → редактируемая презентация PPTX по фирменному шаблону. Каждая цифра на слайде берётся из доклада и показывает свой источник, персональные данные скрываются до отправки в нейросеть.

```bash
cp .env.example .env   # заполнить LLM_API_KEY
docker compose up --build
# http://localhost:8080
```

Устройство и локальная разработка — в [CLAUDE.md](CLAUDE.md) и [.claude/docs/](.claude/docs/README.md).

## Возможности

**Создание**
- 📝 Генерация из темы одной фразой, текста доклада или файлов (DOCX, PDF, PPTX, TXT, MD, CSV); два режима — «по документу» и «по теме».
- 🎙️ Голосовой ввод запроса (Whisper).
- 🔢 Число слайдов — автоматически по объёму материала или вручную (5–20), докладчик — из формы или из текста.
- ⚡ Живая генерация: слайды появляются и «печатаются» на экране по мере ответа модели.

**Бренд и качество**
- 🎨 Оформление только из шаблона министерства: его макеты, шрифт Geologica, палитра, логотип.
- 📊 Визуальные слайды: диаграммы, схемы, шкалы — нативные объекты PPTX, которые можно править.
- ♿ Доступность: контраст WCAG AA, кегль от 18 pt, управление с клавиатуры.

**Достоверность и приватность**
- 🔗 Каждая цифра — ссылка на факт из доклада; модель не может выдумать или изменить число.
- ✅ Проверка по докладу после любой правки: цифры, даты и фамилии сверяются с текстом, расхождения помечены «не подтверждено», есть отчёт с цитатами.
- 🛡️ Обезличивание до LLM: ФИО, телефоны, email, СНИЛС, паспорт, ИНН, даты рождения, названия школ заменяются метками и возвращаются на слайд только после ответа модели; карта меток хранится зашифрованной.

**Редактирование и совместная работа**
- ✏️ Редактор: правка текста прямо на слайде, перетаскивание слайдов, заметки докладчика, отмена.
- 💬 Правка словами в чате; можно выделить элементы слайда мышью и попросить ассистента изменить именно их.
- ⏱️ Хронометраж выступления по заметкам докладчика — для каждого слайда и всего доклада.
- 👥 Совместный доступ по ссылке: роли, присутствие, правки всех участников в реальном времени.
- ▶️ Показ слайдов в браузере с переходами (fade, cover, wipe), которые переносятся в PPTX.

**Выгрузка и аккаунты**
- 📦 Экспорт в PPTX и PDF, речь докладчика — в DOCX; сохранение на Яндекс Диск.
- 🔐 Вход по паролю, через VK ID и Яндекс ID; гостевые проекты переходят в аккаунт.
- 🛠️ Админка: пользователи и их блокировка.

## Архитектура

### Компоненты и взаимодействие сервисов

```mermaid
flowchart LR
    user(["👤 Сотрудник<br/>министерства"])

    subgraph client["Браузер"]
        spa["<b>frontend</b><br/>React 19 + TypeScript<br/>редактор, чат, показ"]
    end

    subgraph edge["nginx :8080"]
        nginx["статика dist/<br/>прокси /api/ и /api/ws/"]
    end

    subgraph backend["Backend (uv workspace)"]
        api["<b>api</b><br/>FastAPI<br/>REST · WebSocket<br/>аккаунты, проекты, чат,<br/>проверка по докладу"]
        gen["<b>generator</b><br/>разбор файлов · обезличивание ·<br/>факты · LLM · сборка PPTX/PDF/DOCX"]
        core[["<b>pg_core</b><br/>модель документа, операции,<br/>контракты очереди, клиент S3"]]
    end

    subgraph infra["Инфраструктура"]
        pg[("PostgreSQL<br/>пользователи, проекты,<br/>документы, журнал правок")]
        redis[("Redis<br/>очереди + pub/sub")]
        s3[("RustFS · S3<br/>исходники, контекст,<br/>готовые файлы")]
    end

    subgraph ext["Внешние сервисы"]
        llm["LLM<br/>DeepSeek · OpenRouter<br/>+ запасной провайдер"]
        stt["Whisper<br/>распознавание речи"]
        oauth["VK ID · Яндекс ID"]
        disk["Яндекс Диск"]
    end

    user --> spa
    spa -- "HTTPS / WSS" --> nginx --> api
    api -- "SQL (единственный писатель)" --> pg
    api -- "RPUSH pg:jobs" --> redis
    redis -- "BLPOP pg:jobs" --> gen
    gen -- "PUBLISH pg:project:{id}<br/>прогресс + черновик" --> redis
    gen -- "RPUSH pg:results" --> redis
    redis -- "SUBSCRIBE · BLPOP pg:results" --> api
    api -- "загрузка исходников,<br/>ссылки на файлы" --> s3
    gen -- "контекст, экспорт" --> s3
    gen -- "только обезличенный текст" --> llm
    api --> stt
    api --> oauth
    api --> disk
    api -.-> core
    gen -.-> core

    classDef svc fill:#e8f0fe,stroke:#1a56db,color:#0b2a6b
    classDef store fill:#fef3c7,stroke:#b45309,color:#5c3a06
    classDef extn fill:#f3f4f6,stroke:#6b7280,color:#111827
    class spa,nginx,api,gen svc
    class pg,redis,s3 store
    class llm,stt,oauth,disk extn
```

`api` — владелец данных: только он пишет в PostgreSQL. `generator` в БД не ходит: берёт задания из Redis, публикует прогресс в канал проекта, итог кладёт в очередь результатов, файлы — в S3. Масштабируются оба сервиса независимо: события между экземплярами `api` идут через Redis pub/sub.

### Жизненный цикл запроса: от доклада до редактора

```mermaid
sequenceDiagram
    autonumber
    actor U as Сотрудник
    participant F as frontend
    participant A as api
    participant DB as PostgreSQL
    participant S3 as RustFS (S3)
    participant R as Redis
    participant G as generator
    participant L as LLM

    U->>F: Текст доклада, файлы, число слайдов
    F->>A: POST /api/projects (multipart)
    A->>S3: Исходные файлы → projects/{id}/sources/
    A->>DB: project, message, run (queued)
    A->>R: RPUSH pg:jobs ← GenerateJob
    A-->>F: {id}
    F->>A: WebSocket /api/ws/projects/{id}

    R->>G: BLPOP pg:jobs
    G->>S3: Читает исходники
    Note over G: Разбор файлов → обезличивание → реестр фактов {F-n}
    G->>L: Обезличенный текст + схема JSON (поток)
    loop Пока модель пишет
        L-->>G: Фрагмент JSON
        G->>R: PUBLISH pg:project:{id} ← RunEvent + черновик
        R-->>A: Событие канала
        A-->>F: {"t":"run"} — слайды печатаются на экране
    end
    Note over G: Проверка: каждая цифра — ссылка на факт,<br/>иначе повторный запрос к модели
    G->>S3: Контекст projects/{id}/context.json (ПДн зашифрованы)
    G->>R: RPUSH pg:results ← JobResult (Deck + индекс доклада)
    R->>A: BLPOP pg:results (results.consume)
    A->>DB: decks (документ, ревизия, check_index), run → done
    A->>A: Проверка по докладу → отчёт
    A-->>F: {"t":"deck"} + {"t":"check"}
    F-->>U: Открывается редактор
```

### Правки в реальном времени и через чат

```mermaid
sequenceDiagram
    autonumber
    actor U1 as Автор
    actor U2 as Участник по ссылке
    participant F as frontend
    participant A as api
    participant DB as PostgreSQL
    participant R as Redis
    participant G as generator

    rect rgb(232, 240, 254)
    Note over U1,DB: Ручная правка на слайде
    U1->>F: Меняет текст
    F->>A: {"t":"ops", cid, base, ops}
    A->>DB: apply_op под блокировкой строки decks, deck_ops
    A-->>F: ack (новая ревизия)
    A->>R: PUBLISH ops
    R-->>U2: ops — правка видна сразу
    A-->>F: {"t":"check"} — отчёт после правки
    end

    rect rgb(254, 243, 199)
    Note over U1,G: Просьба ассистенту в чате
    U1->>F: «Сделай из 3-го слайда диаграмму» + выделенные элементы
    F->>A: POST сообщение (targets)
    A->>R: RPUSH pg:jobs ← EditJob (снимок ревизии)
    R->>G: EditJob
    Note over G: Повторное обезличивание → LLM → проверка
    G->>R: RPUSH pg:results ← новые слайды
    R->>A: JobResult
    A->>DB: replace_slides от ассистента +<br/>ручные правки, сделанные за это время
    A-->>F: ops + message — «Отменить» откатывает правку ассистента
    end
```

### Конвейер генерации презентации

```mermaid
flowchart TD
    start(["GenerateJob из pg:jobs"]) --> read

    subgraph s1["1 · Читаем материалы"]
        read["Разбор файлов<br/>DOCX · PDF · PPTX · TXT/MD/CSV<br/>UTF-8 / Windows-1251"]
        read --> limit{"Текст длиннее<br/>80 000 знаков?"}
        limit -- да --> cut["Обрезаем,<br/>предупреждение"]
        limit -- нет --> speaker
        cut --> speaker["Докладчик из формы<br/>или «Докладчик: …»"]
    end

    subgraph s2["2 · Разбираем содержание"]
        pii["Обезличивание в два прохода<br/>ФИО, телефоны, СНИЛС, школы…<br/>→ метки [ФИО_1], [ШКОЛА_2]"]
    end

    subgraph s3["3 · Продумываем структуру"]
        mode{"Файлы, текст > 600 знаков<br/>или справка с цифрами?"}
        mode -- да --> grounded["Режим «по документу»<br/>числа → реестр фактов {F-n}"]
        mode -- нет --> topic["Режим «по теме»<br/>модель пишет содержание сама"]
    end

    subgraph s4["4 · Составляем слайды"]
        prompt["Промпт: правила бренда, виды слайдов,<br/>число слайдов, JSON-схема"]
        prompt --> stream["LLM — потоковый ответ<br/>(основной → запасной провайдер)"]
        stream --> draft["Черновик на экран<br/>по мере готовности"]
        stream --> check{"Checker: каждая цифра —<br/>ссылка на факт, лимиты вида слайда,<br/>нет повторов"}
        check -- "нарушения" --> retry["Повторный запрос<br/>с замечаниями"] --> stream
    end

    subgraph s5["5 · Проверяем слайды"]
        frame["Метки → настоящие ФИО и названия<br/>титульный и финальный слайды,<br/>докладчик, заметки"]
        frame --> deck["Deck: только использованные факты"]
        deck --> ctx["Контекст в S3<br/>карта ПДн зашифрована Fernet"]
        deck --> index["Индекс доклада<br/>для проверки по докладу"]
    end

    speaker --> pii --> mode
    grounded --> prompt
    topic --> prompt
    check -- ок --> frame
    ctx --> result
    index --> result(["JobResult → pg:results<br/>6 · Открываем редактор"])

    classDef llmNode fill:#ede9fe,stroke:#6d28d9,color:#2e1065
    classDef safe fill:#dcfce7,stroke:#15803d,color:#052e16
    class stream,prompt llmNode
    class pii,check,index safe
```

Зелёным отмечены шаги, которые держат ограничения кейса: в LLM уходит только обезличенный текст, а цифры на слайде прослеживаются до доклада. Задание ограничено 20 минутами — в пределах 25 минут по кейсу.

### Экспорт: от документа к файлу

```mermaid
flowchart LR
    deck[("Deck<br/>ревизия N")] --> job["ExportJob<br/>format"]
    job --> cache{"Файл этого формата<br/>для ревизии N уже есть?"}
    cache -- да --> link
    cache -- нет --> fmt{"Формат"}
    fmt -- "PPTX / PDF" --> render["render_pptx<br/>макеты шаблона министерства,<br/>Geologica, нативные диаграммы,<br/>переходы, заметки"]
    render -- PPTX --> s3
    render -- PDF --> lo["LibreOffice<br/>pptx → pdf"] --> s3
    fmt -- DOCX --> docx["render_docx<br/>речь докладчика по слайдам"] --> s3
    s3[("RustFS<br/>exports/{run}.*")] --> link["{&quot;t&quot;:&quot;export&quot;} → ссылка<br/>или Яндекс Диск"]
```

### Состояния запуска

```mermaid
stateDiagram-v2
    [*] --> queued: POST проект / сообщение в чат
    queued --> running: generator взял задание
    running --> running: RunEvent — этап и черновик
    running --> done: JobResult сохранён
    running --> error: ошибка LLM, проверка не пройдена,<br/>таймаут 20 мин
    queued --> error: потерян > 30 мин (results.reap)
    running --> error: потерян > 30 мин (results.reap)
    done --> [*]
    error --> [*]: понятное сообщение в чате,<br/>можно повторить
```

## Качество кода

![SonarQube: порог качества пройден](docs/SonarQube.png)

Код проверяет SonarQube в самом строгом режиме: включены все правила для Python и TypeScript, порог качества строгий. Порог пройден: замечаний по безопасности, надёжности и сопровождаемости нет, уязвимых зависимостей нет, тесты покрывают 90% кода, повторов нет. Значит, качество проверяет не человек на глаз, а автоматика, и каждое изменение проходит тот же порог.

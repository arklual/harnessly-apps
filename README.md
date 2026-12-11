# harnessly-apps

Приложения для [harnessly](https://github.com/ly-solutions/harnessly).

| Папка | Приложение | Что делает |
| --- | --- | --- |
| [`klodik.coworking/`](klodik.coworking) | «Коворкинг», `klodik.coworking` | Все агенты машины за своими столами: кто работает, кто ждёт человека, кто свободен. Табло с краткими сводками чатов, радио и Яндекс Музыка в комнате. |
| [`workflows/`](workflows) | «Воркфлоу», `klodik.workflows` | Визуальные воркфлоу агентов: схема из шагов, у каждого шага своя роль, каждый шаг — отдельный чат, независимые ветки идут параллельно. Порт [Visual Workflows](https://getbb.app/marketplace/visual-workflows) для BB. |

## Установка

```sh
git clone https://github.com/arklual/harnessly-apps
harnessly app install ./harnessly-apps/workflows   # копия папки
harnessly app dev ./harnessly-apps/workflows       # сама папка: правки доходят сразу, для разработки
```

Права приложения подтверждает человек в harnessly. Включается приложение в чате: «+» в поле чата → «Приложение».

Коворкингу нужен фидер на машине, см. [`klodik.coworking/README.md`](klodik.coworking/README.md).

В «Воркфлоу» у каждого шага может быть своя модель (Claude Code, Codex, Antigravity). Для этого нужен harnessly с
`hl.agents.models`. На хосте без него выбор модели выключен, и все шаги идут на агенте чата.

## Проверки

```sh
harnessly app validate ./workflows --strict
node --test workflows/tests/*.test.js
(cd klodik.coworking && python3 -m unittest discover -s tests)
```

«Воркфлоу» — под MIT, как оригинал ([`workflows/LICENSE`](workflows/LICENSE)).

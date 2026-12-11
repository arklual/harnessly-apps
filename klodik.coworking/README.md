# Коворкинг

Приложение harnessly `klodik.coworking`: все агенты машины за своими столами. Видно, кто работает, кто ждёт человека
(вопрос или разрешение), кто свободен и чей ответ ещё не прочитан. Столы стоят по проектам, рядом табло со сводками
чатов; клик по агенту открывает его чат. В комнате играет радио или Яндекс Музыка человека.

## Фидер

Вид работает в песочнице и не видит рантайм, поэтому данные ему пишет `feeder.py` на машине. Раз в пару секунд он
берёт у рантайма живые чаты (`/api/cli/peers`, токен CLI из `~/.harnessly`) и их записи и кладёт снимок в хранилище
приложения, а для каждой `--dir` ещё и в `<папка>/.coworking/agents.json`.

```sh
python3 feeder.py --dir ~/work           # постоянно
python3 feeder.py --dir ~/work --once    # один снимок, для проверки
```

Как пользовательская служба systemd, `~/.config/systemd/user/klodik-coworking.service`:

```ini
[Unit]
Description=Coworking feeder: agents and Yandex Music for klodik.coworking
After=harnessly-runtime.service
Wants=harnessly-runtime.service
StartLimitIntervalSec=0

[Service]
Type=simple
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
WorkingDirectory=%h/apps/klodik.coworking
ExecStart=%h/apps/klodik.coworking/start.sh
Restart=always
RestartSec=30

[Install]
WantedBy=default.target
```

```sh
systemctl --user enable --now klodik-coworking
```

`start.sh` запускает фидер с папкой `~/work` и с секретами из сейфа harnessly (`harnessly secret run`), если они там
есть: `yandex-music-token` — OAuth-токен Яндекс Музыки, `coworking-ym-pin` — PIN, без которого музыка в виде не
откроется. Без токена коворкинг показывает агентов и радио.

## Сводки чатов

`summary.py` работает внутри фидера и пишет у каждого чата 2–3 предложения: зачем он, что сделано, на чём остановились.
Их делает Haiku через `claude` этой машины, без инструментов и без сохранения сессии, по выдержке из переписки — заново
после каждого законченного хода. Кэш лежит в `~/.cache/coworking-sum`. `COWORKING_SUMMARY=off` выключает сводки,
`COWORKING_SUMMARY_MODEL` выбирает другую модель.

## Тесты

```sh
python3 -m unittest discover -s tests
```

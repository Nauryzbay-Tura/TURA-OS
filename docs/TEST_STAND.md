# Тестовый стенд TURA OS (Windows / Docker)

Стенд — для демонстрации и проверки на **синтетических данных**. Не production: реальные пациенты запрещены до security & compliance review (`SECURITY.md`), production-хостинг — только у провайдера с ЦОД в РК (Закон № 94-V, ст. 12).

Стенд слушает только `127.0.0.1` — он недоступен из локальной сети и интернета. Порты наружу не открываются, платные сервисы не используются.

## Вариант A — Windows 10/11 + Docker Desktop (рекомендуется)
1. Установить Docker Desktop (WSL2 backend), перезагрузить ПК, запустить Docker Desktop.
2. Скачать репозиторий (`git clone https://github.com/Nauryzbay-Tura/TURA-OS` или ZIP) и открыть PowerShell в его папке.
3. Установка одной командой:
   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
   ```
   Скрипт создаёт `.env` со случайными ключами, собирает образ, поднимает приложение и PostgreSQL 16, применяет миграции и демо-организацию.
4. По желанию — расширенная демо-история (пациент, отчёты, финансы, партнёры, семья):
   `deploy\windows\demo.ps1`
5. Открыть http://127.0.0.1:8080 (пароль демо-учёток `tura-demo-2026`, список — `README.md`).

| Действие | Команда |
|---|---|
| Запуск | `deploy\windows\start.ps1` |
| Остановка (данные сохраняются) | `deploy\windows\stop.ps1` |
| Статус | `deploy\windows\status.ps1` |
| Резервная копия БД + файлов в `backups\` (с SHA-256) | `deploy\windows\backup.ps1` |
| Восстановление (сначала проверка суммы и страховочная копия; подтверждение словом «ВОССТАНОВИТЬ») | `deploy\windows\restore.ps1 -File backups\tura-….dump [-Files backups\tura-files-….tar]` |

**Ключи:** клинические тексты в базе зашифрованы ключом из `.env`. Храните копию `.env` отдельно от резервных копий базы (например, в менеджере паролей) — без ключа восстановленная база будет без этих текстов.

Восстановление идёт во временную базу и подменяет рабочую только после успешного `pg_restore` — при ошибке текущие данные не трогаются.

## Вариант B — Linux / macOS + Docker
```bash
printf 'TURA_SECRET_KEY=%s\nTURA_DB_PASSWORD=%s\n' $(openssl rand -hex 32) $(openssl rand -hex 16) > .env
docker compose up -d --build
docker compose cp scripts/demo-scenario.ts app:/tmp/demo.ts && docker compose exec -e BASE=http://127.0.0.1:8080 app node --experimental-strip-types /tmp/demo.ts
```
Резервные копии без Docker: `scripts/backup.sh`, `scripts/restore.sh`, проверка восстановления — `scripts/verify-restore.sh` (то же выполняется в CI).

## Вариант C — без Docker (разработка)
Node 22, pnpm 10, PostgreSQL 16 → см. `README.md` «Быстрый старт».

## Что проверено
- Production-сборка (`tsc` → `node dist/...`) в режиме `NODE_ENV=production`: миграции, идемпотентный сид (повторный запуск — «already seeded»), `/api/v1/health` = 0.2.0, раздача интерфейса, полный демо-сценарий через `node --experimental-strip-types` (как в `demo.ps1`). Это ровно то, что выполняет `deploy/entrypoint.sh` в контейнере.
- Сборка Docker-образа и запуск стенда (`docker compose up -d --build` → health → полный демо-сценарий) — **проходят в GitHub Actions** (job `docker`). В песочнице разработки Docker Hub закрыт, поэтому локально проверена та же последовательность без контейнера.
- Windows-скрипты (`*.ps1`) на реальной Windows не запускались — проверьте на неттопе; при ошибке пришлите вывод.

## Второй неттоп Ninkear
Удалённого доступа к устройству у Claude нет, поэтому конфигурация не проверена. Типичные мини-ПК Ninkear (Intel N100/N150, 12–16 ГБ ОЗУ, SSD, Windows 11) подходят для стенда при условиях:
1. В BIOS включена виртуализация (Intel VT-x) — нужна для WSL2/Docker Desktop. Проверка: Диспетчер задач → Производительность → ЦП → «Виртуализация: Включено».
2. Windows 11 Pro/Home 22H2+, ≥ 8 ГБ ОЗУ (стенд потребляет ~1–1,5 ГБ), ≥ 10 ГБ свободного диска.
3. Docker Desktop для личного/малого бизнеса может требовать платную подписку при > 250 сотрудниках или > $10 млн выручки — для TURA сейчас бесплатно, но проверить условия перед установкой.
4. Доступ с других устройств в офисной сети **не включён**. Если понадобится — отдельное решение владельца (изменить `127.0.0.1` в `docker-compose.yml`, включить HTTPS, брандмауэр).

Что прислать для проверки: модель, объём ОЗУ, версию Windows, скриншот «Виртуализация: Включено».

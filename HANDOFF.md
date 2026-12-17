# HANDOFF — как продолжить работу без повторного аудита

1. Прочитай `PROJECT_STATE.md` (что реально работает, блокеры) и `TASKS.md` (план v0.3.0). Аудит — `AUDIT_V0.1.0.md`; метрики — `docs/METRICS.md`; стенд — `docs/TEST_STAND.md`.
2. Окружение: PostgreSQL 16 → `pnpm install` → `pnpm --filter @tura/web build` → `pnpm db:seed` → `pnpm dev:api` → по желанию `npx tsx scripts/demo-scenario.ts`. Или Docker: `docker compose up -d --build`.
3. Перед изменением и после: `pnpm typecheck && pnpm test` (база `tura_test`) и `pnpm e2e` (браузерные тесты, база `tura_e2e_test`; локально без скачанного Chromium — `PW_CHROME=/путь/к/chrome`).
4. Схема БД — только новой миграцией `migrations/000N_*.sql` (сейчас 0007). Старые не редактировать.
5. Новый эндпоинт: zod → `auth(req)` → `requirePerm` → `assertPatientAccess`/`assertOrgUser` → `idempotent` для создающих операций → `audit(...)`.
6. Деньги — только тиыны (`core/money.ts`). Метрика — сначала определение в `docs/METRICS.md`, затем код и тест с ручным расчётом.
7. UI: компоненты `apps/web/src/ui/kit.tsx`, стили-токены `ui.css`, строки RU/KK — `i18n.ts`. Никаких `alert/prompt/confirm` — `useUi().ask/toast`. Медданные не в localStorage; на устройстве — только через `src/offline.ts` (шифрование, 24 ч, очистка при выходе), ADR-018.
8. Скриншоты: запустить сервер с демо-данными → `python3 scripts/screenshots.py http://127.0.0.1:8080 docs/screenshots` (проверяет ошибки JS/API и переполнение).
9. После работы: `PROJECT_STATE.md`, `TASKS.md`, `CHANGELOG.md`; архитектурные решения — ADR в `DECISIONS.md`.

Последняя сессия (2026-12-02, Claude): выпущен v0.2.0. Следующее незаблокированное: T-30 (CI), T-32 (офлайн Pro), T-37 (шифрование полей).

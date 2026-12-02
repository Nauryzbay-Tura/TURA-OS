# TURA OS — Rehabilitation Operating System

**TURA Rehabilitation · «Встань. Иди. Живи.»** — единая платформа выездной нейрореабилитации: CRM, клиника, закрытый маркетплейс специалистов, финансы, кабинеты специалиста, семьи и партнёра.

> Версия 0.2.0. Демо-версия. Только синтетические данные. Не использовать с реальными пациентами до security & compliance review (см. `SECURITY.md`).

## Тестовый стенд одной командой
Windows: `powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1` · Linux/macOS: `docker compose up -d --build` — подробно в `docs/TEST_STAND.md`. Стенд доступен только с этого компьютера (127.0.0.1).

## Быстрый старт (локально)
Требуется Node 22, pnpm 10, PostgreSQL 16 (или `docker compose up -d db`).

```bash
pnpm install
cp .env.example .env              # DATABASE_URL
pnpm --filter @tura/web build     # собрать интерфейс (API раздаёт его сам)
pnpm db:seed                      # миграции + демо-организация
pnpm dev:api                      # http://127.0.0.1:8080
# по желанию: заполнить демо-историю пациента
npx tsx scripts/demo-scenario.ts
```

Тесты (нужна база `tura_test`):
```bash
createdb tura_test
TEST_DATABASE_URL=postgres://... pnpm test
```

## Демо-учётные записи (пароль `tura-demo-2026`)
| Email | Роль |
|---|---|
| owner@tura.test | Владелец + врач |
| doctor@tura.test | Врач, медицинский директор |
| supervisor@tura.test | Клинический руководитель |
| manager@tura.test | Менеджер продаж (филиал Астана) |
| finance@tura.test | Финансовый менеджер |
| marketing@tura.test | Маркетолог (только агрегаты) |
| partners@tura.test | Менеджер партнёрств |
| tech@tura.test | Тех. администратор (без медданных) |
| instructor1..3@tura.test | Инструкторы (TURA Pro) |
| neurologist@partner.test | Кабинет партнёра |
| family@tura.test | Кабинет семьи (после `demo-scenario.ts`; при первом входе — смена пароля) |

## Модули v0.2.0
Панель владельца · CRM · Пациенты/клиника · Диспетчеризация · Маркетплейс · Завершение курсов (Retention) · Качество · Финансы (P&L, деньги и прогноз, платежи, маржинальность, выплаты, расходы, схемы оплаты, план-факт, центры прибыли, периоды) · Партнёрские подразделения · TURA Connect · Настройки · TURA Pro (mobile) · TURA Family (mobile, RU/KK) · Кабинет партнёра (mobile). Скриншоты — `docs/screenshots/`.

MFA в демо-организации выключена политикой для удобства показа; в новой организации она обязательна для привилегированных ролей.

## Документация
`docs/METRICS.md` (определения метрик) · `docs/TEST_STAND.md` · `AUDIT_V0.1.0.md` · `docs/DATA_RETENTION.md` · `docs/ARCHITECTURE.md` (реестр активов, архитектура, ERD, стоимость) · `DECISIONS.md` · `SECURITY.md` · `PROJECT_STATE.md` · `TASKS.md` · `HANDOFF.md` · `AGENTS.md`

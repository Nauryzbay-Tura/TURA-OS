# TURA OS — архитектура (v0.1, 2026-12-01)

## 1. Реестр существующих активов (аудит Phase 0)

| Актив | Где | Статус | Решение |
|---|---|---|---|
| TURA Apps (Неглект, VOR×1, Motion, Кисть) — PWA для пациентов | GitHub `Nauryzbay-Tura/Tura-apps` (публичный, GitHub Pages) | REPORTED (код прочитан, не запускался в этом аудите) | Не трогаем. Интеграция позже: назначения/результаты через API TURA OS вместо localStorage телефона. |
| TURA CRM на Google Sheets + Apps Script (11 листов, метрики LTV/CAC/ROMI, комиссии врачам) | Google Drive «TURA CRM» | REPORTED (по проектной памяти; содержимое таблицы не открывалось — там реальные данные пациентов) | Переносится в TURA OS. Импорт — отдельной задачей после согласования (реальные данные). Модель «комиссия врачам» НЕ переносится как автоматическая (§14). |
| TURA NeuroMedia | GitHub `Nauryzbay-Tura/TURA-NeuroMedia` (private) | PARTIAL: в репозитории только README; рабочие файлы — на ПК владельца `C:\TURA-NeuroMedia` | Не дублируем. Интеграция — через агрегированный эндпоинт `/marketing/attribution` (UTM/контент → заявки → курсы). |
| Стратегия Reels (V2_TURA_STRATEGY.md, KPI «квалифицированные обращения на 1000 охвата» по меткам) | Google Drive | VERIFIED (прочитан) | Метки ролика передаются как `utm_content` в заявку; отчёт атрибуции уже группирует по кампании/контенту. |
| Viral Intelligence Engine, TURA Compute, мультиагентная инфраструктура (Codex/ChatGPT) | ПК владельца / Codex | MISSING в доступных этой сессии источниках | Не проверено. Нужен доступ к папке на ПК, чтобы оценить. |
| Логотип TURA | Google Drive «ЛОГОТИП TURA» | REPORTED | В интерфейсе пока текстовый знак «TURA OS»; логотип не используется и не изменяется до получения исходников. |
| Параллельная разработка Codex аналогичных компонентов | — | Не обнаружено в GitHub (нет репозитория TURA-OS) | Правила совместной работы — `AGENTS.md`. |

## 2. Архитектурное решение

**Modular monolith** (ADR-001): один TypeScript-сервис (`services/api`) с модулями в отдельных папках и одна PostgreSQL. Модули общаются через функции, а не через HTTP; границы фиксируются папками и экспортами. Это даёт одну транзакцию на бизнес-операцию (оплата → смена этапа воронки → аудит), простую локальную разработку и минимальную стоимость эксплуатации. Выделение сервиса возможно позже (кандидаты: уведомления, AI-задачи, интеграции).

```
apps/web            React SPA (Vite) — ролевые оболочки: Admin/CRM, Clinical, Marketplace, Finance, Pro (mobile), Family (mobile), Connect
services/api
  src/core          auth (scrypt, server sessions), rbac (роли×права + record-level), audit, money, errors
  src/db            pg pool, миграции, сиды (синтетика)
  src/modules
    crm.ts          заявки, воронка (20 настраиваемых этапов), дедупликация/слияние, коммуникации, задачи, консультации
    clinical.ts     карточка пациента, согласия, доступ семьи, клинический профиль, шкалы, цели, планы, курсы, документы, инциденты
    marketplace/    назначения, Matching Engine (matching.ts — чистая функция), предложения, подтверждение, расписание, отчёты, начисления
    finance.ts      счета, реестр платежей + сверка (4 глаза), возвраты, расходы, P&L, маржинальность, ведомости выплат
    family.ts       кабинет семьи — только подтверждённые данные
    admin.ts        дашборд владельца, настройки, услуги/цены, пользователи, аудит, уведомления
    connect.ts      партнёры, публичный приём направлений, кабинет партнёра, маркетинговая атрибуция
migrations/         SQL-миграции (источник истины схемы)
```

Решения по стеку — `DECISIONS.md`.

## 3. Модель данных (ERD, ядро MVP)

```mermaid
erDiagram
  organizations ||--o{ branches : has
  organizations ||--o{ users : has
  users ||--o{ user_roles : "roles (branch-scoped, time-limited)"
  roles ||--o{ role_permissions : grants
  leads }o--|| lead_sources : source
  leads }o--o| partners : "referred by"
  leads ||--o{ lead_stage_history : history
  leads ||--o{ consultations : schedules
  leads |o--o| patients : becomes
  patients ||--|| clinical_profiles : "medical layer"
  patients ||--o{ consents : has
  patients ||--o{ family_members : "delegated access (consent)"
  patients ||--o{ assessments : "scales (draft→signed)"
  patients ||--o{ rehab_goals : goals
  patients ||--o{ treatment_plans : plans
  patients ||--o{ courses : buys
  courses }o--|| services : "price list"
  courses ||--o{ assignments : marketplace
  assignments ||--o{ assignment_offers : offers
  assignments }o--o| specialists : "assigned"
  courses ||--o{ therapy_sessions : schedule
  therapy_sessions ||--o| accruals : "payout accrual"
  therapy_sessions ||--o{ session_report_history : versions
  specialists ||--o{ specialist_competencies : "verified manually"
  courses ||--o{ invoices : billed
  invoices ||--o{ payments : "manual registry"
  payments ||--o{ refunds : ""
  accruals }o--o| payouts : batched
  patients ||--o{ documents : "draft→approved"
  patients ||--o{ incidents : ""
```

Ключевые инварианты в БД:
- деньги — `bigint` в тиынах; проверки `>= 0`, скидка ≤ цены;
- одно «живое» назначение на курс (`assignments_one_live_per_course`);
- одно начисление на занятие (`accruals.session_id unique`);
- медицинские сведения — в `clinical_profiles`, `assessments`, полях отчёта `therapy_sessions`; `patients` хранит только идентификацию/контакты.

Сущности директивы, которых ещё нет в схеме (по необходимости в следующих фазах): `Availability` (сейчас — конфликт по фактическим сессиям), `PriceList` с версиями (сейчас — `services`), `FinancialPeriod`, `ProfitCenter`, `PartnershipAgreement`, `TrainingModule`, `Certification`, `Integration`, `AIJob`.

## 4. Ключевые потоки

**Сквозной MVP** (покрыт тестом `services/api/test/e2e-mvp.test.ts`):
заявка → квалификация → консультация → пациент + согласия → подписанная исходная оценка → утверждённый план и цели → курс + счёт → оплата (регистрация менеджером, подтверждение финансами) → назначение → клиническая проверка → публикация (Matching) → обезличенное предложение → принятие → подтверждение ответственным → 10 занятий в расписании (без воскресений, Asia/Almaty) → отчёты → начисления → подтверждение отчётов супервизором → подписанная переоценка → черновик отчёта о курсе → утверждение врачом → кабинет семьи → повторный курс (только после подписанной переоценки) → P&L/маржа → дашборд.

**Matching Engine** (`marketplace/matching.ts`): сначала жёсткие ограничения (подтверждённые компетенции, допуск по риску, уровень для сложных случаев, свободная мощность, конфликт расписания), потом баллы по настраиваемым весам 35/20/20/15/10 с текстовым объяснением каждого компонента. Окончательное решение — у человека.

## 5. Прогноз ежемесячной стоимости эксплуатации (оценка, требует коммерческих предложений)

Исходные условия: хранение персональных данных на территории РК (ст. 12 Закона РК № 94-V), поэтому базовый сценарий — казахстанский облачный провайдер (PS Cloud / ps.kz, Yandex Cloud регион KZ, Servercore Алматы). Цены — порядок величин на 01.12.2026; уточнить у провайдеров.

| Специалистов | Конфигурация | Инфраструктура, ₸/мес | Комментарий |
|---|---|---|---|
| 5 | 1 VPS 4 vCPU/8 ГБ (API + PostgreSQL), ежедневный бэкап во внешнее хранилище, домен+TLS | 25–45 тыс. | Достаточно для пилота. |
| 25 | VPS приложения + отдельная БД (или managed PostgreSQL), объектное хранилище документов, мониторинг | 60–120 тыс. | Включить PITR-бэкапы. |
| 100 | 2 узла приложения за балансировщиком, managed PostgreSQL с репликой, Redis, централизованные логи | 180–350 тыс. | Нужен регламент DR. |
| 500 | HA-кластер, managed PostgreSQL (кластер), WAF/DDoS, SIEM/SOC провайдера, отдельный стенд | 600 тыс. – 1,2 млн | Вероятно, выделенный DevOps. |

Не включено: WhatsApp Business API/SMS (оплата за сообщения), AI-сервисы (лимиты на уровне `AIJob`, когда появятся), юридический аудит, пентест, лицензии шкал.

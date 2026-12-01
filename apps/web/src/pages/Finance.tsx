import { useState } from 'react';
import { addDays, api, can, d, dt, errText, iso, kzt, Me, toMinor, ym } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, DataTable, Empty, ErrorBox, Icon, Kpi, LineChart, Loading, Tabs, useUi } from '../ui/kit';

const TABS: [string, string][] = [['pnl', 'P&L'], ['cash', 'Деньги и прогноз'], ['payments', 'Платежи'], ['margins', 'Маржинальность'], ['payouts', 'Выплаты'], ['expenses', 'Расходы'], ['plans', 'Схемы оплаты'], ['budget', 'План-факт'], ['centers', 'Центры прибыли'], ['periods', 'Периоды']];
const month = (m: string) => { const e = new Date(m + '-01T00:00:00Z'); e.setUTCMonth(e.getUTCMonth() + 1); e.setUTCDate(0); return { from: m + '-01', to: iso(e) }; };

export function Finance({ me, tab = 'pnl' }: { me: Me; tab?: string }) {
  const t = TABS.some(([k]) => k === tab) ? tab : 'pnl';
  return <>
    <div className="page-head"><h1>Финансы</h1></div>
    <p className="small muted" style={{ marginTop: 0 }}>Управленческий учёт. Не заменяет бухгалтерский и налоговый учёт. Деньги через систему не проводятся — только регистрация и сверка.</p>
    <Tabs tabs={TABS} value={t} onChange={(k) => (location.hash = `/finance/${k}`)} />
    {t === 'pnl' && <Pnl />}{t === 'cash' && <Cash />}{t === 'payments' && <Payments />}{t === 'margins' && <Margins />}{t === 'payouts' && <Payouts />}
    {t === 'expenses' && <Expenses />}{t === 'plans' && <Plans me={me} />}{t === 'budget' && <Budget me={me} />}{t === 'centers' && <Centers />}{t === 'periods' && <Periods me={me} />}
  </>;
}

function Range({ from, to, set }: { from: string; to: string; set: (f: string, t: string) => void }) {
  return <div className="filters"><label className="row">С <input type="date" value={from} onChange={(e) => set(e.target.value, to)} /></label><label className="row">по <input type="date" value={to} onChange={(e) => set(from, e.target.value)} /></label>
    {[['Этот месяц', month(ym())], ['Прошлый месяц', month(ym(new Date(Date.now() - 30 * 864e5)))], ['90 дней', { from: addDays(iso(new Date()), -90), to: iso(new Date()) }]].map(([l, r]: any) => <button key={l} className="sm ghost" onClick={() => set(r.from, r.to)}>{l}</button>)}</div>;
}

function Pnl() {
  const [r, setR] = useState(month(ym()));
  const s = useLoad(() => api.get(`/finance/summary?from=${r.from}&to=${r.to}`), [r.from, r.to]);
  const ts = useLoad(() => api.get(`/analytics/timeseries?from=${addDays(iso(new Date()), -365)}&to=${iso(new Date())}&grain=month`));
  const L = ({ l, v, b, i }: { l: string; v: number; b?: boolean; i?: boolean }) => <tr><td style={{ fontWeight: b ? 700 : 400, paddingLeft: i ? 24 : 8 }}>{l}</td><td className="num" style={{ fontWeight: b ? 700 : 400 }}>{kzt(v)}</td></tr>;
  return <>
    <Range from={r.from} to={r.to} set={(from, to) => setR({ from, to })} />
    {s.error ? <ErrorBox msg={s.error} /> : !s.data ? <Loading /> : <div className="grid g2">
      <Card title="Отчёт о прибыли (по оказанным услугам)"><table><tbody>
        <L l="Выручка по оказанным услугам" v={s.data.earnedRevenueMinor} b /><L l="− Прямые расходы (оплата специалистов)" v={s.data.directCostMinor} i />
        <L l={`= Валовая маржа (${s.data.grossMarginPct ?? '—'}%)`} v={s.data.grossMarginMinor} b /><L l="− Операционные расходы" v={s.data.operatingExpensesMinor} i />
        <L l="= Операционная прибыль" v={s.data.operatingProfitMinor} b /></tbody></table></Card>
      <Card title="Движение денег и расчёты"><table><tbody>
        <L l="Выставлено счетов" v={s.data.invoicedMinor} /><L l="Поступления (за вычетом возвратов)" v={s.data.cashInMinor} b /><L l="Возвраты" v={s.data.refundsMinor} />
        <L l="Дебиторская задолженность (на сегодня)" v={s.data.receivablesMinor} /></tbody></table>
        <p className="small muted">Выручка признаётся по проведённым занятиям; поступления — по подтверждённым платежам. Это разные показатели (METRICS.md M-01, M-03).</p></Card>
    </div>}
    <Card title="Динамика за 12 месяцев">{!ts.data ? <Loading /> : <LineChart labels={ts.data.map((x: any) => x.bucket.slice(0, 7))} format={(v) => kzt(v)} series={[
      { name: 'Выручка', values: ts.data.map((x: any) => x.earnedMinor) }, { name: 'Поступления', values: ts.data.map((x: any) => x.cashInMinor), dashed: true },
      { name: 'Расходы', values: ts.data.map((x: any) => x.directCostMinor + x.opexMinor) }, { name: 'Опер. прибыль', values: ts.data.map((x: any) => x.operatingProfitMinor) }]} />}</Card>
  </>;
}

function Cash() {
  const st = useLoad(() => api.get(`/analytics/state?from=${iso(new Date())}&to=${iso(new Date())}`));
  const fc = useLoad(() => api.get('/analytics/cashflow-forecast?weeks=8'));
  return <>
    {st.error ? <ErrorBox msg={st.error} /> : !st.data ? <Loading /> : <div className="grid g3">
      <Kpi l="Долг за оказанные услуги" v={kzt(st.data.receivableForDeliveredMinor)} hint="Услуги оказаны, не оплачены (M-20)" />
      <Kpi l="Предоплаты (обязательство)" v={kzt(st.data.prepaymentsMinor)} hint="Оплачено вперёд, услуга ещё не оказана (M-21)" />
      <Kpi l="Выставлено, не наступило" v={kzt(st.data.contractedNotDueMinor)} hint="M-22" />
      <Kpi l="К выплате специалистам" v={kzt(st.data.specialistPayableMinor)} hint="Начислено, не выплачено (M-24)" />
      <Kpi l="Будущие обязательства перед специалистами" v={kzt(st.data.futureSpecialistObligationsMinor)} hint="Запланированные занятия × ставка (M-25)" />
      <Kpi l="Активные курсы" v={st.data.activeCourses} hint={`Пациентов: ${st.data.activePatients}`} />
    </div>}
    <Card title="Прогноз денежного потока, 8 недель">{fc.error ? <ErrorBox msg={fc.error} /> : !fc.data ? <Loading /> : <>
      <LineChart bars labels={fc.data.weeks.map((w: any) => d(w.week))} format={(v) => kzt(v)} series={[{ name: 'Поступления', values: fc.data.weeks.map((w: any) => w.inflowMinor) }, { name: 'Выплаты', values: fc.data.weeks.map((w: any) => -w.outflowMinor), color: '#b54a3c' }]} />
      <table><thead><tr><th>Неделя</th><th className="num">Приток</th><th className="num">Отток</th><th className="num">Сальдо</th><th className="num">Накопленно</th></tr></thead><tbody>
        {fc.data.weeks.map((w: any) => <tr key={w.week}><td>{d(w.week)}</td><td className="num">{kzt(w.inflowMinor)}</td><td className="num">{kzt(w.outflowMinor)}</td><td className="num">{kzt(w.netMinor)}</td><td className="num" style={{ color: w.cumulativeMinor < 0 ? 'var(--bad)' : undefined }}>{kzt(w.cumulativeMinor)}</td></tr>)}</tbody></table>
      <details style={{ marginTop: 8 }}><summary className="small">Допущения прогноза</summary><ul className="small">{fc.data.assumptions.map((a: string) => <li key={a}>{a}</li>)}</ul></details>
    </>}</Card>
  </>;
}

function Payments() {
  const [status, setStatus] = useState('pending');
  const r = useLoad(() => api.get(`/finance/payments?status=${status}`), [status]);
  const ui = useUi();
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); ui.toast(ok, 'ok'); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } };
  return <Card>
    <div className="filters"><select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Статус"><option value="pending">Ожидают сверки</option><option value="confirmed">Подтверждённые</option><option value="rejected">Отклонённые</option></select></div>
    {r.error ? <ErrorBox msg={r.error} /> : <DataTable loading={!r.data} rows={r.data ?? []} empty="Платежей нет" cols={[
      { key: 'paid_at', label: 'Дата', render: (p) => dt(p.paid_at) }, { key: 'patient_name', label: 'Пациент' }, { key: 'invoice_number', label: 'Счёт' },
      { key: 'method', label: 'Способ' }, { key: 'external_ref', label: 'Референс' }, { key: 'amount_minor', label: 'Сумма', num: true, render: (p) => kzt(p.amount_minor) },
      { key: 'registered_by_name', label: 'Внёс' },
      { key: 'a', label: '', render: (p) => p.status === 'pending' ? <div className="row"><button className="sm primary" onClick={() => run(() => api.post(`/payments/${p.id}/confirm`), 'Платёж подтверждён')}>Подтвердить</button>
        <button className="sm danger" onClick={async () => { const reason = await ui.ask('Отклонить платёж', { placeholder: 'Причина', required: true, confirmText: 'Отклонить' }); if (reason) run(() => api.post(`/payments/${p.id}/reject`, { reason }), 'Отклонён'); }}>Отклонить</button></div>
        : p.status === 'confirmed' ? <button className="sm" onClick={async () => { const amt = await ui.ask(`Возврат по платежу ${kzt(p.amount_minor)}`, { placeholder: 'Сумма возврата, ₸', required: false, confirmText: 'Далее' }); if (!amt) return; const reason = await ui.ask('Причина возврата', { placeholder: 'Причина', required: true, confirmText: 'Оформить возврат' }); if (reason) run(() => api.post(`/payments/${p.id}/refunds`, { amountMinor: toMinor(amt), reason }), 'Возврат зарегистрирован'); }}>Возврат</button> : <Badge kind="bad">отклонён</Badge> },
    ]} />}
  </Card>;
}

function Margins() {
  const c = useLoad(() => api.get('/finance/course-margins'));
  const s = useLoad(() => api.get('/finance/specialist-margins'));
  return <>
    <Card title="Маржинальность курсов"><DataTable loading={!c.data} rows={c.data ?? []} cols={[
      { key: 'patient_name', label: 'Пациент' }, { key: 'service_name', label: 'Курс', render: (x) => <>{x.service_name}{x.is_repeat && <> <Badge>повтор</Badge></>}</> },
      { key: 'sessions_done', label: 'Занятия', render: (x) => `${x.sessions_done}/${x.sessions_planned}` },
      { key: 'net_price_minor', label: 'Цена', num: true, render: (x) => kzt(x.net_price_minor) }, { key: 'paid_minor', label: 'Оплачено', num: true, render: (x) => kzt(x.paid_minor) },
      { key: 'earned_minor', label: 'Выручка', num: true, render: (x) => kzt(x.earned_minor) }, { key: 'cost_minor', label: 'Затраты', num: true, render: (x) => kzt(x.cost_minor) },
      { key: 'margin', label: 'Маржа', num: true, value: (x) => x.earned_minor - x.cost_minor, render: (x) => kzt(x.earned_minor - x.cost_minor) },
    ]} /></Card>
    <Card title="Маржинальность по специалистам"><DataTable loading={!s.data} rows={s.data ?? []} search={false} cols={[
      { key: 'full_name', label: 'Специалист' }, { key: 'sessions_done', label: 'Занятий', num: true },
      { key: 'earned_minor', label: 'Выручка', num: true, render: (x) => kzt(x.earned_minor) }, { key: 'cost_minor', label: 'Выплаты', num: true, render: (x) => kzt(x.cost_minor) },
      { key: 'm', label: 'Маржа', num: true, value: (x) => x.earned_minor - x.cost_minor, render: (x) => kzt(x.earned_minor - x.cost_minor) },
    ]} /></Card>
  </>;
}

function Payouts() {
  const r = useLoad(() => api.get('/finance/accruals'));
  const sps = useLoad(() => api.get('/specialists'));
  const ui = useUi();
  const [f, setF] = useState({ specialistId: '', from: addDays(iso(new Date()), -31), to: iso(new Date()) });
  const L: any = { accrued: 'начислено', approved: 'в ведомости', paid: 'выплачено', reversed: 'сторно' };
  return <Card title="Начисления специалистам">
    <div className="filters"><select value={f.specialistId} onChange={(e) => setF({ ...f, specialistId: e.target.value })} aria-label="Специалист"><option value="">Специалист…</option>{(sps.data ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select>
      <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="С" /><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="По" />
      <button className="primary" disabled={!f.specialistId} onClick={async () => { try { const p = await api.post('/finance/payouts', f); ui.toast(`Ведомость на ${kzt(p.amount_minor)} сформирована`, 'ok'); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сформировать ведомость</button></div>
    <DataTable loading={!r.data} rows={r.data ?? []} cols={[
      { key: 'created_at', label: 'Дата', render: (a) => d(a.service_date ?? a.created_at) }, { key: 'specialist_name', label: 'Специалист' }, { key: 'kind', label: 'Тип' },
      { key: 'amount_minor', label: 'Сумма', num: true, render: (a) => kzt(a.amount_minor) }, { key: 'status', label: 'Статус', render: (a) => <Badge kind={a.status === 'paid' ? 'ok' : ''}>{L[a.status] ?? a.status}</Badge> },
    ]} />
    <p className="small muted">Выплата производится вне системы; здесь — только ведомость и отметка о выплате. Автоматических выплат за направление пациентов нет.</p>
  </Card>;
}

const CATS: Record<string, string> = { payroll: 'Зарплаты', advertising: 'Реклама', marketing: 'Маркетинг', it: 'IT', ai_services: 'AI-сервисы', transport: 'Транспорт', legal: 'Юридические', training: 'Обучение', taxes: 'Налоги', other: 'Прочее' };
function Expenses() {
  const r = useLoad(() => api.get('/finance/expenses'));
  const pcs = useLoad(() => api.get('/finance/profit-centers'));
  const ui = useUi();
  const [f, setF] = useState({ category: 'advertising', amount: '', incurredOn: iso(new Date()), description: '', profitCenterId: '', leadSourceCode: '' });
  return <Card title="Расходы">
    <div className="filters">
      <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} aria-label="Категория">{Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <input placeholder="Сумма, ₸" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} style={{ width: 130 }} />
      <input type="date" value={f.incurredOn} onChange={(e) => setF({ ...f, incurredOn: e.target.value })} aria-label="Дата" />
      <select value={f.profitCenterId} onChange={(e) => setF({ ...f, profitCenterId: e.target.value })} aria-label="Центр прибыли"><option value="">Центр прибыли: общий</option>{(pcs.data ?? []).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      {['advertising', 'marketing'].includes(f.category) && <input placeholder="Канал (код источника)" value={f.leadSourceCode} onChange={(e) => setF({ ...f, leadSourceCode: e.target.value })} style={{ width: 170 }} />}
      <input placeholder="Описание" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} style={{ flex: 1, minWidth: 160 }} />
      <button className="primary" disabled={!f.amount} onClick={async () => { try { await api.post('/finance/expenses', { category: f.category, amountMinor: toMinor(f.amount), incurredOn: f.incurredOn, description: f.description || undefined, leadSourceCode: f.leadSourceCode || undefined, profitCenterId: f.profitCenterId || undefined }); setF({ ...f, amount: '', description: '' }); ui.toast('Расход добавлен', 'ok'); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}><Icon n="plus" s={16} />Добавить</button>
    </div>
    <DataTable loading={!r.data} rows={r.data ?? []} cols={[{ key: 'incurred_on', label: 'Дата', render: (x) => d(x.incurred_on) }, { key: 'category', label: 'Категория', render: (x) => CATS[x.category] ?? x.category }, { key: 'description', label: 'Описание' }, { key: 'amount_minor', label: 'Сумма', num: true, render: (x) => kzt(x.amount_minor) }]} />
  </Card>;
}

const MODELS: Record<string, string> = { per_session: 'За занятие', per_course: 'За курс', percent_of_session: '% от стоимости занятия', hourly: 'Почасовая' };
function Plans({ me }: { me: Me }) {
  const r = useLoad(() => api.get('/finance/compensation-plans'));
  const sps = useLoad(() => api.get('/specialists'));
  const svc = useLoad(() => api.get('/admin/services'));
  const ui = useUi(); const edit = can(me, 'finance.confirm');
  const [f, setF] = useState({ specialistId: '', serviceCode: '', model: 'per_session', value: '', validFrom: iso(new Date()), note: '' });
  return <Card title="Схемы оплаты специалистов">
    <p className="small muted">Ставка выбирается по приоритету: специалист + услуга → специалист → услуга → по умолчанию; действует с даты. Новая схема не меняет уже начисленное.</p>
    {edit && <div className="filters">
      <select value={f.specialistId} onChange={(e) => setF({ ...f, specialistId: e.target.value })} aria-label="Специалист"><option value="">Все специалисты</option>{(sps.data ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select>
      <select value={f.serviceCode} onChange={(e) => setF({ ...f, serviceCode: e.target.value })} aria-label="Услуга"><option value="">Все услуги</option>{(svc.data ?? []).map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}</select>
      <select value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} aria-label="Модель">{Object.entries(MODELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <input placeholder={f.model === 'percent_of_session' ? '%' : 'Сумма, ₸'} value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} style={{ width: 110 }} />
      <input type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} aria-label="Действует с" />
      <button className="primary" disabled={!f.value} onClick={async () => { try { await api.post('/finance/compensation-plans', { specialistId: f.specialistId || undefined, serviceCode: f.serviceCode || undefined, model: f.model, validFrom: f.validFrom, note: f.note || undefined, ...(f.model === 'percent_of_session' ? { percentBp: Math.round(Number(f.value.replace(',', '.')) * 100) } : { amountMinor: toMinor(f.value) }) }); ui.toast('Схема сохранена', 'ok'); setF({ ...f, value: '' }); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Добавить</button>
    </div>}
    <DataTable loading={!r.data} rows={r.data ?? []} cols={[
      { key: 'specialist_name', label: 'Специалист', render: (x) => x.specialist_name ?? 'все' }, { key: 'service_name', label: 'Услуга', render: (x) => x.service_name ?? 'все' },
      { key: 'model', label: 'Модель', render: (x) => MODELS[x.model] }, { key: 'v', label: 'Ставка', num: true, render: (x) => x.model === 'percent_of_session' ? `${x.percent_bp / 100}%` : kzt(x.amount_minor) },
      { key: 'valid_from', label: 'Период', render: (x) => `${d(x.valid_from)} — ${x.valid_to ? d(x.valid_to) : '…'}` },
    ]} />
  </Card>;
}

const METRICS: Record<string, string> = { earned_revenue: 'Выручка (оказано)', cash_in: 'Поступления', direct_cost: 'Прямые затраты', opex: 'Операционные расходы', marketing: 'Маркетинг', new_paying_patients: 'Новые платящие пациенты', sessions: 'Занятий' };
function Budget({ me }: { me: Me }) {
  const [m, setM] = useState(ym());
  const r = month(m);
  const pf = useLoad(() => api.get(`/analytics/plan-fact?from=${r.from}&to=${r.to}`), [m]);
  const ui = useUi(); const edit = can(me, 'finance.confirm');
  const [f, setF] = useState({ metric: 'earned_revenue', planned: '' });
  const money = (k: string) => !['new_paying_patients', 'sessions'].includes(k);
  return <Card title="План-факт" actions={<input type="month" value={m} onChange={(e) => setM(e.target.value)} aria-label="Месяц" />}>
    {edit && <div className="filters"><select value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })} aria-label="Показатель">{Object.entries(METRICS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <input placeholder={money(f.metric) ? 'План, ₸' : 'План'} value={f.planned} onChange={(e) => setF({ ...f, planned: e.target.value })} style={{ width: 140 }} />
      <button className="primary" disabled={!f.planned} onClick={async () => { try { await api.put('/finance/budgets', { period: m, metric: f.metric, planned: money(f.metric) ? toMinor(f.planned) : Math.round(Number(f.planned)) }); setF({ ...f, planned: '' }); pf.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сохранить план</button></div>}
    {pf.error ? <ErrorBox msg={pf.error} /> : !pf.data ? <Loading /> : !pf.data.length ? <Empty text="План на этот месяц не задан" icon="target" /> :
      <table><thead><tr><th>Показатель</th><th className="num">План</th><th className="num">Факт</th><th className="num">Отклонение</th><th className="num">Исполнение</th></tr></thead><tbody>
        {pf.data.map((x: any) => { const fmt = (v: number | null) => v == null ? '—' : money(x.metric) ? kzt(v) : v; const costLike = ['direct_cost', 'opex', 'marketing'].includes(x.metric); const good = x.deviation == null ? null : costLike ? x.deviation <= 0 : x.deviation >= 0;
          return <tr key={x.metric}><td>{METRICS[x.metric]}</td><td className="num">{fmt(x.planned)}</td><td className="num">{fmt(x.actual)}</td><td className="num" style={{ color: good === false ? 'var(--bad)' : good ? 'var(--ok)' : undefined }}>{fmt(x.deviation)}</td><td className="num">{x.executionPct == null ? '—' : `${x.executionPct}%`}</td></tr>; })}
      </tbody></table>}
  </Card>;
}

function Centers() {
  const [r, setR] = useState(month(ym()));
  const p = useLoad(() => api.get(`/analytics/profit-centers?from=${r.from}&to=${r.to}`), [r.from, r.to]);
  return <>
    <Range from={r.from} to={r.to} set={(from, to) => setR({ from, to })} />
    <Card title="P&L по центрам прибыли">{p.error ? <ErrorBox msg={p.error} /> : !p.data ? <Loading /> : <>
      <table><thead><tr><th>Центр</th><th className="num">Выручка</th><th className="num">Прямые затраты</th><th className="num">Валовая маржа</th><th className="num">Свои расходы</th><th className="num">Вклад</th><th className="num">Общие затраты</th><th className="num">Прибыль</th></tr></thead><tbody>
        {p.data.centers.map((c: any) => <tr key={c.profitCenter.id}><td>{c.profitCenter.name}</td><td className="num">{kzt(c.earnedRevenueMinor)}</td><td className="num">{kzt(c.directCostMinor)}</td><td className="num">{kzt(c.grossMarginMinor)}</td><td className="num">{kzt(c.directOpexMinor)}</td><td className="num">{kzt(c.contributionMinor)}</td><td className="num">{kzt(c.allocatedSharedCostMinor)}</td><td className="num"><b>{kzt(c.profitAfterAllocationMinor)}</b></td></tr>)}
      </tbody></table>
      <p className="small muted">Общие затраты {kzt(p.data.sharedCostsMinor)} распределены пропорционально: {p.data.allocationBasis}.</p></>}</Card>
  </>;
}

function Periods({ me }: { me: Me }) {
  const r = useLoad(() => api.get('/finance/periods'));
  const ui = useUi(); const owner = me.roles.some((x) => x.code === 'owner');
  const [m, setM] = useState(ym(new Date(Date.now() - 31 * 864e5)));
  return <Card title="Финансовые периоды">
    <div className="filters"><input type="month" value={m} onChange={(e) => setM(e.target.value)} aria-label="Период" />
      <button className="primary" onClick={async () => { if (await ui.ask(`Закрыть период ${m}? После закрытия изменения платежей, расходов и начислений этого месяца будут запрещены.`, { confirmText: 'Закрыть период' }) === null) return; try { await api.post(`/finance/periods/${m}/close`); ui.toast('Период закрыт, снимок показателей сохранён', 'ok'); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Закрыть период</button></div>
    {!r.data ? <Loading /> : !r.data.length ? <Empty text="Закрытых периодов нет" /> : <table><thead><tr><th>Период</th><th>Статус</th><th>Закрыт</th><th className="num">Выручка</th><th className="num">Поступления</th><th /></tr></thead><tbody>
      {r.data.map((p: any) => <tr key={p.period}><td>{String(p.period).slice(0, 7)}</td><td><Badge kind={p.status === 'closed' ? 'ok' : 'warn'}>{p.status === 'closed' ? 'закрыт' : 'открыт'}</Badge></td><td>{p.closed_at ? dt(p.closed_at) : '—'}</td>
        <td className="num">{p.snapshot ? kzt(p.snapshot.earnedRevenueMinor) : '—'}</td><td className="num">{p.snapshot ? kzt(p.snapshot.cashInMinor) : '—'}</td>
        <td>{owner && p.status === 'closed' && <button className="sm" onClick={async () => { if (await ui.ask(`Открыть период ${String(p.period).slice(0, 7)} повторно? Действие будет записано в журнал.`, { confirmText: 'Открыть' }) === null) return; try { await api.post(`/finance/periods/${String(p.period).slice(0, 7)}/reopen`); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Открыть</button>}</td></tr>)}
    </tbody></table>}
  </Card>;
}

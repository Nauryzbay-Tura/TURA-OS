import { useState } from 'react';
import { api, d, dt, errText, kzt, toMinor } from '../api';
import { useLoad } from '../hooks';

export function Finance() {
  const [tab, setTab] = useState('summary');
  const T = (k: string, l: string) => <button className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>;
  return (<><h1>Финансы</h1>
    <p className="demo-note">Управленческий учёт. Не заменяет бухгалтерский и налоговый учёт. Платежи не проводятся через систему — только регистрируются и сверяются.</p>
    <div className="tabs" style={{ marginTop: 12 }}>{T('summary', 'P&L')}{T('payments', 'Реестр платежей')}{T('margins', 'Маржинальность')}{T('payouts', 'Начисления и выплаты')}{T('expenses', 'Расходы')}</div>
    {tab === 'summary' && <Summary />}{tab === 'payments' && <Payments />}{tab === 'margins' && <Margins />}{tab === 'payouts' && <Payouts />}{tab === 'expenses' && <Expenses />}
  </>);
}

function Summary() {
  const [from, setFrom] = useState(new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10));
  const [to, setTo] = useState(new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10));
  const { data: s, error } = useLoad(() => api.get(`/finance/summary?from=${from}&to=${to}`), [from, to]);
  if (error) return <div className="err">{error}</div>;
  const R = ({ l, v, b }: any) => <tr><td style={{ fontWeight: b ? 700 : 400 }}>{l}</td><td className="num" style={{ fontWeight: b ? 700 : 400 }}>{v}</td></tr>;
  return (<div className="card"><div className="row"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 160 }} /> — <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 160 }} /></div>
    {s && <table style={{ maxWidth: 560, marginTop: 12 }}><tbody>
      <R l="Выручка по оказанным услугам" v={kzt(s.earnedRevenueMinor)} b /><R l="− Прямые расходы (выплаты специалистам)" v={kzt(s.directCostMinor)} />
      <R l={`= Валовая маржа (${s.grossMarginPct ?? '—'}%)`} v={kzt(s.grossMarginMinor)} b /><R l="− Операционные расходы" v={kzt(s.operatingExpensesMinor)} />
      <R l="= Операционная прибыль" v={kzt(s.operatingProfitMinor)} b /><tr><td colSpan={2}>&nbsp;</td></tr>
      <R l="Выставлено счетов (начисленная выручка)" v={kzt(s.invoicedMinor)} /><R l="Фактические поступления (за вычетом возвратов)" v={kzt(s.cashInMinor)} />
      <R l="Возвраты" v={kzt(s.refundsMinor)} /><R l="Дебиторская задолженность (на сегодня)" v={kzt(s.receivablesMinor)} /></tbody></table>}</div>);
}

function Payments() {
  const [status, setStatus] = useState('pending');
  const { data, reload, error } = useLoad(() => api.get(`/finance/payments?status=${status}`), [status]);
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<any>) => { setErr(''); try { await fn(); reload(); } catch (e) { setErr(errText(e)); } };
  return (<div className="card"><div className="row"><select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 200 }}><option value="pending">Ожидают сверки</option><option value="confirmed">Подтверждённые</option><option value="rejected">Отклонённые</option></select></div>
    {(error || err) && <div className="err">{error || err}</div>}
    <table><thead><tr><th>Дата</th><th>Пациент</th><th>Счёт</th><th>Способ</th><th>Реф.</th><th className="num">Сумма</th><th>Внёс</th><th></th></tr></thead><tbody>
      {(data ?? []).map((p: any) => <tr key={p.id}><td>{dt(p.paid_at)}</td><td>{p.patient_name}</td><td>{p.invoice_number}</td><td>{p.method}</td><td>{p.external_ref}</td><td className="num">{kzt(p.amount_minor)}</td><td className="small">{p.registered_by_name}</td>
        <td>{p.status === 'pending' && <div className="row"><button className="primary" onClick={() => run(() => api.post(`/payments/${p.id}/confirm`))}>Подтвердить</button><button className="danger" onClick={() => run(() => api.post(`/payments/${p.id}/reject`))}>Отклонить</button></div>}</td></tr>)}
    </tbody></table>{data && !data.length && <p className="muted">Пусто.</p>}</div>);
}

function Margins() {
  const { data } = useLoad(() => api.get('/finance/course-margins'));
  const { data: sp } = useLoad(() => api.get('/finance/specialist-margins'));
  return (<><div className="card"><h2>Маржинальность курсов</h2><table><thead><tr><th>Пациент</th><th>Курс</th><th>Занятия</th><th className="num">Цена</th><th className="num">Оплачено</th><th className="num">Выручка (оказано)</th><th className="num">Расход</th><th className="num">Маржа</th></tr></thead><tbody>
    {(data ?? []).map((c: any) => <tr key={c.id}><td>{c.patient_name}</td><td>{c.service_name}{c.is_repeat ? ' (повтор)' : ''}</td><td>{c.sessions_done}/{c.sessions_planned}</td><td className="num">{kzt(c.net_price_minor)}</td><td className="num">{kzt(c.cash_minor)}</td><td className="num">{kzt(c.earned_minor)}</td><td className="num">{kzt(c.cost_minor)}</td><td className="num">{kzt(c.margin_minor)} {c.margin_pct != null ? `· ${c.margin_pct}%` : ''}</td></tr>)}</tbody></table></div>
    <div className="card"><h2>Маржинальность по специалистам</h2><table><thead><tr><th>Специалист</th><th className="num">Занятий</th><th className="num">Выручка</th><th className="num">Выплаты</th><th className="num">Маржа</th></tr></thead><tbody>
      {(sp ?? []).map((s: any) => <tr key={s.id}><td>{s.full_name}</td><td className="num">{s.sessions_done}</td><td className="num">{kzt(s.earned_minor)}</td><td className="num">{kzt(s.cost_minor)}</td><td className="num">{kzt(s.earned_minor - s.cost_minor)}</td></tr>)}</tbody></table></div></>);
}

function Payouts() {
  const { data, reload } = useLoad(() => api.get('/finance/accruals'));
  const { data: sps } = useLoad(() => api.get('/specialists'));
  const [f, setF] = useState({ specialistId: '', from: new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) });
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  return (<div className="card"><h2>Начисления специалистам</h2>{err && <div className="err">{err}</div>}{msg && <div className="okmsg">{msg}</div>}
    <div className="row"><select value={f.specialistId} onChange={(e) => setF({ ...f, specialistId: e.target.value })} style={{ width: 240 }}><option value="">Специалист…</option>{(sps ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select>
      <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} style={{ width: 160 }} /><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} style={{ width: 160 }} />
      <button disabled={!f.specialistId} onClick={async () => { setErr(''); try { const p = await api.post('/finance/payouts', f); setMsg(`Ведомость на ${kzt(p.amount_minor)} сформирована`); reload(); } catch (e) { setErr(errText(e)); } }}>Сформировать ведомость выплаты</button></div>
    <table style={{ marginTop: 10 }}><thead><tr><th>Дата</th><th>Специалист</th><th>Тип</th><th className="num">Сумма</th><th>Статус</th></tr></thead><tbody>
      {(data ?? []).map((a: any) => <tr key={a.id}><td>{d(a.created_at)}</td><td>{a.specialist_name}</td><td>{a.kind}</td><td className="num">{kzt(a.amount_minor)}</td><td><span className="badge">{a.status}</span></td></tr>)}</tbody></table></div>);
}

function Expenses() {
  const { data, reload } = useLoad(() => api.get('/finance/expenses'));
  const [f, setF] = useState({ category: 'advertising', amount: '', incurredOn: new Date().toISOString().slice(0, 10), description: '' }); const [err, setErr] = useState('');
  const cats: any = { payroll: 'Зарплаты', advertising: 'Реклама', marketing: 'Маркетинг', it: 'IT', ai_services: 'AI-сервисы', transport: 'Транспорт', legal: 'Юридические', training: 'Обучение', taxes: 'Налоги', other: 'Прочее' };
  return (<div className="card"><h2>Расходы</h2>{err && <div className="err">{err}</div>}
    <div className="row"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} style={{ width: 160 }}>{Object.entries(cats).map(([k, v]) => <option key={k} value={k}>{v as string}</option>)}</select>
      <input placeholder="Сумма, ₸" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} style={{ width: 130 }} /><input type="date" value={f.incurredOn} onChange={(e) => setF({ ...f, incurredOn: e.target.value })} style={{ width: 160 }} />
      <input placeholder="Описание" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} style={{ flex: 1 }} />
      <button disabled={!f.amount} onClick={async () => { setErr(''); try { await api.post('/finance/expenses', { category: f.category, amountMinor: toMinor(f.amount), incurredOn: f.incurredOn, description: f.description || undefined, leadSourceCode: f.category === 'advertising' ? 'instagram' : undefined }); setF({ ...f, amount: '', description: '' }); reload(); } catch (e) { setErr(errText(e)); } }}>Добавить</button></div>
    <table style={{ marginTop: 10 }}><tbody>{(data ?? []).map((x: any) => <tr key={x.id}><td>{x.incurred_on}</td><td>{cats[x.category]}</td><td>{x.description}</td><td className="num">{kzt(x.amount_minor)}</td></tr>)}</tbody></table></div>);
}

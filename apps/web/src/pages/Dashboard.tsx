import { useMemo, useState } from 'react';
import { api, kzt, Me, can, iso, addDays } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, DataTable, Drawer, Empty, ErrorBox, Icon, Kpi, LineChart, Loading, ProgressBar, Seg, Tabs } from '../ui/kit';

const tenge = (m: number) => `${Math.round(m / 100).toLocaleString('ru-RU')}`;
const short = (m: number) => { const v = m / 100; return Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)} млн` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)} тыс` : String(Math.round(v)); };
const pctDelta = (cur?: number | null, prev?: number | null) => (cur == null || prev == null || prev === 0 ? null : Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10);

function useFilters() {
  const today = iso(new Date());
  const [f, setF] = useState({ from: addDays(today, -89), to: today, branchId: '', specialistId: '', serviceCode: '', sourceCode: '' });
  const qs = useMemo(() => Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&'), [f]);
  const days = Math.round((new Date(f.to).getTime() - new Date(f.from).getTime()) / 864e5) + 1;
  const prevQs = useMemo(() => qs.replace(`from=${f.from}`, `from=${addDays(f.from, -days)}`).replace(`to=${f.to}`, `to=${addDays(f.from, -1)}`), [qs, f.from, days]);
  return { f, setF, qs, prevQs };
}

export function Dashboard({ me }: { me: Me }) {
  const fin = can(me, 'finance.read');
  const { f, setF, qs, prevQs } = useFilters();
  const [tab, setTab] = useState<'overview' | 'sales' | 'ops' | 'network'>('overview');
  const [grain, setGrain] = useState<'month' | 'week'>('month');
  const [drill, setDrill] = useState<{ metric: string; title: string } | null>(null);
  const lists = useLoad(() => Promise.all([api.get('/finance/profit-centers').catch(() => []), api.get('/specialists').catch(() => []), api.get('/admin/services'), api.get('/crm/sources').catch(() => [])]), []);
  const d = useLoad(() => api.get(`/admin/dashboard?${qs}`), [qs]);
  const cur = useLoad(() => (fin ? api.get(`/analytics/period?${qs}`) : Promise.resolve(null)), [qs]);
  const prev = useLoad(() => (fin ? api.get(`/analytics/period?${prevQs}`) : Promise.resolve(null)), [prevQs]);
  const ts = useLoad(() => (fin ? api.get(`/analytics/timeseries?${qs}&grain=${grain}`) : Promise.resolve([])), [qs, grain]);
  const state = useLoad(() => (fin ? api.get(`/analytics/state${f.branchId ? `?branchId=${f.branchId}` : ''}`) : Promise.resolve(null)), [f.branchId]);
  const desk = useLoad(() => api.get('/admin/owner-desk'));
  const [branches, specialists, services, sources] = lists.data ?? [[], [], [], []];
  const m = cur.data, p = prev.data;
  return <>
    <div className="page-head"><div><h1>Панель владельца</h1><p className="sub">Все показатели рассчитываются из первичных записей. Определения — docs/METRICS.md.</p></div></div>
    <div className="filters card tight flat">
      <label>С<input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
      <label>По<input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
      <label>Подразделение<select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}><option value="">Все</option>{branches.filter((b: any) => b.branch_id).map((b: any) => <option key={b.id} value={b.branch_id}>{b.name}</option>)}</select></label>
      <label>Специалист<select value={f.specialistId} onChange={(e) => setF({ ...f, specialistId: e.target.value })}><option value="">Все</option>{specialists.map((s: any) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select></label>
      <label>Продукт<select value={f.serviceCode} onChange={(e) => setF({ ...f, serviceCode: e.target.value })}><option value="">Все</option>{services.filter((s: any) => s.kind === 'course').map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
      <label>Источник<select value={f.sourceCode} onChange={(e) => setF({ ...f, sourceCode: e.target.value })}><option value="">Все</option>{sources.map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
      <div className="row">{([['7 дн', 6], ['30 дн', 29], ['90 дн', 89], ['Год', 364]] as [string, number][]).map(([l, n]) => <button key={l} className="sm" onClick={() => setF({ ...f, from: addDays(iso(new Date()), -n), to: iso(new Date()) })}>{l}</button>)}</div>
    </div>
    <Tabs value={tab} onChange={setTab} tabs={[['overview', 'Обзор'], ['sales', 'Продажи и каналы'], ['ops', 'Операции и качество'], ['network', 'Сеть и подразделения']]} />
    {d.error && <ErrorBox msg={d.error} retry={d.reload} />}

    {tab === 'overview' && <>
      {fin && <div className="grid g4" style={{ marginBottom: 12 }}>
        {!m ? <Loading /> : <>
          <Kpi v={`${tenge(m.earnedRevenueMinor)} ₸`} l="Выручка (оказано)" d={{ value: pctDelta(m.earnedRevenueMinor, p?.earnedRevenueMinor) }} onClick={() => setDrill({ metric: 'earned', title: 'Оказанные занятия' })} />
          <Kpi v={m.cashInMinor === null ? '—' : `${tenge(m.cashInMinor)} ₸`} l="Поступления" d={{ value: pctDelta(m.cashInMinor, p?.cashInMinor) }} onClick={() => setDrill({ metric: 'cash', title: 'Поступления и возвраты' })} />
          <Kpi v={`${tenge(m.grossMarginMinor)} ₸`} l={`Валовая маржа${m.grossMarginPct !== null ? ` · ${m.grossMarginPct}%` : ''}`} d={{ value: pctDelta(m.grossMarginMinor, p?.grossMarginMinor) }} />
          <Kpi v={m.operatingProfitMinor === null ? '—' : `${tenge(m.operatingProfitMinor)} ₸`} l="Операционная прибыль" d={{ value: pctDelta(m.operatingProfitMinor, p?.operatingProfitMinor) }} onClick={() => setDrill({ metric: 'opex', title: 'Операционные расходы' })} />
        </>}
      </div>}
      {fin && state.data && <div className="grid g4" style={{ marginBottom: 12 }}>
        <Kpi v={`${tenge(state.data.receivableForDeliveredMinor)} ₸`} l="Долг за оказанные услуги (сейчас)" onClick={() => setDrill({ metric: 'receivable', title: 'Долги за оказанные занятия' })} />
        <Kpi v={`${tenge(state.data.prepaymentsMinor)} ₸`} l="Предоплаты (обязательства оказать)" onClick={() => setDrill({ metric: 'prepayments', title: 'Предоплаты' })} />
        <Kpi v={`${tenge(state.data.specialistPayableMinor)} ₸`} l="К выплате специалистам" />
        <Kpi v={`${tenge(state.data.futureSpecialistObligationsMinor)} ₸`} l="Будущие выплаты по расписанию" />
      </div>}
      <div className="grid g2">
        {fin && <Card title="Выручка и поступления" actions={<Seg items={[['month', 'Месяцы'], ['week', 'Недели']]} value={grain} onChange={setGrain} />}>
          {!ts.data ? <Loading /> : <LineChart labels={ts.data.map((x: any) => x.bucket.slice(grain === 'month' ? 0 : 5, grain === 'month' ? 7 : 10))} format={short}
            series={[{ name: 'Выручка (оказано)', values: ts.data.map((x: any) => x.earnedMinor) }, { name: 'Поступления', values: ts.data.map((x: any) => x.cashInMinor) }]} />}</Card>}
        {fin && <Card title="Расходы и прибыль">{!ts.data ? <Loading /> : <LineChart bars labels={ts.data.map((x: any) => x.bucket.slice(grain === 'month' ? 0 : 5, grain === 'month' ? 7 : 10))} format={short}
          series={[{ name: 'Прямые расходы', values: ts.data.map((x: any) => x.directCostMinor), color: '#c8a45c' }, { name: 'Опер. расходы', values: ts.data.map((x: any) => x.opexMinor), color: '#7fa64a' }, { name: 'Прибыль', values: ts.data.map((x: any) => x.operatingProfitMinor), color: '#1f3b00' }]} />}</Card>}
      </div>
      <div className="grid g2">
        <Card title="Требует решения владельца">{!desk.data ? <Loading /> : !desk.data.decisions.length ? <Empty text="Нет ожидающих решений" icon="check" /> :
          desk.data.decisions.map((x: any) => <div key={x.kind + x.id} className="list-item"><Icon n="alert" /><span style={{ flex: 1 }}>{x.label}</span><a href={x.kind === 'period_close' ? '#/finance/periods' : x.kind === 'unit_result' ? '#/units' : '#/partners'}>Открыть →</a></div>)}</Card>
        <Card title="Рейтинг операционных проблем">{!desk.data ? <Loading /> : !desk.data.problems.length ? <Empty text="Проблем не обнаружено" icon="check" /> :
          desk.data.problems.map((x: any) => <div key={x.key} className="list-item"><Badge kind={x.score >= 10 ? 'bad' : 'warn'}>{x.n}</Badge><span style={{ flex: 1 }}>{x.label}</span><a href={'#' + x.link}>Разобрать →</a></div>)}</Card>
      </div>
      {fin && <Forecast />}
    </>}

    {tab === 'sales' && d.data && <>
      <div className="grid g4" style={{ marginBottom: 12 }}>
        <Kpi v={d.data.conversions.cohort.leads} l="Заявок за период" />
        <Kpi v={`${d.data.conversions.cohort.toConsultationPct ?? '—'}%`} l="Когорта → консультация" hint={d.data.conversions.cohort.note} />
        <Kpi v={`${d.data.conversions.cohort.toPaidCoursePct ?? '—'}%`} l="Когорта → оплаченный курс" hint={d.data.conversions.cohort.note} />
        <Kpi v={d.data.conversions.flow.newPayingPatients} l="Новые платящие (поток)" hint={d.data.conversions.flow.note} onClick={fin ? () => setDrill({ metric: 'new_paying', title: 'Новые платящие пациенты' }) : undefined} />
      </div>
      {d.data.unitEconomics && <div className="grid g4" style={{ marginBottom: 12 }}>
        <Kpi v={kzt(d.data.unitEconomics.cac.cacMinor)} l="CAC (blended)" />
        <Kpi v={kzt(d.data.unitEconomics.ltv.revenueLtvMinor)} l="Revenue LTV" hint={d.data.unitEconomics.ltv.note} />
        <Kpi v={kzt(d.data.unitEconomics.ltv.contributionLtvMinor)} l="Contribution LTV" />
        <Kpi v={d.data.unitEconomics.ltvToCac ?? 'мало данных'} l="LTV/CAC (по вкладу)" hint={d.data.unitEconomics.note} />
      </div>}
      <div className="grid g2">
        <Card title="Воронка (сейчас)"><Funnel rows={d.data.funnel} /></Card>
        <Card title="Эффективность каналов">{d.data.unitEconomics ? <DataTable search={false} rows={d.data.unitEconomics.cacBySource} cols={[{ key: 'source', label: 'Источник' }, { key: 'spend_minor', label: 'Расход', num: true, render: (r: any) => kzt(r.spend_minor) }, { key: 'new_paying', label: 'Новые платящие', num: true }, { key: 'cac_minor', label: 'CAC', num: true, render: (r: any) => kzt(r.cac_minor) }]} /> :
          <DataTable search={false} rows={d.data.bySource} cols={[{ key: 'source', label: 'Источник' }, { key: 'leads', label: 'Заявки', num: true }, { key: 'converted', label: 'С курсом', num: true }]} />}</Card>
      </div>
      {fin && <><CourseMix qs={qs} /><Cohorts qs={qs} /></>}
    </>}

    {tab === 'ops' && d.data && <>
      <div className="grid g4" style={{ marginBottom: 12 }}>
        <Kpi v={d.data.operations.active_patients} l="Активные пациенты" /><Kpi v={d.data.operations.active_courses} l="Активные курсы" />
        <Kpi v={`${d.data.capacity.used}/${d.data.capacity.capacity}`} l={`Курсов в работе · свободно ${d.data.capacity.free}`} /><Kpi v={d.data.operations.open_incidents} l="Открытые инциденты" onClick={() => (location.hash = '/quality')} />
      </div>
      <Utilization f={f} />
      <Card title="Загрузка по специалистам (курсы)"><DataTable search={false} rows={d.data.specialistLoad} cols={[{ key: 'full_name', label: 'Специалист' }, { key: 'active', label: 'Курсы', render: (r: any) => <div className="row"><div style={{ width: 120 }}><ProgressBar value={r.active} max={r.max_active_courses} /></div>{r.active}/{r.max_active_courses}</div> }, { key: 'sessions_done', label: 'Занятий за период', num: true }]} /></Card>
      <RepeatAnalytics />
    </>}

    {tab === 'network' && <Network qs={qs} fin={fin} />}

    <Drawer open={!!drill} onClose={() => setDrill(null)} title={drill?.title}>{drill && <DrillTable metric={drill.metric} qs={qs} />}</Drawer>
  </>;
}

function Funnel({ rows }: { rows: any[] }) {
  const shown = rows.filter((r) => r.n > 0); const max = Math.max(1, ...shown.map((r) => r.n));
  if (!shown.length) return <Empty text="Заявок пока нет" />;
  return <div className="stack">{shown.map((r) => <div key={r.code} className="row" style={{ cursor: 'pointer' }} onClick={() => (location.hash = '/crm')}><span style={{ width: 190 }} className="small">{r.name}</span><div style={{ flex: 1 }}><ProgressBar value={r.n} max={max} /></div><b className="num" style={{ width: 30, textAlign: 'right' }}>{r.n}</b></div>)}</div>;
}

function DrillTable({ metric, qs }: { metric: string; qs: string }) {
  const { data, error } = useLoad(() => api.get(`/analytics/drill?metric=${metric}&${qs}`), [metric, qs]);
  if (error) return <ErrorBox msg={error} />;
  const keys = data?.[0] ? Object.keys(data[0]) : [];
  const label: Record<string, string> = { date: 'Дата', patient: 'Пациент', specialist: 'Специалист', product: 'Продукт', amount_minor: 'Сумма', cost_minor: 'Расход', kind: 'Тип', status: 'Статус', due_minor: 'К оплате', delivered_minor: 'Оказано', paid_minor: 'Оплачено', category: 'Категория', description: 'Описание', source: 'Источник' };
  return <>
    {data && <p className="small muted">Записей: {data.length}. Итого: {kzt(data.reduce((s: number, r: any) => s + (r.amount_minor ?? 0), 0))}</p>}
    <DataTable rows={data} pageSize={50} cols={keys.map((k) => ({ key: k, label: label[k] ?? k, num: k.endsWith('_minor'), render: k.endsWith('_minor') ? (r: any) => kzt(r[k]) : k === 'date' ? (r: any) => String(r[k]).slice(0, 10) : undefined }))} />
  </>;
}

function Forecast() {
  const { data } = useLoad(() => api.get('/analytics/cashflow-forecast?weeks=8'));
  if (!data) return <Card title="Прогноз Cash Flow"><Loading /></Card>;
  return <Card title="Прогноз Cash Flow (8 недель, консервативно)">
    <LineChart labels={data.weeks.map((w: any) => w.week.slice(5))} format={short} series={[{ name: 'Поступления', values: data.weeks.map((w: any) => w.inflowMinor) }, { name: 'Выплаты', values: data.weeks.map((w: any) => w.outflowMinor), color: '#c8a45c' }, { name: 'Накопленный итог', values: data.weeks.map((w: any) => w.cumulativeMinor), color: '#22578f', dashed: true }]} />
    <details><summary className="small muted">Допущения прогноза</summary><ul className="small">{data.assumptions.map((a: string) => <li key={a}>{a}</li>)}</ul></details>
  </Card>;
}

function CourseMix({ qs }: { qs: string }) {
  const { data } = useLoad(() => api.get(`/analytics/course-mix?${qs}`), [qs]);
  if (!data) return null;
  const R = ({ t, x }: any) => <div className="kpi"><div className="l">{t}</div><div className="v">{kzt(x.earnedMinor)}</div><div className="small">маржа {kzt(x.marginMinor)} · {x.marginPct ?? '—'}% · курсов {x.courses}</div></div>;
  return <Card title="Первичные и повторные курсы"><div className="grid g2"><R t="Первичные" x={data.primary} /><R t="Повторные" x={data.repeat} /></div></Card>;
}

function Cohorts({ qs }: { qs: string }) {
  const { data } = useLoad(() => api.get(`/analytics/cohorts?${qs}`), [qs]);
  if (!data) return null;
  const maxM = Math.max(0, ...data.flatMap((c: any) => Object.keys(c.revenueByMonthMinor).map(Number)));
  return <Card title="Когорты по месяцу первой оплаты">{!data.length ? <Empty text="Нет оплативших пациентов в периоде" /> :
    <div className="table-wrap"><table><thead><tr><th>Когорта</th><th className="num">Пациентов</th><th className="num">Повторные, %</th>{Array.from({ length: maxM + 1 }, (_, i) => <th key={i} className="num">М{i}</th>)}</tr></thead>
      <tbody>{data.map((c: any) => <tr key={c.cohort}><td>{c.cohort}</td><td className="num">{c.patients}</td><td className="num">{c.repeatRatePct ?? '—'}</td>{Array.from({ length: maxM + 1 }, (_, i) => <td key={i} className="num">{c.revenueByMonthMinor[i] ? short(c.revenueByMonthMinor[i]) : ''}</td>)}</tr>)}</tbody></table></div>}
    <p className="small muted">Выручка по оказанным занятиям по месяцам «жизни» когорты (М0 — месяц первой оплаты).</p></Card>;
}

function Utilization({ f }: { f: { from: string; to: string } }) {
  const { data } = useLoad(() => api.get(`/dispatch/utilization?from=${f.from}&to=${f.to}`).catch(() => null), [f.from, f.to]);
  if (!data) return null;
  return <Card title="Загрузка специалистов по времени">
    <DataTable search={false} rows={data} cols={[{ key: 'name', label: 'Специалист' }, { key: 'utilizationPct', label: 'Загрузка', render: (r: any) => <div className="row"><div style={{ width: 140 }}><ProgressBar value={r.utilizationPct ?? 0} max={100} kind={(r.utilizationPct ?? 0) > 90 ? 'bad' : (r.utilizationPct ?? 0) > 75 ? 'warn' : ''} /></div>{r.utilizationPct ?? '—'}%</div> },
      { key: 'bookedMinutes', label: 'Занятия, ч', num: true, render: (r: any) => (r.bookedMinutes / 60).toFixed(1) }, { key: 'travelMinutes', label: 'Дорога, ч', num: true, render: (r: any) => (r.travelMinutes / 60).toFixed(1) }, { key: 'availableMinutes', label: 'Доступно, ч', num: true, render: (r: any) => (r.availableMinutes / 60).toFixed(0) }]} />
    <p className="small muted">Загрузка = (занятия + дорога) ÷ рабочие часы за вычетом отпусков. Дорога — по матрице районов.</p></Card>;
}

function RepeatAnalytics() {
  const { data } = useLoad(() => api.get('/retention/analytics').catch(() => null));
  if (!data) return null;
  const R: Record<string, string> = { price: 'Цена', result_achieved: 'Результат достигнут', health: 'Здоровье', hospitalization: 'Госпитализация', moved: 'Переезд', dissatisfied: 'Неудовлетворённость', schedule: 'Расписание', other: 'Другое' };
  return <Card title="Повторные курсы и причины непродления"><div className="grid g3">
    <Kpi v={`${data.renewalRatePct ?? '—'}%`} l="Продление после рекомендации" /><Kpi v={data.recommendedNextCourse.recommended} l="Рекомендовано следующих курсов" /><Kpi v={data.returnsAfterBreak} l="Возвраты после перерыва" hint={data.note} />
  </div>{data.nonRenewalReasons.length > 0 && <><h3>Причины непродления</h3>{data.nonRenewalReasons.map((r: any) => <div key={r.reason} className="row small"><span style={{ width: 200 }}>{R[r.reason]}</span><b>{r.n}</b></div>)}</>}</Card>;
}

function Network({ qs, fin }: { qs: string; fin: boolean }) {
  const params = new URLSearchParams(qs);
  const partners = useLoad(() => api.get(`/connect/analytics?from=${params.get('from')}&to=${params.get('to')}`).catch(() => null), [qs]);
  const units = useLoad(() => (fin ? api.get(`/analytics/profit-centers?${qs}`) : Promise.resolve(null)), [qs]);
  return <>
    {units.data && <Card title="Состояние подразделений (ЦФО)"><DataTable search={false} rows={units.data.centers} cols={[{ key: 'name', label: 'Подразделение', render: (r: any) => r.profitCenter.name }, { key: 'earnedRevenueMinor', label: 'Выручка', num: true, render: (r: any) => kzt(r.earnedRevenueMinor) }, { key: 'grossMarginMinor', label: 'Валовая маржа', num: true, render: (r: any) => kzt(r.grossMarginMinor) }, { key: 'allocatedSharedCostMinor', label: 'Доля общих расходов', num: true, render: (r: any) => kzt(r.allocatedSharedCostMinor) }, { key: 'profitAfterAllocationMinor', label: 'Результат', num: true, render: (r: any) => <b>{kzt(r.profitAfterAllocationMinor)}</b> }]} /><p className="small muted">Общие расходы распределены: {units.data.allocationBasis}.</p></Card>}
    <Card title="Эффективность партнёрской сети">{partners.data === null ? <Empty text="Нет доступа к партнёрской аналитике" /> :
      <DataTable rows={partners.data} cols={[{ key: 'name', label: 'Партнёр' }, { key: 'category', label: 'Категория' }, { key: 'referrals', label: 'Направлений', num: true }, { key: 'consulted', label: 'Консультаций', num: true }, { key: 'paying_patients', label: 'Оплатили', num: true }, { key: 'delivered_revenue_minor', label: 'Выручка', num: true, render: (r: any) => kzt(r.delivered_revenue_minor) }, { key: 'channel_cost_minor', label: 'Затраты на канал', num: true, render: (r: any) => kzt(r.channel_cost_minor) }]} onRow={(r: any) => (location.hash = `/partners/${r.id}`)} />}</Card>
  </>;
}

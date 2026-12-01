import { useState } from 'react';
import { api, kzt, Me } from '../api';
import { useLoad } from '../hooks';

const K = ({ v, l, hint }: { v: any; l: string; hint?: string }) => <div className="kpi" title={hint}><div className="v">{v ?? '—'}</div><div className="l">{l}</div></div>;
const pct = (x: number | null | undefined) => (x == null ? '—' : `${x}%`);

export function Dashboard({ me }: { me: Me }) {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10));
  const [to, setTo] = useState(new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10));
  const { data: d, error } = useLoad(() => api.get(`/admin/dashboard?from=${from}&to=${to}`), [from, to]);
  if (error) return <div className="err">{error}</div>;
  if (!d) return <div className="muted">Загрузка…</div>;
  const f = d.finance, u = d.unitEconomics, o = d.operations;
  return (
    <>
      <div className="row"><h1>Панель управления</h1><span className="spacer" />
        <label className="row" style={{ margin: 0 }}>Период <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 150 }} /> — <input type="date" value={to} max={undefined} onChange={(e) => setTo(e.target.value)} style={{ width: 150 }} /></label></div>
      <p className="muted small">Все показатели рассчитываются из первичных записей системы за период {from} — {to}. Сегодня {today}.</p>
      {f && (
        <>
          <h2>Финансы (управленческий учёт)</h2>
          <div className="grid g4" style={{ marginBottom: 14 }}>
            <K v={kzt(f.earnedRevenueMinor)} l="Выручка (оказанные услуги)" hint="Цена курса ÷ число занятий × проведённые занятия + проведённые консультации" />
            <K v={kzt(f.cashInMinor)} l="Фактические поступления" />
            <K v={kzt(f.invoicedMinor)} l="Выставлено счетов" />
            <K v={kzt(f.receivablesMinor)} l="Дебиторская задолженность" />
            <K v={kzt(f.directCostMinor)} l="Прямые расходы (выплаты специалистам)" />
            <K v={`${kzt(f.grossMarginMinor)} · ${pct(f.grossMarginPct)}`} l="Валовая маржа" />
            <K v={kzt(f.operatingExpensesMinor)} l="Операционные расходы" />
            <K v={kzt(f.operatingProfitMinor)} l="Операционная прибыль" />
          </div>
          <div className="grid g4" style={{ marginBottom: 14 }}>
            <K v={kzt(u.cacMinor)} l="CAC" hint={u.note} /><K v={kzt(u.ltvMinor)} l="LTV (по выручке)" hint={u.note} />
            <K v={u.ltvToCac ?? '—'} l="LTV / CAC" /><K v={u.newPayingPatients} l="Новые платящие пациенты" />
          </div>
        </>
      )}
      <h2>Операции</h2>
      <div className="grid g4" style={{ marginBottom: 14 }}>
        <K v={o.new_leads} l="Новые заявки" /><K v={pct(o.conversion_to_consultation_pct)} l="Конверсия в консультацию" />
        <K v={pct(o.conversion_to_course_pct)} l="Конверсия в курс" /><K v={o.repeat_courses} l="Повторные курсы (всего)" />
        <K v={o.active_patients} l="Активные пациенты" /><K v={o.active_courses} l="Активные курсы" />
        <K v={`${d.capacity.used}/${d.capacity.capacity}`} l={`Загрузка специалистов · свободно ${d.capacity.free}`} />
        <K v={o.assignments_open} l="Открытые назначения" />
        <K v={o.overdue_tasks} l="Просроченные задачи" /><K v={o.open_incidents} l="Открытые инциденты" />
        <K v={o.reports_pending_confirmation} l="Отчёты ждут подтверждения" />
        <K v={`${d.quality.goals_achieved}/${d.quality.goals_total}`} l="Цели достигнуты (клин. качество)" />
      </div>
      <div className="grid g2">
        <div className="card"><h2>Воронка</h2>
          <table><tbody>{d.funnel.filter((x: any) => x.n > 0).map((x: any) => <tr key={x.code} className="click" onClick={() => (location.hash = '/crm')}><td>{x.name}</td><td className="num">{x.n}</td></tr>)}</tbody></table>
          {!d.funnel.some((x: any) => x.n > 0) && <p className="muted">Пока нет заявок.</p>}
        </div>
        <div className="card"><h2>Каналы привлечения</h2>
          <table><thead><tr><th>Источник</th><th className="num">Заявки</th><th className="num">Курсы</th><th className="num">Стоимость курсов</th></tr></thead>
            <tbody>{d.bySource.map((x: any) => <tr key={x.source}><td>{x.source}</td><td className="num">{x.leads}</td><td className="num">{x.courses}</td><td className="num">{kzt(x.course_value_minor)}</td></tr>)}</tbody></table>
        </div>
      </div>
      <div className="card"><h2>Загрузка специалистов</h2>
        <table><thead><tr><th>Специалист</th><th>Активные курсы</th><th className="num">Занятий за период</th></tr></thead>
          <tbody>{d.specialistLoad.map((x: any) => <tr key={x.full_name}><td>{x.full_name}</td><td><div className="row"><div className="bar" style={{ width: 120 }}><i style={{ width: `${Math.min(100, (x.active / x.max_active_courses) * 100)}%` }} /></div>{x.active}/{x.max_active_courses}</div></td><td className="num">{x.sessions_done}</td></tr>)}</tbody></table>
      </div>
      {!me.permissions.includes('finance.read') && <p className="muted small">Финансовые показатели скрыты: нет права finance.read.</p>}
    </>
  );
}

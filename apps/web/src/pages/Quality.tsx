import { useState } from 'react';
import { addDays, api, d, dt, errText, iso } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, DataTable, Empty, ErrorBox, Icon, Kpi, Loading, Tabs, useUi } from '../ui/kit';

/** TURA Quality — clinical control queue and transparent specialist indicators (no composite score). */
export function Quality() {
  const [tab, setTab] = useState<'queue' | 'specialists'>('queue');
  return <>
    <div className="page-head"><h1>Качество</h1></div>
    <Tabs tabs={[['queue', 'Клинический контроль'], ['specialists', 'Показатели специалистов']]} value={tab} onChange={setTab} />
    {tab === 'queue' ? <Queue /> : <Specialists />}
  </>;
}

function Queue() {
  const r = useLoad(() => api.get('/quality/overview'));
  const ui = useUi();
  if (r.error) return <ErrorBox msg={r.error} retry={r.reload} />;
  if (!r.data) return <Loading rows={8} />;
  const x = r.data;
  const answer = async (s: any) => { const a = await ui.ask(`Ответ: ${s.specialist}${s.patient ? ` · ${s.patient}` : ''}`, { placeholder: 'Рекомендация специалисту', required: true, confirmText: 'Ответить' }); if (a) { try { await api.post(`/quality/supervision/${s.id}/answer`, { answer: a }); ui.toast('Ответ отправлен', 'ok'); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } } };
  const verify = async (c: any) => { const until = await ui.ask(`Подтвердить: ${c.name} — ${c.specialist}`, { placeholder: 'Срок действия (ГГГГ-ММ-ДД), необязательно', confirmText: 'Подтвердить' }); if (until === null) return; try { await api.post(`/specialists/${c.specialist_id}/competencies/verify`, { code: c.competency_code, validUntil: /^\d{4}-\d{2}-\d{2}$/.test(until) ? until : undefined }); ui.toast('Компетенция подтверждена', 'ok'); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } };
  return <>
    <div className="grid g4">
      <Kpi l="Отчёты ждут подтверждения" v={x.reportsAwaitingConfirmation.length} />
      <Kpi l="Отчёт не сдан > 24 ч" v={x.reportsOverdue24h.length} />
      <Kpi l="Открытые инциденты" v={x.openIncidents.length} />
      <Kpi l="Запросы супервизии" v={x.supervisionRequests.length} />
    </div>
    <div className="grid g2">
      <Card title="Отчёты на подтверждение" actions={<a className="btn sm" href="#/marketplace">Открыть очередь</a>}>{!x.reportsAwaitingConfirmation.length ? <Empty text="Очередь пуста" icon="check" /> : x.reportsAwaitingConfirmation.slice(0, 10).map((s: any) => <div key={s.id} className="list-item"><div style={{ flex: 1 }}>{s.patient} · #{s.seq}<div className="small muted">{dt(s.scheduled_start)} · {s.specialist}</div></div>{s.safety_alert && <Badge kind="bad">сигнал безопасности</Badge>}{s.adverse_event && <Badge kind="bad">НЯ</Badge>}</div>)}</Card>
      <Card title="Инциденты">{!x.openIncidents.length ? <Empty text="Открытых инцидентов нет" icon="shield" /> : x.openIncidents.map((i: any) => <div key={i.id} className="list-item"><Badge kind={['critical', 'high'].includes(i.severity) ? 'bad' : 'warn'}>{i.severity}</Badge><div style={{ flex: 1 }}>{i.patient}<div className="small muted">{i.description?.slice(0, 120)}</div></div><span className="small muted">{d(i.created_at)}</span></div>)}</Card>
      <Card title="Супервизия">{!x.supervisionRequests.length ? <Empty text="Нет открытых запросов" /> : x.supervisionRequests.map((s: any) => <div key={s.id} className="list-item"><div style={{ flex: 1 }}><b>{s.specialist}</b>{s.patient ? ` · ${s.patient}` : ''}{s.urgency === 'urgent' && <> <Badge kind="bad">срочно</Badge></>}<div className="small">{s.question}</div></div><button className="sm" onClick={() => answer(s)}>Ответить</button></div>)}</Card>
      <Card title="Компетенции на подтверждение">{!x.competencyRequests.length ? <Empty text="Нет запросов" /> : x.competencyRequests.map((c: any) => <div key={c.specialist_id + c.competency_code} className="list-item"><div style={{ flex: 1 }}>{c.specialist}<div className="small muted">{c.name}{c.requested_at ? ` · запрошено ${d(c.requested_at)}` : ''}</div></div><button className="sm" onClick={() => verify(c)}>Подтвердить</button></div>)}</Card>
      <Card title="Нет переоценки в конце курса">{!x.overdueReassessments.length ? <Empty text="Нет" /> : x.overdueReassessments.map((c: any) => <div key={c.course_id} className="list-item">{c.patient}<span className="spacer" /><span className="small">{c.done}/{c.sessions_planned}</span></div>)}</Card>
      <Card title="Нет исходной оценки">{!x.missingBaseline.length ? <Empty text="Нет" /> : x.missingBaseline.map((c: any) => <div key={c.course_id} className="list-item">{c.patient}</div>)}</Card>
      <Card title="Пациенты высокого риска">{!x.highRiskPatients.length ? <Empty text="Нет" /> : x.highRiskPatients.map((p: any) => <a key={p.id} className="list-item" href={`#/patients/${p.id}`}><Badge kind="bad">риск {p.risk_level}</Badge><div style={{ flex: 1 }}>{p.full_name}<div className="small muted">{p.red_flags ?? ''}</div></div></a>)}</Card>
      <Card title="Аудит документации (риск ≥2 без АД)">{!x.documentationGaps.length ? <Empty text="Пробелов нет" icon="check" /> : x.documentationGaps.slice(0, 15).map((s: any) => <div key={s.id} className="small">{dt(s.scheduled_start)} · {s.patient} — {s.specialist}</div>)}</Card>
      <Card title="Цели с просроченным пересмотром">{!x.goalsPastReview.length ? <Empty text="Нет" /> : x.goalsPastReview.map((g: any) => <div key={g.id} className="small">{g.patient}: {g.text} <span className="muted">(до {d(g.review_date)})</span></div>)}</Card>
      <Card title="Низкие оценки семей (≤2)">{!x.complaints.length ? <Empty text="Нет" /> : x.complaints.map((f: any) => <div key={f.id} className="small" style={{ marginBottom: 4 }}><b>{f.patient}</b> · {f.rating}★ · {d(f.created_at)}<div>{f.text}</div></div>)}</Card>
    </div>
  </>;
}

function Rate({ r }: { r: { numerator: number; denominator: number; pct: number | null; sufficient: boolean } }) {
  if (!r.denominator) return <span className="muted">—</span>;
  return <span title={`${r.numerator} из ${r.denominator}`}>{r.pct}% <span className="small muted">({r.numerator}/{r.denominator})</span>{!r.sufficient && <> <Badge>мало данных</Badge></>}</span>;
}

function Specialists() {
  const [from, setFrom] = useState(addDays(iso(new Date()), -90)); const [to, setTo] = useState(iso(new Date()));
  const r = useLoad(() => api.get(`/quality/specialists?from=${from}&to=${to}`), [from, to]);
  return <>
    <div className="filters"><label className="row">С <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label className="row">по <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label></div>
    {r.error ? <ErrorBox msg={r.error} /> : <Card>
      <DataTable loading={!r.data} rows={r.data?.specialists ?? []} cols={[
        { key: 'name', label: 'Специалист', render: (x) => <><b>{x.name}</b><div className="small muted">TURA {x.level}{!x.dataSufficient && ' · недостаточно данных'}</div></> },
        { key: 'sessionsDelivered', label: 'Занятий', num: true },
        { key: 'rep', label: 'Отчёт ≤24 ч', value: (x) => x.documentation.reportedWithin24h.pct, render: (x) => <Rate r={x.documentation.reportedWithin24h} /> },
        { key: 'vit', label: 'АД у пациентов риска', value: (x) => x.documentation.vitalsForRiskPatients.pct, render: (x) => <Rate r={x.documentation.vitalsForRiskPatients} /> },
        { key: 'start', label: 'Начало вовремя', value: (x) => x.schedule.startedOnTime.pct, render: (x) => <Rate r={x.schedule.startedOnTime} /> },
        { key: 'canc', label: 'Отмен по инициативе', num: true, value: (x) => x.schedule.cancellationsBySpecialist, render: (x) => x.schedule.cancellationsBySpecialist },
        { key: 'saf', label: 'Инциденты / сигналы', value: (x) => x.safety.incidents, render: (x) => <>{x.safety.incidents} / {x.safety.safetyAlerts}{!x.safety.sufficient && <> <Badge>мало данных</Badge></>}</> },
        { key: 'fb', label: 'Отзывы семей', value: (x) => x.feedback.average, render: (x) => x.feedback.n ? <>{x.feedback.average}★ <span className="small muted">(n={x.feedback.n})</span>{!x.feedback.sufficient && <> <Badge>мало данных</Badge></>}</> : '—' },
        { key: 'risk', label: 'Средний риск', num: true, value: (x) => x.complexity.averageRisk, render: (x) => x.complexity.averageRisk.toFixed(2) },
        { key: 'goals', label: 'Цели достигнуты', value: (x) => x.outcomes.goalsAchieved.pct, render: (x) => <Rate r={x.outcomes.goalsAchieved} /> },
      ]} />
      <div className="alert info" style={{ marginTop: 12 }}><Icon n="help" /><div className="small">{r.data?.method} Минимум наблюдений: {r.data?.minObservations}. Число инцидентов само по себе не оценка — сообщение об инциденте признак добросовестности. Сравнивайте с учётом сложности пациентов (средний риск).</div></div>
    </Card>}
  </>;
}

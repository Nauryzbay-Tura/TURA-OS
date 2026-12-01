import { useState } from 'react';
import { api, can, d, errText, Me } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, Empty, ErrorBox, Kpi, Loading, Tabs, useUi } from '../ui/kit';

/** TURA Retention — end-of-course signals → tasks; renewal only by clinical decision with patient's agreement. */
const ORDER = ['three_left', 'one_left', 'no_reassessment', 'awaiting_clinical_decision', 'next_course_recommended', 'awaiting_feedback', 'self_program', 'completed'];
const REASONS: [string, string][] = [['price', 'Цена'], ['result_achieved', 'Результат достигнут'], ['health', 'Состояние здоровья'], ['hospitalization', 'Госпитализация'], ['moved', 'Переезд'], ['dissatisfied', 'Недоволен'], ['schedule', 'Расписание'], ['other', 'Другое']];
const DECISIONS: [string, string][] = [['next_course_recommended', 'Рекомендован следующий курс'], ['self_program', 'Самостоятельная программа'], ['goals_achieved', 'Цели достигнуты'], ['paused', 'Пауза'], ['declined', 'Отказ'], ['referred_elsewhere', 'Направлен в другое учреждение']];

export function Retention({ me }: { me: Me }) {
  const [tab, setTab] = useState<'board' | 'analytics'>('board');
  return <>
    <div className="page-head"><h1>Удержание</h1></div>
    <Tabs tabs={[['board', 'Доска'], ['analytics', 'Аналитика']]} value={tab} onChange={setTab} />
    {tab === 'board' ? <Board me={me} /> : <Analytics />}
  </>;
}

function Board({ me }: { me: Me }) {
  const r = useLoad(() => api.get('/retention/board'));
  const ui = useUi();
  const [dec, setDec] = useState<any>(null);
  if (r.error) return <ErrorBox msg={r.error} retry={r.reload} />;
  if (!r.data) return <Loading rows={6} />;
  const kinds = ORDER.filter((k) => r.data.groups[k]?.length);
  const doctor = can(me, 'clinical.sign');
  return <>
    {!kinds.length && <Card><Empty text="Открытых сигналов нет" icon="check" /></Card>}
    <div className="grid g3">{kinds.map((k) => <Card key={k} title={r.data.labels[k]} actions={<Badge>{r.data.groups[k].length}</Badge>}>
      {r.data.groups[k].map((f: any) => <div key={f.id} className="list-item" style={{ alignItems: 'flex-start' }}><div style={{ flex: 1 }}><a href={`#/patients/${f.patient_id}`}><b>{f.patient_name}</b></a><div className="small muted">проведено {f.sessions_done} · с {d(f.created_at)}{f.assignee_name ? ` · ${f.assignee_name}` : ''}</div></div>
        <div className="stack" style={{ gap: 4 }}>{doctor && ['awaiting_clinical_decision', 'one_left', 'no_reassessment'].includes(k) && <button className="sm primary" onClick={() => setDec({ courseId: f.course_id, patient: f.patient_name, decision: 'next_course_recommended', reason: '', agreed: false, note: '' })}>Решение</button>}
          <button className="sm" onClick={async () => { try { await api.post(`/retention/flags/${f.id}/resolve`); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Готово</button></div></div>)}
    </Card>)}</div>
    {dec && <><div className="scrim" onClick={() => setDec(null)} /><div className="modal" role="dialog" aria-modal="true"><h2>Клиническое решение · {dec.patient}</h2>
      <label>Решение<select value={dec.decision} onChange={(e) => setDec({ ...dec, decision: e.target.value })}>{DECISIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {!['next_course_recommended', 'self_program'].includes(dec.decision) && <label>Причина непродления<select value={dec.reason} onChange={(e) => setDec({ ...dec, reason: e.target.value })}><option value="">—</option>{REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>}
      {dec.decision === 'next_course_recommended' && <label className="row"><input type="checkbox" style={{ width: 18, minHeight: 18 }} checked={dec.agreed} onChange={(e) => setDec({ ...dec, agreed: e.target.checked })} />Пациент / семья согласны на следующий курс</label>}
      <label>Комментарий по целям<textarea value={dec.note} onChange={(e) => setDec({ ...dec, note: e.target.value })} /></label>
      <p className="small muted">Требуется подписанная функциональная переоценка. Новый курс создаётся только после согласия пациента.</p>
      <div className="row" style={{ justifyContent: 'flex-end' }}><button onClick={() => setDec(null)}>Отмена</button><button className="primary" onClick={async () => { try { await api.post(`/retention/courses/${dec.courseId}/decision`, { decision: dec.decision, nonRenewalReason: dec.reason || undefined, patientAgreed: dec.decision === 'next_course_recommended' ? dec.agreed : undefined, goalsNote: dec.note || undefined }); ui.toast('Решение сохранено', 'ok'); setDec(null); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сохранить</button></div>
    </div></>}
  </>;
}

function Analytics() {
  const r = useLoad(() => api.get('/retention/analytics'));
  if (r.error) return <ErrorBox msg={r.error} />;
  if (!r.data) return <Loading />;
  const x = r.data;
  const dl = Object.fromEntries(DECISIONS), rl = Object.fromEntries(REASONS);
  return <>
    <div className="grid g4">
      <Kpi l="Рекомендован следующий курс" v={x.recommendedNextCourse.recommended} />
      <Kpi l="Продлили после рекомендации" v={x.renewalRatePct == null ? '—' : `${x.renewalRatePct}%`} hint={`${x.recommendedNextCourse.renewed} из ${x.recommendedNextCourse.recommended}`} />
      <Kpi l="Отказались после рекомендации" v={x.recommendedNextCourse.patient_declined} />
      <Kpi l="Возвраты после перерыва" v={x.returnsAfterBreak} hint={x.note} />
    </div>
    <div className="grid g2">
      <Card title="Решения по итогам курсов">{!x.decisions.length ? <Empty text="Решений пока нет" /> : x.decisions.map((r: any) => <div key={r.decision} className="row"><span style={{ flex: 1 }}>{dl[r.decision] ?? r.decision}</span><b>{r.n}</b></div>)}</Card>
      <Card title="Причины непродления">{!x.nonRenewalReasons.length ? <Empty text="Нет данных" /> : x.nonRenewalReasons.map((r: any) => <div key={r.reason} className="row"><span style={{ flex: 1 }}>{rl[r.reason] ?? r.reason}</span><b>{r.n}</b></div>)}</Card>
    </div>
  </>;
}

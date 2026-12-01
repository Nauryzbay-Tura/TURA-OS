import { useState } from 'react';
import { api, d, errText, kzt, Me } from '../api';
import { useLoad } from '../hooks';
import { useUi } from '../ui/kit';

const STATUS: Record<string, string> = { created: 'Создано', clinically_reviewed: 'Клинически проверено', offered: 'Предложено', accepted: 'Принято — ждёт подтверждения', assigned: 'Назначено', active: 'Активно', suspended: 'Приостановлено', replacement_needed: 'Требуется замена', completed: 'Завершено', cancelled: 'Отменено' };

export function Marketplace({ me, openId }: { me: Me; openId?: string }) {
  const can = (x: string) => me.permissions.includes(x);
  const { data, error } = useLoad(() => (can('assignment.manage') || can('assignment.confirm') ? api.get('/assignments') : Promise.resolve([])), [openId]);
  const { data: pending, reload: reloadPending } = useLoad(() => (can('session.confirm') ? api.get('/sessions/pending-confirmation') : Promise.resolve([])));
  return (<>
    <h1>Закрытый маркетплейс</h1>{error && <div className="alert err" role="alert">{error}</div>}
    {openId && <AssignmentView id={openId} me={me} />}
    <div className="card"><h2>Назначения</h2>
      <table><thead><tr><th>Пациент</th><th>Тип</th><th>Риск</th><th>Район</th><th>Старт</th><th className="num">Выплата/занятие</th><th>Специалист</th><th>Статус</th></tr></thead><tbody>
        {(data ?? []).map((a: any) => <tr key={a.id} className="click" onClick={() => (location.hash = `/marketplace/${a.id}`)}><td>{a.patient_name}</td><td>{a.rehab_type}</td><td>{a.risk_level}</td><td>{a.district}</td><td>{d(a.start_date)}</td><td className="num">{kzt(a.payout_per_session_minor)}</td><td>{a.specialist_name ?? '—'}</td>
          <td><span className={'badge ' + (a.status === 'accepted' ? 'warn' : ['assigned', 'active'].includes(a.status) ? 'ok' : '')}>{STATUS[a.status]}</span></td></tr>)}
      </tbody></table></div>
    {can('session.confirm') && <div className="card"><h2>Отчёты о занятиях на подтверждение</h2>
      {(pending ?? []).length === 0 ? <p className="muted">Нет отчётов на подтверждение.</p> :
        <table><tbody>{(pending ?? []).map((s: any) => <tr key={s.id}><td>{s.patient_name} · #{s.seq}<div className="small muted">{s.specialist_name}</div></td><td className="small">{s.interventions} — {s.patient_response} ({s.assistance_level}){s.adverse_event ? ' ⚠ нежелательное событие' : ''}</td>
          <td><button onClick={async () => { await api.post(`/sessions/${s.id}/confirm`); reloadPending(); }}>Подтвердить</button></td></tr>)}</tbody></table>}</div>}
  </>);
}

function AssignmentView({ id, me }: { id: string; me: Me }) {
  const { data, error, reload } = useLoad(() => api.get(`/assignments/${id}/matches`), [id]);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const ui = useUi();
  const can = (x: string) => me.permissions.includes(x);
  const run = async (fn: () => Promise<any>, ok: string) => { setErr(''); try { await fn(); setMsg(ok); reload(); } catch (e) { setErr(errText(e)); } };
  if (error) return <div className="alert err" role="alert">{error}</div>;
  if (!data) return null;
  const a = data.assignment;
  return (<div className="card">
    <div className="row"><h2 style={{ margin: 0 }}>{a.rehab_type}</h2><span className="badge">{STATUS[a.status]}</span><span className="spacer" />
      <a href={`#/patients/${a.patient_id}`}>Карточка пациента</a><button onClick={() => (location.hash = '/marketplace')}>✕</button></div>
    <p className="muted">Риск {a.risk_level} · сложность {a.complexity} · район {a.district ?? '—'} · старт {d(a.start_date)} {a.session_time?.slice(0, 5)} · {a.sessions_count} занятий · {kzt(a.payout_per_session_minor)}/занятие · компетенции: {a.required_competencies.join(', ') || '—'}</p>
    {msg && <div className="alert ok">{msg}</div>}{err && <div className="alert err" role="alert">{err}</div>}
    <div className="row">
      {a.status === 'created' && can('clinical.write') && <button className="primary" onClick={() => run(() => api.post(`/assignments/${id}/review`), 'Клинически проверено')}>Клинически проверить</button>}
      {a.status === 'clinically_reviewed' && can('assignment.manage') && <button className="primary" onClick={() => run(() => api.post(`/assignments/${id}/publish`, { topN: 3 }), 'Предложения отправлены')}>Опубликовать (топ-3)</button>}
      {a.status === 'accepted' && can('assignment.confirm') && <button className="primary" onClick={() => run(() => api.post(`/assignments/${id}/confirm`), 'Назначение подтверждено, расписание сформировано')}>Подтвердить назначение</button>}
      {['assigned', 'active'].includes(a.status) && can('assignment.confirm') && <button className="danger" onClick={async () => { const r = await ui.ask('Заменить специалиста', { placeholder: 'Причина замены', required: true, confirmText: 'Отметить замену' }); if (r) run(() => api.post(`/assignments/${id}/replace`, { reason: r }), 'Отмечено: требуется замена'); }}>Заменить специалиста</button>}
    </div>
    <h3>Подбор специалистов (объяснение)</h3>
    <table><thead><tr><th>Специалист</th><th className="num">Балл</th><th>Компетенции</th><th>Качество</th><th>География</th><th>Доступность</th><th>Преемств.</th><th>Ограничения</th><th>Предложение</th></tr></thead><tbody>
      {data.ranking.map((r: any) => { const o = data.offers.find((x: any) => x.specialist_id === r.specialistId); const c = r.components; return (
        <tr key={r.specialistId} style={{ opacity: r.eligible ? 1 : 0.55 }}><td>{r.name}</td><td className="num"><b>{r.score}</b></td>
          {(['competence', 'quality', 'geography', 'availability', 'continuity'] as const).map((k) => <td key={k} className="explain">{c[k].points} <div>{c[k].why}</div></td>)}
          <td className="small" style={{ color: 'var(--bad)' }}>{r.blockers.join('; ')}</td><td>{o ? <span className="badge">{o.status}</span> : '—'}</td></tr>); })}
    </tbody></table>
    <p className="small muted">Критические клинические ограничения применяются до подсчёта баллов. Веса настраиваются в «Настройках». Окончательное назначение подтверждает ответственный сотрудник.</p>
  </div>);
}

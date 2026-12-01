import { useEffect, useState } from 'react';
import { api, d, dt, errText, kzt, Me } from '../api';
import { useLoad } from '../hooks';

/** TURA Pro — mobile-first specialist cabinet. Drafts are kept in memory only (no localStorage for medical data, §10). */
export function Pro({ me, sessionId }: { me: Me; sessionId?: string }) {
  return sessionId ? <SessionReport id={sessionId} /> : <ProHome me={me} />;
}

function ProHome({ me }: { me: Me }) {
  const { data: offers, reload: rOffers } = useLoad(() => api.get('/pro/offers'));
  const { data: sessions } = useLoad(() => api.get('/pro/sessions'));
  const { data: acc } = useLoad(() => api.get('/pro/accruals'));
  const [err, setErr] = useState('');
  if (!me.specialistId) return <div className="card">Профиль специалиста не создан. Обратитесь к администратору.</div>;
  const upcoming = (sessions ?? []).filter((s: any) => s.status === 'scheduled');
  return (<div className="mobile">
    <h1>TURA Pro</h1>{err && <div className="err">{err}</div>}
    <div className="card"><h2>Новые предложения</h2>
      {(offers ?? []).length === 0 && <p className="muted">Нет новых предложений.</p>}
      {(offers ?? []).map((o: any) => <div key={o.id} style={{ borderBottom: '1px solid var(--line)', padding: '8px 0' }}>
        <b>{o.rehab_type}</b> <span className="badge">риск {o.risk_level}</span>{o.needs_supervision && <span className="badge warn">супервизия</span>}
        <div className="small muted">{o.district ?? 'район —'} · с {d(o.start_date)} в {o.session_time?.slice(0, 5)} · {o.sessions_count} занятий по {o.session_minutes} мин{o.age_decade ? ` · возраст ~${o.age_decade}+` : ''}</div>
        <div className="big">{kzt(o.payout_per_session_minor)} <span className="small muted">за занятие · всего {kzt(o.payout_per_session_minor * o.sessions_count)}</span></div>
        {o.status === 'offered' ? <div className="row"><button className="primary" onClick={async () => { try { await api.post(`/pro/offers/${o.id}/accept`); rOffers(); } catch (e) { setErr(errText(e)); } }}>Принять</button>
          <button onClick={async () => { await api.post(`/pro/offers/${o.id}/decline`); rOffers(); }}>Отклонить</button></div> : <span className="badge warn">Принято — ждёт подтверждения координатора</span>}
        <div className="small muted">Данные пациента станут доступны после подтверждения назначения.</div>
      </div>)}
    </div>
    <div className="card"><h2>Ближайшие занятия</h2>
      {upcoming.length === 0 && <p className="muted">Нет запланированных занятий.</p>}
      {upcoming.slice(0, 12).map((s: any) => <div key={s.id} className="lead" onClick={() => (location.hash = `/pro/${s.id}`)}>
        <div className="row"><b>{dt(s.scheduled_start)}</b><span className="spacer" />#{s.seq}/{s.sessions_planned}</div>
        <div>{s.patient_name} · {s.district}</div>
        {s.risk_level >= 2 && <div className="small" style={{ color: 'var(--bad)' }}>Риск {s.risk_level}: {s.red_flags}</div>}
        {s.report_status === 'draft' && <span className="badge warn">черновик отчёта</span>}
      </div>)}
    </div>
    <div className="card"><h2>Мои начисления</h2><div className="big">{kzt(acc?.totalMinor ?? 0)}</div>
      <table><tbody>{(acc?.items ?? []).slice(0, 15).map((a: any) => <tr key={a.id}><td>{dt(a.scheduled_start)} · #{a.seq}</td><td className="num">{kzt(a.amount_minor)}</td><td><span className="badge">{a.status}</span></td></tr>)}</tbody></table></div>
  </div>);
}

const ASSIST: [string, string][] = [['independent', 'Самостоятельно'], ['supervision', 'Под наблюдением'], ['minimal', 'Минимальная помощь'], ['moderate', 'Умеренная помощь'], ['maximal', 'Максимальная помощь'], ['dependent', 'Полностью зависим']];

function SessionReport({ id }: { id: string }) {
  const { data: s, error } = useLoad(() => api.get(`/pro/sessions/${id}`), [id]);
  const [f, setF] = useState<any>({}); const [err, setErr] = useState(''); const [done, setDone] = useState('');
  useEffect(() => { if (s) setF({ interventions: s.interventions ?? '', patientResponse: s.patient_response ?? '', assistanceLevel: s.assistance_level ?? '', observations: s.observations ?? '', safetyNotes: s.safety_notes ?? '', adverseEvent: s.adverse_event, familyRecommendations: s.family_recommendations ?? '', nextPlan: s.next_plan ?? '' }); }, [s]);
  if (error) return <div className="err">{error}</div>;
  if (!s) return <p className="muted">Загрузка…</p>;
  const locked = ['submitted', 'confirmed'].includes(s.report_status);
  const save = async (submit: boolean) => {
    setErr('');
    try { const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '')); await api.put(`/pro/sessions/${id}/report`, { ...clean, submit }); setDone(submit ? 'Отчёт отправлен, начисление создано' : 'Черновик сохранён на сервере'); if (submit) setTimeout(() => (location.hash = '/pro'), 900); }
    catch (e) { setErr(errText(e)); }
  };
  const T = (k: string, l: string, ph = '') => <label>{l}<textarea disabled={locked} value={f[k] ?? ''} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return (<div className="mobile">
    <a href="#/pro">← назад</a><h1>Занятие #{s.seq} · {dt(s.scheduled_start)}</h1>
    {s.plan && <div className="card small"><b>План:</b> {s.plan.summary}{s.plan.precautions && <div style={{ color: 'var(--bad)' }}>Меры: {s.plan.precautions}</div>}</div>}
    {s.goals?.length > 0 && <div className="card small"><b>Цели:</b><ul>{s.goals.map((g: any) => <li key={g.id}>{g.text}</li>)}</ul></div>}
    {err && <div className="err">{err}</div>}{done && <div className="okmsg">{done}</div>}
    {locked && <div className="okmsg">Отчёт отправлен ({s.report_status}). Изменения — через клинического руководителя.</div>}
    <div className="card">
      {T('interventions', 'Выполненные вмешательства *', 'Например: трансферы, ходьба с опорой 2×10 м, PNF верхней конечности')}
      {T('patientResponse', 'Реакция пациента *')}
      <label>Уровень ассистирования *<select disabled={locked} value={f.assistanceLevel ?? ''} onChange={(e) => setF({ ...f, assistanceLevel: e.target.value })}><option value="">—</option>{ASSIST.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      {T('observations', 'Функциональные наблюдения')}{T('safetyNotes', 'Безопасность (АД, ЧСС, жалобы)')}
      <label className="row" style={{ color: 'var(--ink)' }}><input type="checkbox" disabled={locked} checked={!!f.adverseEvent} onChange={(e) => setF({ ...f, adverseEvent: e.target.checked })} style={{ width: 20, minHeight: 20 }} /> Нежелательное событие</label>
      {T('familyRecommendations', 'Рекомендации семье (увидит семья после подтверждения)')}{T('nextPlan', 'План следующего занятия')}
      {!locked && <div className="row"><button onClick={() => save(false)}>Сохранить черновик</button><button className="primary" onClick={() => save(true)}>Отправить отчёт</button></div>}
    </div>
    {!locked && <div className="card"><button className="danger" style={{ width: '100%' }} onClick={async () => { const r = prompt('Причина остановки занятия (врач будет уведомлён)'); if (r) { try { await api.post(`/pro/sessions/${id}/stop`, { reason: r }); setDone('Занятие остановлено, врач уведомлён'); } catch (e) { setErr(errText(e)); } } }}>Остановить занятие и уведомить врача</button></div>}
    <p className="small muted">Черновик хранится на сервере, а не в памяти телефона. При потере связи данные формы остаются на экране — повторите сохранение.</p>
  </div>);
}

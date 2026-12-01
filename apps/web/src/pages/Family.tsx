import { useState } from 'react';
import { api, d, dt, errText, kzt } from '../api';
import { useLoad } from '../hooks';

// Kazakh strings are a first draft and need review by a native speaker before production (see TASKS.md).
const T = {
  ru: { title: 'TURA Family', course: 'Текущий курс', done: 'Проведено занятий', schedule: 'Ближайшие занятия', team: 'Специалисты', goals: 'Реабилитационные цели', dyn: 'Динамика (подтверждённые оценки)', recs: 'Рекомендации', docs: 'Документы', pay: 'Оплаты', ask: 'Обратиться к координатору', send: 'Отправить', none: 'Пока нет данных', paid: 'оплачено', baseline: 'исходно', re: 'переоценка', better: 'больше — лучше', lower: 'меньше — лучше', sent: 'Сообщение отправлено координатору' },
  kk: { title: 'TURA Family', course: 'Ағымдағы курс', done: 'Өткізілген сабақтар', schedule: 'Жақын сабақтар', team: 'Мамандар', goals: 'Оңалту мақсаттары', dyn: 'Динамика (расталған бағалаулар)', recs: 'Ұсыныстар', docs: 'Құжаттар', pay: 'Төлемдер', ask: 'Үйлестірушіге жазу', send: 'Жіберу', none: 'Әзірге деректер жоқ', paid: 'төленді', baseline: 'бастапқы', re: 'қайта бағалау', better: 'көп болса — жақсы', lower: 'аз болса — жақсы', sent: 'Хабарлама үйлестірушіге жіберілді' },
};

export function Family({ patientId }: { patientId?: string }) {
  const [lang, setLang] = useState<'ru' | 'kk'>('ru');
  const { data: list } = useLoad(() => api.get('/family/patients'));
  const id = patientId ?? list?.[0]?.id;
  const t = T[lang];
  return (<div className="mobile family">
    <div className="row"><h1>{t.title}</h1><span className="spacer" /><button onClick={() => setLang(lang === 'ru' ? 'kk' : 'ru')}>{lang === 'ru' ? 'Қазақша' : 'Русский'}</button></div>
    {list && list.length > 1 && <div className="row">{list.map((p: any) => <a key={p.id} href={`#/family/${p.id}`}>{p.full_name}</a>)}</div>}
    {list && !list.length && <div className="card">{t.none}</div>}
    {id && <FamilyPatient id={id} t={t} />}
  </div>);
}

function FamilyPatient({ id, t }: { id: string; t: typeof T.ru }) {
  const { data: v, error } = useLoad(() => api.get(`/family/patients/${id}`), [id]);
  const [doc, setDoc] = useState<any>(null); const [msg, setMsg] = useState(''); const [txt, setTxt] = useState(''); const [kind, setKind] = useState('question'); const [err, setErr] = useState('');
  if (error) return <div className="err">{error}</div>;
  if (!v) return <p className="muted">…</p>;
  const course = [...v.courses].reverse().find((c: any) => c.status !== 'completed') ?? v.courses[v.courses.length - 1];
  const byTpl: Record<string, any[]> = {};
  for (const x of v.dynamics) (byTpl[x.name] ??= []).push(x);
  return (<>
    <h2>{v.patient.full_name}</h2>
    {course && <div className="card"><h2>{t.course}</h2><div>{course.service_name}</div>
      <div className="big" style={{ margin: '8px 0' }}>{t.done}: {course.sessions_done} / {course.sessions_planned}</div>
      <div className="bar"><i style={{ width: `${(course.sessions_done / course.sessions_planned) * 100}%` }} /></div></div>}
    <div className="card"><h2>{t.schedule}</h2>{v.upcoming.length ? v.upcoming.slice(0, 5).map((s: any) => <div key={s.seq}>{dt(s.scheduled_start)} — {s.specialist_name}</div>) : <span className="muted">{t.none}</span>}
      {v.specialists.length > 0 && <p className="muted">{t.team}: {v.specialists.map((s: any) => s.full_name).join(', ')}</p>}</div>
    <div className="card"><h2>{t.goals}</h2>{v.goals.length ? v.goals.map((g: any, i: number) => <div key={i} style={{ marginBottom: 6 }}>{g.status === 'achieved' ? '✓ ' : '• '}{g.text}</div>) : <span className="muted">{t.none}</span>}</div>
    <div className="card"><h2>{t.dyn}</h2>
      {Object.keys(byTpl).length === 0 && <span className="muted">{t.none}</span>}
      {Object.entries(byTpl).map(([name, arr]) => { const max = Math.max(...arr.map((a) => Number(a.total)), 1); return (<div key={name} style={{ marginBottom: 12 }}>
        <div><b>{name}</b> <span className="small muted">({arr[0].higher_is_better ? t.better : t.lower})</span></div>
        {arr.map((a, i) => <div key={i} className="row" style={{ margin: '4px 0' }}><span className="small" style={{ width: 120 }}>{d(a.signed_at)} · {a.kind === 'baseline' ? t.baseline : t.re}</span>
          <div className="bar" style={{ flex: 1 }}><i style={{ width: `${(Number(a.total) / max) * 100}%` }} /></div><b style={{ width: 70, textAlign: 'right' }}>{a.total}{a.unit ? ` ${a.unit}` : ''}</b></div>)}
      </div>); })}
    </div>
    <div className="card"><h2>{t.recs}</h2>{v.recommendations.length ? [...new Set(v.recommendations.map((r: any) => r.family_recommendations))].map((r: any, i) => <p key={i}>• {r}</p>) : <span className="muted">{t.none}</span>}</div>
    <div className="card"><h2>{t.docs}</h2>{v.documents.length ? v.documents.map((x: any) => <div key={x.id}><a href="#" onClick={async (e) => { e.preventDefault(); setDoc(await api.get(`/family/documents/${x.id}`)); }}>{x.title}</a> <span className="small muted">{d(x.approved_at)}</span></div>) : <span className="muted">{t.none}</span>}</div>
    <div className="card"><h2>{t.pay}</h2>{v.invoices.map((i: any) => <div key={i.number}>{i.number}: {kzt(i.amount_minor)} · {t.paid} {kzt(i.paid_minor)}</div>)}</div>
    <div className="card"><h2>{t.ask}</h2>{msg && <div className="okmsg">{msg}</div>}{err && <div className="err">{err}</div>}
      <select value={kind} onChange={(e) => setKind(e.target.value)}><option value="question">Вопрос</option><option value="consultation">Запросить консультацию врача</option><option value="replace_specialist">Запросить замену специалиста</option><option value="feedback">Отзыв</option></select>
      <textarea value={txt} onChange={(e) => setTxt(e.target.value)} style={{ marginTop: 8 }} />
      <button className="primary" disabled={txt.length < 2} onClick={async () => { try { await api.post(`/family/patients/${id}/requests`, { kind, text: txt }); setTxt(''); setMsg(t.sent); } catch (e) { setErr(errText(e)); } }}>{t.send}</button></div>
    {doc && <><div className="scrim" onClick={() => setDoc(null)} /><div className="drawer"><button onClick={() => setDoc(null)}>✕</button><pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{doc.body_md}</pre></div></>}
    <p className="small muted">Показываются только данные, подтверждённые специалистами TURA.</p>
  </>);
}

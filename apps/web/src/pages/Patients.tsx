import { useState } from 'react';
import { api, d, download, dt, errText, kzt, toMinor, Me } from '../api';
import { Icon, useUi } from '../ui/kit';
import { useLoad } from '../hooks';

export function Patients() {
  const { data, error } = useLoad(() => api.get('/patients'));
  return (<><h1>Пациенты</h1>{error && <div className="alert err" role="alert">{error}</div>}
    <div className="card"><table><thead><tr><th>ФИО</th><th>Телефон</th><th>Район</th><th>Курсов</th><th>Статус последнего курса</th></tr></thead>
      <tbody>{(data ?? []).map((p: any) => <tr key={p.id} className="click" onClick={() => (location.hash = `/patients/${p.id}`)}><td>{p.full_name}</td><td>{p.phone}</td><td>{p.district}</td><td>{p.courses_count}</td><td>{p.last_course_status ?? '—'}</td></tr>)}</tbody></table>
      {data && !data.length && <p className="muted">Пациентов пока нет. Карточка создаётся из заявки в CRM.</p>}</div></>);
}

export function PatientCard({ id, me }: { id: string; me: Me }) {
  const [tab, setTab] = useState<'overview' | 'clinical' | 'courses'>('overview');
  const { data: p, error, reload } = useLoad(() => api.get(`/patients/${id}`), [id]);
  const can = (x: string) => me.permissions.includes(x);
  if (error) return <div className="alert err" role="alert">{error}</div>;
  if (!p) return <p className="muted">Загрузка…</p>;
  return (<>
    <div className="row"><h1>{p.full_name}</h1><span className="spacer" />{p.lead && <span className="badge info">Источник: {p.lead.source_name ?? '—'}{p.lead.partner_name ? ` · ${p.lead.partner_name}` : ''}</span>}</div>
    <p className="muted">{p.birth_date ? `д.р. ${p.birth_date} · ` : ''}{p.phone ?? ''} · {p.district ?? ''} · язык: {p.preferred_language}</p>
    <div className="tabs">
      <button className={tab === 'overview' ? 'on' : ''} onClick={() => setTab('overview')}>Обзор и согласия</button>
      {can('clinical.read') && <button className={tab === 'clinical' ? 'on' : ''} onClick={() => setTab('clinical')}>Клиника</button>}
      <button className={tab === 'courses' ? 'on' : ''} onClick={() => setTab('courses')}>Курсы и оплаты</button>
    </div>
    {tab === 'overview' && <Overview p={p} me={me} reload={reload} />}
    {tab === 'clinical' && <Clinical id={id} me={me} courses={p.courses} partnerId={p.lead?.partner_id} />}
    {tab === 'courses' && <Courses p={p} me={me} reload={reload} />}
  </>);
}

function Overview({ p, me, reload }: { p: any; me: Me; reload: () => void }) {
  const [err, setErr] = useState(''); const [kind, setKind] = useState('personal_data'); const [by, setBy] = useState('');
  const [fam, setFam] = useState({ fullName: '', email: '', relation: '', initialPassword: '' });
  const famConsent = p.consents.find((c: any) => c.kind === 'family_access' && !c.revoked_at);
  const labels: any = { personal_data: 'Обработка персональных данных', medical_treatment: 'Медицинское вмешательство', family_access: 'Доступ родственников', media_use: 'Фото/видео для публикаций', ai_processing: 'Обработка ИИ-сервисами', referrer_sharing: 'Передача документов направившему врачу' };
  const run = async (fn: () => Promise<any>) => { setErr(''); try { await fn(); reload(); } catch (e) { setErr(errText(e)); } };
  return (<div className="grid g2">
    <div className="card"><h2>Согласия</h2>{err && <div className="alert err" role="alert">{err}</div>}
      <table><tbody>{p.consents.map((c: any) => <tr key={c.id}><td>{labels[c.kind]}</td><td className="small">{c.granted_by_name}, {d(c.granted_at)}</td>
        <td>{c.revoked_at ? <span className="badge bad">отозвано</span> : <><span className="badge ok">действует</span> <button className="danger" onClick={() => run(() => api.post(`/consents/${c.id}/revoke`))}>Отозвать</button></>}</td></tr>)}</tbody></table>
      <div className="row" style={{ marginTop: 10 }}><select aria-label="Вид согласия" value={kind} onChange={(e) => setKind(e.target.value)} style={{ flex: 2 }}>{Object.entries(labels).map(([k, v]) => <option key={k} value={k}>{v as string}</option>)}</select>
        <input placeholder="Кем дано (ФИО)" value={by} onChange={(e) => setBy(e.target.value)} style={{ flex: 2 }} />
        <button disabled={!by} onClick={() => run(() => api.post(`/patients/${p.id}/consents`, { kind, grantedByName: by }))}>Зафиксировать</button></div>
    </div>
    <div className="card"><h2>Доступ семьи (TURA Family)</h2>
      {!famConsent ? <p className="muted">Сначала зафиксируйте согласие «Доступ родственников».</p> : me.permissions.includes('patient.write') && <>
        <label>ФИО родственника<input value={fam.fullName} onChange={(e) => setFam({ ...fam, fullName: e.target.value })} /></label>
        <div className="grid g2"><label>Email<input value={fam.email} onChange={(e) => setFam({ ...fam, email: e.target.value })} /></label>
          <label>Кем приходится<input value={fam.relation} onChange={(e) => setFam({ ...fam, relation: e.target.value })} /></label></div>
        <label>Временный пароль (мин. 10 символов, передать лично)<input value={fam.initialPassword} onChange={(e) => setFam({ ...fam, initialPassword: e.target.value })} /></label>
        <button disabled={!fam.email || fam.initialPassword.length < 12} onClick={() => run(() => api.post(`/patients/${p.id}/family`, { ...fam, consentId: famConsent.id }))}>Открыть доступ</button></>}
    </div>
  </div>);
}

function Clinical({ id, me, courses, partnerId }: { id: string; me: Me; courses: any[]; partnerId?: string }) {
  const { data: c, error, reload } = useLoad(() => api.get(`/patients/${id}/clinical`), [id]);
  const { data: templates } = useLoad(() => api.get('/clinical/templates'));
  const [err, setErr] = useState(''); const [tpl, setTpl] = useState('barthel'); const [kind, setKind] = useState('baseline'); const [vals, setVals] = useState<any>({}); const [courseId, setCourseId] = useState('');
  const [prof, setProf] = useState<any>(null); const [goal, setGoal] = useState({ horizon: 'short', text: '', target: '' }); const [plan, setPlan] = useState<any>({ requiredMetrics: [], summary: '', approaches: '', precautions: '' });
  const can = (x: string) => me.permissions.includes(x);
  const run = async (fn: () => Promise<any>) => { setErr(''); try { await fn(); reload(); } catch (e) { setErr(errText(e)); } };
  if (error) return <div className="alert err" role="alert">{error}</div>;
  if (!c) return <p className="muted">Загрузка…</p>;
  const t = (templates ?? []).find((x: any) => x.code === tpl);
  const pf = prof ?? c.profile ?? {};
  return (<>
    {err && <div className="alert err" role="alert">{err}</div>}
    <div className="grid g2">
      <div className="card"><h2>Клинический профиль</h2>
        {c.profile?.risk_level >= 2 && <div className="alert err" role="alert">Уровень риска {c.profile.risk_level}. {c.profile.red_flags}</div>}
        <label>Основной диагноз<input value={pf.primary_diagnosis ?? ''} disabled={!can('clinical.write')} onChange={(e) => setProf({ ...pf, primary_diagnosis: e.target.value })} /></label>
        <div className="grid g2"><label>МКБ-10<input value={pf.icd10 ?? ''} disabled={!can('clinical.write')} onChange={(e) => setProf({ ...pf, icd10: e.target.value })} /></label>
          <label>Дата заболевания<input type="date" value={pf.onset_date ?? ''} disabled={!can('clinical.write')} onChange={(e) => setProf({ ...pf, onset_date: e.target.value })} /></label></div>
        <label>Уровень риска<select value={pf.risk_level ?? 1} disabled={!can('clinical.write')} onChange={(e) => setProf({ ...pf, risk_level: Number(e.target.value) })}><option value={1}>1 — обычный</option><option value={2}>2 — повышенный</option><option value={3}>3 — высокий</option></select></label>
        <label>Красные флаги / противопоказания<textarea value={pf.red_flags ?? ''} disabled={!can('clinical.write')} onChange={(e) => setProf({ ...pf, red_flags: e.target.value })} /></label>
        {can('clinical.write') && prof && <button className="primary" onClick={() => run(async () => { await api.put(`/patients/${id}/clinical-profile`, { primaryDiagnosis: pf.primary_diagnosis || undefined, icd10: pf.icd10 || undefined, onsetDate: pf.onset_date || undefined, riskLevel: pf.risk_level, redFlags: pf.red_flags || undefined, responsiblePhysicianId: me.id }); setProf(null); })}>Сохранить профиль</button>}
      </div>
      <div className="card"><h2>Функциональная оценка</h2>
        <table><thead><tr><th>Шкала</th><th>Тип</th><th className="num">Итог</th><th>Статус</th></tr></thead><tbody>
          {c.assessments.map((a: any) => <tr key={a.id}><td>{a.template_name}<div className="small muted">{d(a.created_at)} · {a.author_name}</div></td><td>{a.kind}</td><td className="num">{a.total ?? '—'}</td>
            <td>{a.status === 'signed' ? <span className="badge ok">подписано</span> : can('clinical.sign') ? <button onClick={() => run(() => api.post(`/assessments/${a.id}/sign`))}>Подписать</button> : <span className="badge warn">черновик</span>}</td></tr>)}
        </tbody></table>
        {can('clinical.write') && <><h3>Новая оценка</h3>
          <div className="grid g3"><select aria-label="Шкала" value={tpl} onChange={(e) => { setTpl(e.target.value); setVals({}); }}>{(templates ?? []).map((x: any) => <option key={x.code} value={x.code}>{x.name}</option>)}</select>
            <select aria-label="Вид оценки" value={kind} onChange={(e) => setKind(e.target.value)}><option value="baseline">исходная</option><option value="interim">промежуточная</option><option value="reassessment">переоценка</option></select>
            <select aria-label="Курс" value={courseId} onChange={(e) => setCourseId(e.target.value)}><option value="">без курса</option>{courses.map((co: any) => <option key={co.id} value={co.id}>{co.service_name} · {d(co.created_at)}</option>)}</select></div>
          {t && <><p className="small muted">Лицензия: {t.license_status}. {t.license_note}</p>
            <div className="grid g2">{t.schema.fields.map((f: any) => <label key={f.key}>{f.label} ({f.min}–{f.max})<input type="number" step={f.type === 'int' ? 1 : 0.1} value={vals[f.key] ?? ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>)}</div>
            <button className="primary" onClick={() => run(async () => { await api.post(`/patients/${id}/assessments`, { templateCode: tpl, kind, courseId: courseId || undefined, values: vals }); setVals({}); })}>Сохранить черновик</button></>}</>}
      </div>
    </div>
    <div className="grid g2">
      <div className="card"><h2>Реабилитационные цели</h2>
        {c.goals.map((g: any) => <div key={g.id} style={{ marginBottom: 8 }}><span className="badge">{g.horizon === 'short' ? 'краткоср.' : 'долгоср.'}</span> {g.text} {g.target ? <span className="muted small">→ {g.target}</span> : null}
          <div className="row small">{can('clinical.write') ? <select aria-label="Статус цели" value={g.status} onChange={(e) => run(() => api.patch(`/goals/${g.id}`, { status: e.target.value, revisionReason: e.target.value === 'revised' ? prompt('Причина корректировки') ?? undefined : undefined }))} style={{ width: 200 }}>
            {['active', 'achieved', 'partially', 'not_achieved', 'revised'].map((s) => <option key={s}>{s}</option>)}</select> : <span className="badge">{g.status}</span>}</div></div>)}
        {can('clinical.write') && <div className="row"><select aria-label="Горизонт цели" value={goal.horizon} onChange={(e) => setGoal({ ...goal, horizon: e.target.value })} style={{ width: 130 }}><option value="short">краткосрочная</option><option value="long">долгосрочная</option></select>
          <input placeholder="SMART-цель" value={goal.text} onChange={(e) => setGoal({ ...goal, text: e.target.value })} style={{ flex: 2 }} /><input placeholder="Целевой уровень" value={goal.target} onChange={(e) => setGoal({ ...goal, target: e.target.value })} style={{ flex: 1 }} />
          <button disabled={goal.text.length < 3} onClick={() => run(async () => { await api.post(`/patients/${id}/goals`, { ...goal, target: goal.target || undefined }); setGoal({ ...goal, text: '', target: '' }); })}>Добавить</button></div>}
      </div>
      <div className="card"><h2>План реабилитации</h2>
        {c.plans.map((p: any) => <div key={p.id} style={{ marginBottom: 10 }}><div>{p.summary}</div><div className="small muted">{p.version ? `v${p.version} · ` : ''}{p.approaches} {p.precautions ? `· Меры: ${p.precautions}` : ''}{p.required_metrics?.length ? ` · обязательно: ${p.required_metrics.join(', ').toUpperCase()}` : ''}{p.change_reason ? ` · пересмотр: ${p.change_reason}` : ''}</div>
          {p.status === 'approved' ? <span className="badge ok">утверждён</span> : can('clinical.sign') ? <button onClick={() => run(() => api.post(`/plans/${p.id}/approve`))}>Утвердить</button> : <span className="badge warn">черновик</span>}</div>)}
        {can('clinical.write') && <><label>Содержание<textarea value={plan.summary} onChange={(e) => setPlan({ ...plan, summary: e.target.value })} /></label>
          <div className="grid g2"><label>Подходы<input value={plan.approaches} onChange={(e) => setPlan({ ...plan, approaches: e.target.value })} /></label><label>Меры предосторожности<input value={plan.precautions} onChange={(e) => setPlan({ ...plan, precautions: e.target.value })} /></label></div>
          <div className="row small">Обязательно в отчёте специалиста:{(['bp', 'hr', 'spo2'] as const).map((m) => <label key={m} className="chip"><input type="checkbox" style={{ width: 16, minHeight: 16 }} checked={plan.requiredMetrics.includes(m)} onChange={(e) => setPlan({ ...plan, requiredMetrics: e.target.checked ? [...plan.requiredMetrics, m] : plan.requiredMetrics.filter((x: string) => x !== m) })} />{({ bp: 'АД', hr: 'ЧСС', spo2: 'SpO2' } as any)[m]}</label>)}</div>
          {c.plans.some((x: any) => x.status === 'approved') && <label>Причина пересмотра (если это новая версия)<input value={plan.changeReason ?? ''} onChange={(e) => setPlan({ ...plan, changeReason: e.target.value })} /></label>}
          <button disabled={plan.summary.length < 3} onClick={() => run(async () => { const cur = c.plans.find((x: any) => x.status === 'approved'); await api.post(`/patients/${id}/plans`, { ...plan, changeReason: plan.changeReason || undefined, revisesPlanId: cur && plan.changeReason ? cur.id : undefined }); setPlan({ requiredMetrics: [], summary: '', approaches: '', precautions: '' }); })}>Создать план</button></>}
      </div>
    </div>
    <Documents id={id} me={me} docs={c.documents} courses={courses} reload={reload} partnerId={partnerId} />
    <div className="card"><h2>Журнал занятий</h2>
      <table><thead><tr><th>#</th><th>Дата</th><th>Специалист</th><th>Вмешательства / реакция</th><th>Ассист.</th><th>Отчёт</th></tr></thead><tbody>
        {c.sessions.map((s: any) => <tr key={s.id}><td>{s.seq}</td><td>{dt(s.scheduled_start)}</td><td>{s.specialist_name}</td><td className="small">{s.interventions}{s.patient_response ? ` — ${s.patient_response}` : ''}{s.adverse_event ? ' ⚠' : ''}</td><td>{s.assistance_level ?? ''}</td>
          <td>{s.report_status === 'submitted' && can('session.confirm') ? <button onClick={() => run(() => api.post(`/sessions/${s.id}/confirm`))}>Подтвердить</button> : <span className={'badge ' + (s.report_status === 'confirmed' ? 'ok' : s.report_status === 'submitted' ? 'warn' : '')}>{s.report_status}</span>}</td></tr>)}
      </tbody></table></div>
    {c.incidents.length > 0 && <div className="card"><h2>Инциденты</h2>{c.incidents.map((i: any) => <div key={i.id}><span className={'badge ' + (i.severity === 'low' ? '' : 'bad')}>{i.severity}</span> {dt(i.created_at)} {i.description} <span className="badge">{i.status}</span>
      {i.status === 'open' && can('incident.review') && <button onClick={() => run(() => api.post(`/incidents/${i.id}/review`))}>Рассмотрено</button>}</div>)}</div>}
  </>);
}

function Documents({ id, me, docs, courses, reload, partnerId }: any) {
  const [kind, setKind] = useState('course_report'); const [courseId, setCourseId] = useState(''); const [open, setOpen] = useState<any>(null); const [err, setErr] = useState('');
  const run = async (fn: () => Promise<any>) => { setErr(''); try { await fn(); reload(); } catch (e) { setErr(errText(e)); } };
  const labels: any = { initial_conclusion: 'Первичное заключение', repeat_conclusion: 'Повторное заключение', rehab_plan: 'ИПР', course_report: 'Отчёт о курсе', family_recommendations: 'Рекомендации семье', referrer_letter: 'Письмо направившему врачу' };
  return (<div className="card"><h2>Документы</h2>{err && <div className="alert err" role="alert">{err}</div>}
    <table><tbody>{docs.map((x: any) => <tr key={x.id} className="click" onClick={async () => setOpen(await api.get(`/documents/${x.id}`))}><td>{x.title}</td><td>{d(x.created_at)}</td>
      <td>{x.status === 'approved' ? <span className="badge ok">утверждён{x.visible_to_family ? ' · виден семье' : ''}</span> : <span className="badge warn">черновик</span>}</td></tr>)}</tbody></table>
    {me.permissions.includes('clinical.write') && <div className="row" style={{ marginTop: 8 }}><select aria-label="Вид документа" value={kind} onChange={(e) => setKind(e.target.value)} style={{ flex: 1 }}>{Object.entries(labels).map(([k, v]) => <option key={k} value={k}>{v as string}</option>)}</select>
      <select aria-label="Курс" value={courseId} onChange={(e) => setCourseId(e.target.value)} style={{ flex: 1 }}><option value="">без курса</option>{courses.map((co: any) => <option key={co.id} value={co.id}>{co.service_name} · {d(co.created_at)}</option>)}</select>
      <button onClick={() => run(() => api.post(`/patients/${id}/documents/generate`, { kind, courseId: courseId || undefined }))}>Сформировать черновик</button></div>}
    {open && <><div className="scrim" onClick={() => setOpen(null)} /><div className="drawer"><div className="row"><b>{open.title}</b><span className="spacer" /><button onClick={() => setOpen(null)}>✕</button></div>
      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{open.body_md}</pre>
      {open.status === 'draft' && me.permissions.includes('document.approve') && <div className="row"><button className="primary" onClick={() => run(async () => { await api.post(`/documents/${open.id}/approve`, { visibleToFamily: true }); setOpen(null); })}>Утвердить и показать семье</button>
        <button onClick={() => run(async () => { await api.post(`/documents/${open.id}/approve`, { visibleToFamily: false }); setOpen(null); })}>Утвердить (без семьи)</button></div>}
      <div className="row" style={{ marginTop: 10 }}><button className="sm" onClick={() => download(`/documents/${open.id}/export?format=pdf`, `${open.title}.pdf`).catch((e) => setErr(errText(e)))}><Icon n="download" s={14} />PDF</button>
        <button className="sm" onClick={() => download(`/documents/${open.id}/export?format=docx`, `${open.title}.docx`).catch((e) => setErr(errText(e)))}><Icon n="download" s={14} />DOCX</button>
        {open.status === 'approved' && me.permissions.includes('clinical.write') && <button className="sm" onClick={() => run(async () => { const r = await api.post(`/documents/${open.id}/new-version`, {}); setOpen(await api.get(`/documents/${r.id}`)); })}>Новая версия</button>}
        {open.status === 'approved' && partnerId && me.permissions.includes('clinical.write') && <button className="sm" onClick={() => run(async () => { await api.post(`/documents/${open.id}/share-with-partner`, { partnerId }); })}>Передать направившему врачу</button>}</div>
      <p className="small muted">Версия {open.version ?? 1}. Внутреннее утверждение документа не является ЭЦП. Передача врачу — только при согласии пациента «Передача документов направившему врачу».</p></div></>}
  </div>);
}

function Courses({ p, me, reload }: { p: any; me: Me; reload: () => void }) {
  const ui = useUi();
  const { data: services } = useLoad(() => api.get('/admin/services'));
  const [svc, setSvc] = useState('course_instructor_10'); const [disc, setDisc] = useState(''); const [prev, setPrev] = useState(''); const [err, setErr] = useState('');
  const [pay, setPay] = useState<any>({}); const [asg, setAsg] = useState<any>(null);
  const run = async (fn: () => Promise<any>) => { setErr(''); try { await fn(); reload(); } catch (e) { setErr(errText(e)); } };
  const can = (x: string) => me.permissions.includes(x);
  return (<>{err && <div className="alert err" role="alert">{err}</div>}
    <div className="card"><h2>Курсы</h2>
      <table><thead><tr><th>Курс</th><th>Статус</th><th>Занятия</th><th>Специалист</th><th className="num">Цена</th><th>Назначение</th></tr></thead><tbody>
        {p.courses.map((c: any) => <tr key={c.id}><td>{c.service_name}{c.is_repeat ? <span className="badge info"> повторный</span> : null}<div className="small muted">{d(c.created_at)}</div></td><td><span className="badge">{c.status}</span></td>
          <td>{c.sessions_done}/{c.sessions_planned}</td><td>{c.specialist_name ?? '—'}</td><td className="num">{kzt(c.price_minor - c.discount_minor)}</td>
          <td>{c.assignment_id ? <a href={`#/marketplace/${c.assignment_id}`}>{c.assignment_status}</a> : can('assignment.manage') && c.status !== 'completed' ? <button onClick={() => setAsg({ courseId: c.id, rehabType: 'Постинсультная реабилитация', requiredCompetencies: 'stroke_rehab', complexity: 1, riskLevel: 1, district: p.district ?? '', startDate: '', sessionTime: '10:00' })}>Создать назначение</button> : '—'}
            {['active', 'reassessment'].includes(c.status) && (can('clinical.sign') || can('assignment.confirm')) && <button onClick={() => run(() => api.post(`/courses/${c.id}/complete`))}>Завершить</button>}
            {['planned', 'active'].includes(c.status) && can('course.write') && <button className="danger" onClick={async () => { const reason = await ui.ask('Отменить курс', { placeholder: 'Причина отмены', required: true, confirmText: 'Отменить курс' }); if (reason) run(() => api.post(`/courses/${c.id}/cancel`, { reason })); }}>Отменить</button>}</td></tr>)}
      </tbody></table>
      {can('course.write') && <div className="row" style={{ marginTop: 10 }}><select aria-label="Услуга" value={svc} onChange={(e) => setSvc(e.target.value)} style={{ flex: 2 }}>{(services ?? []).filter((s: any) => s.kind === 'course' && s.is_active).map((s: any) => <option key={s.code} value={s.code}>{s.name} — {kzt(s.price_minor)}</option>)}</select>
        <input placeholder="Скидка, ₸" value={disc} onChange={(e) => setDisc(e.target.value)} style={{ width: 120 }} />
        <select aria-label="Предыдущий курс" value={prev} onChange={(e) => setPrev(e.target.value)} style={{ flex: 1 }}><option value="">первичный курс</option>{p.courses.map((c: any) => <option key={c.id} value={c.id}>повтор после: {c.service_name} {d(c.created_at)}</option>)}</select>
        <button className="primary" onClick={() => run(() => api.post(`/patients/${p.id}/courses`, { serviceCode: svc, discountMinor: disc ? toMinor(disc) : 0, previousCourseId: prev || undefined }))}>Создать курс и счёт</button></div>}
    </div>
    <div className="card"><h2>Счета и оплаты</h2>
      <table><thead><tr><th>Счёт</th><th className="num">Сумма</th><th className="num">Оплачено</th><th>Статус</th><th>Регистрация оплаты</th></tr></thead><tbody>
        {p.invoices.map((i: any) => <tr key={i.id}><td>{i.number}<div className="small muted">{d(i.issued_at)}</div></td><td className="num">{kzt(i.amount_minor)}</td><td className="num">{kzt(i.paid_minor)}</td><td><span className={'badge ' + (i.status === 'paid' ? 'ok' : 'warn')}>{i.status}</span></td>
          <td>{i.status !== 'paid' && can('finance.write') && <div className="row"><input placeholder="₸" style={{ width: 100 }} value={pay[i.id]?.amount ?? ''} onChange={(e) => setPay({ ...pay, [i.id]: { ...pay[i.id], amount: e.target.value } })} />
            <select aria-label="Способ оплаты" style={{ width: 140 }} value={pay[i.id]?.method ?? 'kaspi_transfer'} onChange={(e) => setPay({ ...pay, [i.id]: { ...pay[i.id], method: e.target.value } })}><option value="kaspi_transfer">Kaspi перевод</option><option value="kaspi_pay">Kaspi Pay</option><option value="cash">Наличные</option><option value="bank_transfer">Банк</option></select>
            <button onClick={() => run(() => api.post(`/invoices/${i.id}/payments`, { amountMinor: toMinor(pay[i.id]?.amount ?? 0), method: pay[i.id]?.method ?? 'kaspi_transfer' }))}>Внести</button></div>}</td></tr>)}
      </tbody></table>
      {p.payments.length > 0 && <><h3>Платежи</h3>{p.payments.map((x: any) => <div key={x.id} className="small">{dt(x.paid_at)} · {kzt(x.amount_minor)} · {x.method} · <span className={'badge ' + (x.status === 'confirmed' ? 'ok' : x.status === 'rejected' ? 'bad' : 'warn')}>{x.status}</span></div>)}</>}
      <p className="small muted">Платёжные шлюзы не подключены: оплаты регистрируются вручную и подтверждаются финансами при сверке с выпиской.</p>
    </div>
    {asg && <><div className="scrim" onClick={() => setAsg(null)} /><div className="drawer"><h2>Назначение в маркетплейс</h2>
      <label>Тип реабилитации<input value={asg.rehabType} onChange={(e) => setAsg({ ...asg, rehabType: e.target.value })} /></label>
      <label>Обязательные компетенции (через запятую)<input value={asg.requiredCompetencies} onChange={(e) => setAsg({ ...asg, requiredCompetencies: e.target.value })} /></label>
      <div className="grid g2"><label>Сложность<select value={asg.complexity} onChange={(e) => setAsg({ ...asg, complexity: Number(e.target.value) })}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select></label>
        <label>Риск (не ниже клинического)<select value={asg.riskLevel} onChange={(e) => setAsg({ ...asg, riskLevel: Number(e.target.value) })}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select></label>
        <label>Район<input value={asg.district} onChange={(e) => setAsg({ ...asg, district: e.target.value })} /></label>
        <label>Начало<input type="date" value={asg.startDate} onChange={(e) => setAsg({ ...asg, startDate: e.target.value })} /></label>
        <label>Время<input type="time" value={asg.sessionTime} onChange={(e) => setAsg({ ...asg, sessionTime: e.target.value })} /></label></div>
      <button className="primary" disabled={!asg.startDate} onClick={() => run(async () => { const r = await api.post(`/courses/${asg.courseId}/assignments`, { ...asg, courseId: undefined, district: asg.district || undefined, requiredCompetencies: asg.requiredCompetencies.split(',').map((s: string) => s.trim()).filter(Boolean) }); setAsg(null); location.hash = `/marketplace/${r.id}`; })}>Создать</button>
    </div></>}
  </>);
}

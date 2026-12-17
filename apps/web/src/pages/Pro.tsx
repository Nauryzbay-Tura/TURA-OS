import { useEffect, useMemo, useState } from 'react';
import { api, d, dt, errText, kzt, time, Me } from '../api';
import { cachedGet, cacheDel, cacheGet, cacheSet, discard, enqueue, flush, isNetworkError, localSafetyAlerts, outbox, OutboxItem, prefetch, showingCopyFrom, subscribe } from '../offline';
import { useLoad } from '../hooks';
import { useT } from '../i18n';
import { Badge, BottomNav, Card, Empty, ErrorBox, Icon, Loading, ProgressBar, useUi } from '../ui/kit';

/** TURA Pro — mobile-first specialist cabinet. Works offline for today's visits (T-32): encrypted copies + outbox, see src/offline.ts. */
const pget = <T = any>(u: string) => cachedGet<T>(u, () => api.get<T>(u));
export function Pro({ me, tab = 'today', sub, onLogout }: { me: Me; tab?: string; sub?: string; onLogout: () => void }) {
  const { t } = useT();
  const home = useLoad(async () => {
    const h = await pget('/pro/home');
    if (!showingCopyFrom) { // online: keep today's and this week's visits available offline
      const ids = [...new Set<string>([...h.today, ...h.reportsDue].map((x: any) => x.id).concat(h.week.flatMap((w: any) => w.items.map((i: any) => i.id))))].slice(0, 30);
      prefetch(['/pro/patients', ...ids.flatMap((i) => [`/pro/sessions/${i}`, `/pro/sessions/${i}/report-config`])], (u) => api.get(u));
    }
    return h;
  }, [tab]);
  if (!me.specialistId) return <div className="m-shell"><div className="m-body"><Card>Профиль специалиста не создан. Обратитесь к координатору.</Card></div></div>;
  const items = [
    { to: '/pro/today', label: t('today'), icon: 'home', badge: home.data?.reportsDue?.length || 0 },
    { to: '/pro/patients', label: t('patients'), icon: 'users' },
    { to: '/pro/offers', label: t('offers'), icon: 'briefcase', badge: home.data?.newOffers || 0 },
    { to: '/pro/money', label: t('money'), icon: 'wallet' },
    { to: '/pro/profile', label: t('profile'), icon: 'user' },
  ];
  let body;
  if (tab === 'session' && sub) body = <SessionReport id={sub} />;
  else if (tab === 'patients') body = <ProPatients />;
  else if (tab === 'offers') body = <Offers onChange={home.reload} />;
  else if (tab === 'money') body = <Money />;
  else if (tab === 'profile') body = <ProProfile me={me} onLogout={onLogout} />;
  else body = <Today h={home} />;
  return <div className="m-shell">
    <header className="m-head"><img src="/tura-icon.png" alt="" style={{ background: '#fff', borderRadius: 6, padding: 2 }} /><span className="t">TURA Pro</span><span className="spacer" /><span className="small" style={{ opacity: .8 }}>{me.name}</span></header>
    <OfflineBar onSent={home.reload} />
    <div className="m-body">{body}</div>
    <BottomNav items={items} active={tab === 'session' ? '/pro/today' : `/pro/${tab}`} />
  </div>;
}

/** Connection status, offline copy age and the outbox of actions waiting to be sent. */
function OfflineBar({ onSent }: { onSent: () => void }) {
  const ui = useUi();
  const [online, setOnline] = useState(navigator.onLine);
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [, tick] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const refresh = () => { outbox().then(setItems).catch(() => {}); tick((n) => n + 1); };
    const send = () => flush().then((r) => { if (r.sent) { ui.toast(`Отправлено с телефона: ${r.sent}`, 'ok'); onSent(); } }).catch(() => {});
    const on = () => { setOnline(true); send(); }, off = () => setOnline(false);
    addEventListener('online', on); addEventListener('offline', off);
    const un = subscribe(refresh); refresh(); send();
    const iv = setInterval(() => { if (navigator.onLine) send(); }, 60_000);
    return () => { removeEventListener('online', on); removeEventListener('offline', off); un(); clearInterval(iv); };
  }, []);
  const pending = items.filter((i) => !i.error), failed = items.filter((i) => i.error);
  if (online && !showingCopyFrom && !items.length) return null;
  return <div role="status" aria-live="polite" className={'alert ' + (failed.length ? 'err' : 'warn')} style={{ margin: '8px 12px 0', borderRadius: 10 }}>
    <Icon n={online ? 'refresh' : 'alert'} s={16} />
    <div style={{ flex: 1 }}>
      {!online && <div><b>Нет связи.</b> Можно работать с сегодняшними визитами — всё сохранится на телефоне в зашифрованном виде и отправится само.</div>}
      {showingCopyFrom && <div className="small">Показана копия от {new Date(showingCopyFrom).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}.</div>}
      {pending.length > 0 && <div className="small">Ждут отправки: {pending.length}{online ? ' — отправляем…' : ''}</div>}
      {failed.length > 0 && <div className="small">Не принято сервером: {failed.length} — <button className="sm ghost" onClick={() => setOpen(!open)}>подробнее</button></div>}
      {open && failed.map((f) => <div key={f.id} className="small" style={{ marginTop: 4 }}><b>{f.label}</b>: {f.error} <button className="sm ghost" onClick={async () => { if (await ui.ask(`Удалить с телефона: ${f.label}? Данные не были приняты сервером.`, { confirmText: 'Удалить' }) !== null) discard(f.id); }}>удалить</button></div>)}
    </div>
    {online && pending.length > 0 && <button className="sm" onClick={() => flush().then(() => onSent())}>Отправить</button>}
  </div>;
}

function Today({ h }: { h: ReturnType<typeof useLoad<any>> }) {
  const ui = useUi();
  if (h.error) return <ErrorBox msg={h.error} retry={h.reload} />;
  if (!h.data) return <Loading rows={6} />;
  const x = h.data;
  return <>
    {x.next && <Card className="tight"><div className="small muted">Следующий визит</div>
      <div className="row" style={{ marginTop: 4 }}><span className="pill-time">{time(x.next.scheduled_start)}</span><div style={{ flex: 1 }}><b>{x.next.patient_name}</b><div className="small muted">{d(x.next.scheduled_start)} · {x.next.district ?? ''} {x.next.address ?? ''}</div></div>
        {(x.next.risk_level ?? 1) >= 2 && <Badge kind="bad">риск {x.next.risk_level}</Badge>}</div></Card>}
    {x.warnings.length > 0 && <div className="alert warn" role="alert"><Icon n="alert" /><div>{x.warnings.map((w: any) => <div key={w.sessionId}><b>{w.patient}</b>{w.redFlags ? ` — ${w.redFlags}` : ''}{w.precautions ? ` · ${w.precautions}` : ''}</div>)}</div></div>}
    <Card title={`Сегодня · ${x.today.length}`}>
      {!x.today.length ? <Empty text="Сегодня визитов нет" icon="calendar" /> : x.today.map((s: any) => <div key={s.id} className="list-item" onClick={() => (location.hash = `/pro/session/${s.id}`)} style={{ cursor: 'pointer' }}>
        <span className="pill-time">{time(s.scheduled_start)}</span><div style={{ flex: 1 }}><b>{s.patient_name}</b><div className="small muted">#{s.seq}/{s.sessions_planned} · {s.district ?? ''}</div></div>
        {s.status === 'completed' ? <Badge kind="ok">отчёт</Badge> : s.actual_start ? <Badge kind="info">идёт</Badge> :
          <button className="sm primary" onClick={async (e) => { e.stopPropagation(); const at = new Date().toISOString(); try { await api.post(`/dispatch/sessions/${s.id}/start`, { at }); ui.toast('Визит начат', 'ok'); h.reload(); } catch (er) { if (isNetworkError(er)) { await enqueue({ method: 'POST', url: `/dispatch/sessions/${s.id}/start`, body: { at }, label: `Начало визита: ${s.patient_name}` }, `start:${s.id}`); ui.toast('Нет связи: время начала сохранено и отправится позже', 'ok'); } else ui.toast(errText(er), 'err'); } }}><Icon n="play" s={14} />Начать</button>}</div>)}
    </Card>
    {x.reportsDue.length > 0 && <Card title={`Заполнить отчёт · ${x.reportsDue.length}`}>{x.reportsDue.map((s: any) => <div key={s.id} className="list-item" onClick={() => (location.hash = `/pro/session/${s.id}`)} style={{ cursor: 'pointer' }}>
      <Icon n="file" /><div style={{ flex: 1 }}>{s.patient_name}<div className="small muted">{dt(s.scheduled_start)} · #{s.seq}</div></div>{s.report_status === 'draft' && <Badge kind="warn">черновик</Badge>}<Icon n="chevronR" /></div>)}</Card>}
    <Card title="Неделя">{!x.week.length ? <Empty text="На неделе визитов нет" /> : x.week.map((dday: any) => <div key={dday.day} style={{ marginBottom: 8 }}>
      <div className="small muted">{new Date(dday.day + 'T12:00:00Z').toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })} · {dday.sessions}</div>
      {dday.items.map((i: any) => <div key={i.id} className="small">{i.time} — {i.patient} <span className="muted">{i.district ?? ''}</span></div>)}</div>)}</Card>
    <div className="grid g2">
      <div className="kpi"><div className="l">Начислено в этом месяце</div><div className="v">{kzt(x.money.monthAccruedMinor)}</div></div>
      <div className="kpi"><div className="l">Ожидаемая выплата</div><div className="v">{kzt(x.money.expectedPayoutMinor)}</div></div>
      <div className="kpi"><div className="l">Активные курсы</div><div className="v">{x.activeCourses}</div></div>
      <div className="kpi" onClick={() => (location.hash = '/pro/offers')}><div className="l">Новые назначения</div><div className="v">{x.newOffers}</div></div>
    </div>
  </>;
}

function ProPatients() {
  const { data, error } = useLoad(() => pget('/pro/patients'));
  const ui = useUi();
  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Loading />;
  return <>
    {!data.length ? <Card><Empty text="Нет активных пациентов" icon="users" /></Card> : data.map((p: any) => <Card key={p.course_id} className="tight">
      <div className="row"><b style={{ flex: 1 }}>{p.full_name}</b>{(p.risk_level ?? 1) >= 2 && <Badge kind="bad">риск {p.risk_level}</Badge>}</div>
      <div className="small muted">{p.service_name} · {p.district ?? ''} {p.address ?? ''}</div>
      <div className="row" style={{ marginTop: 6 }}><div style={{ flex: 1 }}><ProgressBar value={p.sessions_done} max={p.sessions_planned} /></div><span className="small">{p.sessions_done}/{p.sessions_planned}</span></div>
      {p.next_session && <div className="small" style={{ marginTop: 4 }}>Следующий визит: {dt(p.next_session)}</div>}
      <button className="sm" style={{ marginTop: 8 }} onClick={async () => { const q = await ui.ask('Вопрос клиническому руководителю', { placeholder: 'Опишите ситуацию', required: true, confirmText: 'Отправить' }); if (q) { try { await api.post('/pro/supervision', { patientId: p.id, question: q }); ui.toast('Запрос супервизии отправлен', 'ok'); } catch (e) { ui.toast(errText(e), 'err'); } } }}><Icon n="help" s={14} />Запросить супервизию</button>
    </Card>)}
  </>;
}

function Offers({ onChange }: { onChange: () => void }) {
  const { data, reload, error } = useLoad(() => api.get('/pro/offers'));
  const ui = useUi();
  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Loading />;
  return <>{!data.length ? <Card><Empty text="Новых предложений нет" icon="briefcase" /></Card> : data.map((o: any) => <Card key={o.id} className="tight">
    <div className="row"><b style={{ flex: 1 }}>{o.rehab_type}</b><Badge kind={o.risk_level >= 2 ? 'warn' : ''}>риск {o.risk_level}</Badge>{o.needs_supervision && <Badge kind="info">супервизия</Badge>}</div>
    <div className="small muted" style={{ margin: '4px 0' }}>{o.district ?? 'район —'} · с {d(o.start_date)} в {o.session_time?.slice(0, 5)} · {o.sessions_count} × {o.session_minutes} мин{o.age_decade ? ` · возраст ~${o.age_decade}+` : ''}</div>
    <div className="big">{kzt(o.payout_per_session_minor)} <span className="small muted">за занятие · всего {kzt(o.payout_per_session_minor * o.sessions_count)}</span></div>
    {o.status === 'offered' ? <div className="row" style={{ marginTop: 8 }}><button className="primary" onClick={async () => { try { await api.post(`/pro/offers/${o.id}/accept`); ui.toast('Принято. Ждёт подтверждения координатора', 'ok'); reload(); onChange(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Принять</button>
      <button onClick={async () => { await api.post(`/pro/offers/${o.id}/decline`); reload(); onChange(); }}>Отклонить</button></div> : <div style={{ marginTop: 6 }}><Badge kind="warn">Принято — ждёт подтверждения</Badge></div>}
    <p className="small muted" style={{ marginBottom: 0 }}>Данные пациента откроются после подтверждения назначения.</p>
  </Card>)}</>;
}

function Money() {
  const { data } = useLoad(() => api.get('/pro/accruals'));
  if (!data) return <Loading />;
  const byMonth = new Map<string, number>();
  for (const a of data.items) { const m = String(a.scheduled_start ?? a.created_at).slice(0, 7); byMonth.set(m, (byMonth.get(m) ?? 0) + a.amount_minor); }
  return <>
    <div className="grid g2"><div className="kpi"><div className="l">Всего начислено</div><div className="v">{kzt(data.totalMinor)}</div></div>
      <div className="kpi"><div className="l">Ожидает выплаты</div><div className="v">{kzt(data.items.filter((a: any) => a.status !== 'paid').reduce((s: number, a: any) => s + a.amount_minor, 0))}</div></div></div>
    <Card title="По месяцам">{[...byMonth.entries()].map(([m, v]) => <div key={m} className="row"><span style={{ flex: 1 }}>{m}</span><b className="num">{kzt(v)}</b></div>)}</Card>
    <Card title="Начисления">{!data.items.length ? <Empty text="Начислений пока нет" /> : data.items.slice(0, 40).map((a: any) => <div key={a.id} className="list-item"><div style={{ flex: 1 }}>{a.scheduled_start ? dt(a.scheduled_start) : d(a.created_at)}<div className="small muted">{a.seq ? `занятие #${a.seq}` : 'за курс'}</div></div><b className="num">{kzt(a.amount_minor)}</b><Badge kind={a.status === 'paid' ? 'ok' : ''}>{({ accrued: 'начислено', approved: 'в ведомости', paid: 'выплачено', reversed: 'сторно' } as any)[a.status]}</Badge></div>)}</Card>
  </>;
}

function ProProfile({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const { data, reload, error } = useLoad(() => api.get(`/specialists/${me.specialistId}/profile`));
  const avail = useLoad(() => api.get(`/dispatch/specialists/${me.specialistId}/availability`));
  const ui = useUi();
  const [edit, setEdit] = useState<any>(null);
  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Loading />;
  const photo = data.documents.find((x: any) => x.kind === 'photo');
  const upload = async (kind: string, title: string, file: File) => {
    const b64 = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(file); });
    try { await api.post(`/specialists/${me.specialistId}/documents`, { kind, title, file: { base64: b64, mime: file.type } }); ui.toast('Загружено', 'ok'); reload(); } catch (e) { ui.toast(errText(e), 'err'); }
  };
  const W = ['', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  return <>
    <Card><div className="row">
      {photo ? <img src={`/api/v1/specialists/documents/${photo.id}/file`} alt="Фото" style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 12 }} /> : <div style={{ width: 72, height: 72, borderRadius: 12, background: 'var(--brand-100)', display: 'grid', placeItems: 'center' }}><Icon n="user" s={32} /></div>}
      <div style={{ flex: 1 }}><b className="big">{data.full_name}</b><div className="small muted">{({ instructor: 'Инструктор', physical_therapist: 'Физический терапевт', physician: 'Врач', speech_therapist: 'Логопед' } as any)[data.profession]} · {data.branch_name}</div>
        <div className="row" style={{ marginTop: 4 }}><Badge kind="brand">TURA {data.tura_level}</Badge><Badge>допуск по риску {data.max_risk_level}</Badge></div></div></div>
      <label className="btn sm" style={{ marginTop: 10, display: 'inline-flex' }}>Загрузить фото<input type="file" accept="image/png,image/jpeg" hidden onChange={(e) => e.target.files?.[0] && upload('photo', 'Фото профиля', e.target.files[0])} /></label>
    </Card>
    <Card title="О себе" actions={<button className="sm" onClick={() => setEdit(edit ? null : { education: data.education ?? '', experienceYears: data.experience_years ?? '', bio: data.bio ?? '', districts: data.districts.join(', '), languages: data.languages })}>{edit ? 'Отмена' : 'Изменить'}</button>}>
      {edit ? <>
        <label>Образование<textarea value={edit.education} onChange={(e) => setEdit({ ...edit, education: e.target.value })} /></label>
        <label>Опыт, лет<input type="number" value={edit.experienceYears} onChange={(e) => setEdit({ ...edit, experienceYears: e.target.value })} /></label>
        <label>Районы работы (через запятую)<input value={edit.districts} onChange={(e) => setEdit({ ...edit, districts: e.target.value })} /></label>
        <div className="row">{['ru', 'kk', 'en'].map((l) => <label key={l} className="chip"><input type="checkbox" style={{ width: 18, minHeight: 18 }} checked={edit.languages.includes(l)} onChange={(e) => setEdit({ ...edit, languages: e.target.checked ? [...edit.languages, l] : edit.languages.filter((x: string) => x !== l) })} />{l.toUpperCase()}</label>)}</div>
        <label>О себе<textarea value={edit.bio} onChange={(e) => setEdit({ ...edit, bio: e.target.value })} /></label>
        <button className="primary" onClick={async () => { try { await api.put(`/specialists/${me.specialistId}/profile`, { education: edit.education || undefined, bio: edit.bio || undefined, experienceYears: edit.experienceYears === '' ? undefined : Number(edit.experienceYears), districts: edit.districts.split(',').map((s: string) => s.trim()).filter(Boolean), languages: edit.languages }); setEdit(null); reload(); ui.toast('Сохранено', 'ok'); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сохранить</button>
      </> : <div className="small stack"><div><b>Образование:</b> {data.education ?? '—'}</div><div><b>Опыт:</b> {data.experience_years ?? '—'} лет</div><div><b>Районы:</b> {data.districts.join(', ') || '—'}</div><div><b>Языки:</b> {data.languages.join(', ').toUpperCase()}</div>{data.bio && <div>{data.bio}</div>}</div>}
    </Card>
    <Card title="Компетенции и допуски"><p className="small muted">Подтверждает медицинский руководитель. Просмотр учебных материалов допуск не даёт.</p>
      {data.competencies.map((c: any) => <div key={c.competency_code} className="list-item"><span style={{ flex: 1 }}>{c.name}</span><Badge kind={c.state === 'valid' ? 'ok' : c.state === 'pending' ? 'warn' : 'bad'}>{({ valid: 'подтверждена', pending: 'на проверке', expiring: 'истекает', expired: 'истекла' } as any)[c.state]}{c.valid_until ? ` до ${d(c.valid_until)}` : ''}</Badge></div>)}
      <RequestCompetency catalog={data.catalog.filter((c: any) => !data.competencies.some((x: any) => x.competency_code === c.code))} spId={me.specialistId!} onDone={reload} />
    </Card>
    <Card title="Документы и сертификаты">{data.documents.filter((x: any) => x.kind !== 'photo').map((x: any) => <div key={x.id} className="list-item"><Icon n="file" /><div style={{ flex: 1 }}>{x.title}<div className="small muted">{x.issuer ?? ''} {x.valid_until ? `· до ${d(x.valid_until)}` : ''}</div></div>{x.verified_at ? <Badge kind="ok">проверен</Badge> : <Badge>на проверке</Badge>}</div>)}
      <label className="btn sm">Загрузить сертификат (PDF/JPG)<input type="file" accept="application/pdf,image/png,image/jpeg" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const title = await ui.ask('Название документа', { placeholder: 'Например: Сертификат PNF, уровень 1', required: true }); if (title) upload('certificate', title, f); }} /></label></Card>
    <Card title="Доступность">{!avail.data ? <Loading /> : <>
      <div className="small">{avail.data.defaultHours ? 'Рабочие часы не заданы — по умолчанию Пн–Сб 08:00–20:00' : avail.data.hours.map((h: any) => `${W[h.weekday]} ${h.start.slice(0, 5)}–${h.end.slice(0, 5)}`).join(' · ')}</div>
      <div className="small muted">Время на дорогу между визитами: {avail.data.travelBufferMinutes} мин</div>
      <h3>Отпуска и выходные</h3>{avail.data.timeOff.map((t: any) => <div key={t.id} className="small">{d(t.starts_at)} — {d(t.ends_at)} · {t.kind}</div>)}
      <TimeOff spId={me.specialistId!} onDone={avail.reload} /></>}</Card>
    {data.clearanceHistory.length > 0 && <Card title="История аттестации">{data.clearanceHistory.map((h: any) => <div key={h.id} className="small">{d(h.at)}: {h.from_level} → <b>{h.to_level}</b>, риск {h.from_max_risk} → {h.to_max_risk} · {h.reason} ({h.decided_by_name})</div>)}</Card>}
    <div className="row"><a className="btn" href="#/account"><Icon n="key" s={16} />Безопасность</a><button className="danger" onClick={async () => { const n = (await outbox().catch(() => [])).length; if (n && await ui.ask(`На телефоне ${n} неотправленных действий (отчёты, отметки визитов). После выхода они будут удалены. Сначала подключитесь к интернету, чтобы они отправились.`, { confirmText: 'Выйти и удалить' }) === null) return; await api.post('/auth/logout').catch(() => {}); onLogout(); }}><Icon n="logout" s={16} />Выйти</button></div>
  </>;
}

function RequestCompetency({ catalog, spId, onDone }: { catalog: any[]; spId: string; onDone: () => void }) {
  const [c, setC] = useState(''); const ui = useUi();
  if (!catalog.length) return null;
  return <div className="row" style={{ marginTop: 8 }}><select aria-label="Компетенция" value={c} onChange={(e) => setC(e.target.value)} style={{ flex: 1 }}><option value="">Запросить подтверждение компетенции…</option>{catalog.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</select>
    <button disabled={!c} onClick={async () => { try { await api.post(`/specialists/${spId}/competencies/request`, { code: c }); ui.toast('Запрос отправлен медицинскому руководителю', 'ok'); setC(''); onDone(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Запросить</button></div>;
}

function TimeOff({ spId, onDone }: { spId: string; onDone: () => void }) {
  const [f, setF] = useState({ kind: 'day_off', from: '', to: '' }); const ui = useUi();
  return <div className="grid g2" style={{ marginTop: 8 }}>
    <select aria-label="Вид отсутствия" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="day_off">Выходной</option><option value="vacation">Отпуск</option><option value="sick">Больничный</option><option value="training">Обучение</option><option value="restriction">Ограничение</option></select>
    <span />
    <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="С" /><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="По" />
    <button disabled={!f.from || !f.to} onClick={async () => { try { const r = await api.post(`/dispatch/specialists/${spId}/time-off`, { kind: f.kind, startsAt: `${f.from}T00:00:00+05:00`, endsAt: `${f.to}T23:59:00+05:00` }); ui.toast(r.affectedSessions.length ? `Добавлено. Затронуто визитов: ${r.affectedSessions.length} — координатор перенесёт их` : 'Добавлено', 'ok'); onDone(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Добавить</button>
  </div>;
}

// ── Quick structured report (≤ 90 s) ──
const ASSIST: [string, string][] = [['independent', 'Сам'], ['supervision', 'Наблюдение'], ['minimal', 'Мин.'], ['moderate', 'Умер.'], ['maximal', 'Макс.'], ['dependent', 'Полн.']];
const AIDS: [string, string][] = [['none', 'Без опоры'], ['cane', 'Трость'], ['quad_cane', 'Четырёхопорная'], ['walker', 'Ходунки'], ['rollator', 'Роллатор'], ['wheelchair', 'Коляска'], ['orthosis', 'Ортез']];
const COMPLAINTS: [string, string][] = [['none', 'Нет'], ['pain', 'Боль'], ['dizziness', 'Головокружение'], ['shortness_of_breath', 'Одышка'], ['chest_pain', 'Боль в груди'], ['headache', 'Головная боль'], ['weakness', 'Слабость']];

function Num({ v, set, step = 1, min = 0, max = 999, label }: { v?: number; set: (n?: number) => void; step?: number; min?: number; max?: number; label: string }) {
  return <div className="stepper" aria-label={label}><button type="button" onClick={() => set(Math.max(min, (v ?? 0) - step))}>−</button><input inputMode="numeric" value={v ?? ''} onChange={(e) => set(e.target.value === '' ? undefined : Math.min(max, Number(e.target.value.replace(/\D/g, ''))))} aria-label={label} /><button type="button" onClick={() => set(Math.min(max, (v ?? 0) + step))}>+</button></div>;
}

function SessionReport({ id }: { id: string }) {
  const s = useLoad(() => pget(`/pro/sessions/${id}`), [id]);
  const cfg = useLoad(() => pget(`/pro/sessions/${id}/report-config`), [id]);
  const ui = useUi();
  const [items, setItems] = useState<Record<string, any>>({});
  const [x, setX] = useState<any>({ aids: [], complaints: [] });
  const [txt, setTxt] = useState({ observations: '', familyRecommendations: '', nextPlan: '' });
  const [busy, setBusy] = useState(false); const [started] = useState(Date.now());
  const [ready, setReady] = useState(false); const [restored, setRestored] = useState<number | null>(null);
  useEffect(() => {
    if (!s.data) return;
    if (s.data.structured) { const st = s.data.structured; setItems(Object.fromEntries(st.items.map((i: any) => [i.category, i]))); setX({ ...st, items: undefined }); }
    setTxt({ observations: s.data.observations ?? '', familyRecommendations: s.data.family_recommendations ?? '', nextPlan: s.data.next_plan ?? '' });
    const locked0 = ['submitted', 'confirmed'].includes(s.data.report_status);
    (locked0 ? cacheDel(`draft:${id}`).then(() => null) : cacheGet<any>(`draft:${id}`)).then((c) => { // unsent work left on this phone wins
      if (c) { setItems(c.value.items); setX(c.value.x); setTxt(c.value.txt); setRestored(c.at); }
    }).catch(() => {}).finally(() => setReady(true));
  }, [s.data]);
  useEffect(() => { // autosave to the phone (encrypted) so nothing is lost if the app closes without a connection
    if (!ready || !s.data || ['submitted', 'confirmed'].includes(s.data.report_status)) return;
    const t = setTimeout(() => { cacheSet(`draft:${id}`, { items, x, txt }).catch(() => {}); }, 800);
    return () => clearTimeout(t);
  }, [items, x, txt, ready]);
  const req = useMemo(() => new Set<string>(cfg.data?.required ?? []), [cfg.data]);
  if (s.error) return <ErrorBox msg={s.error} />;
  if (!s.data || !cfg.data) return <Loading rows={8} />;
  const locked = ['submitted', 'confirmed'].includes(s.data.report_status);
  const structured = () => ({ items: Object.values(items), aids: x.aids?.length ? x.aids : undefined, tolerance: x.tolerance, fatigue: x.fatigue, bpBefore: x.bpBefore?.sys && x.bpBefore?.dia ? x.bpBefore : undefined, bpAfter: x.bpAfter?.sys && x.bpAfter?.dia ? x.bpAfter : undefined, hr: x.hr, spo2: x.spo2, complaints: x.complaints?.length ? x.complaints : undefined, painScore: x.painScore });
  const save = async (submit: boolean) => {
    setBusy(true);
    const body = { structured: structured(), observations: txt.observations || undefined, familyRecommendations: txt.familyRecommendations || undefined, nextPlan: txt.nextPlan || undefined, submit };
    try {
      const r = await api.put(`/pro/sessions/${id}/report`, body);
      await cacheDel(`draft:${id}`).catch(() => {}); await discard(`report:${id}`).catch(() => {});
      if (r.safetyAlerts?.length) ui.toast(`Сигнал безопасности: ${r.safetyAlerts.join('; ')}. Врач уведомлён.`, 'err');
      else ui.toast(submit ? `Отчёт отправлен за ${Math.round((Date.now() - started) / 1000)} с` : 'Черновик сохранён на сервере', 'ok');
      if (submit) location.hash = '/pro/today'; else s.reload();
    } catch (e) {
      if (!isNetworkError(e)) { ui.toast(errText(e), 'err'); return; }
      // Offline: queue (replaces an earlier queued version of this report) and warn about safety right away
      await enqueue({ method: 'PUT', url: `/pro/sessions/${id}/report`, body, label: `${submit ? 'Отчёт' : 'Черновик'}: визит #${s.data!.seq}, ${dt(s.data!.scheduled_start)}` }, `report:${id}`);
      const alerts = localSafetyAlerts(body.structured);
      if (alerts.length) await ui.ask(`Нет связи, врач НЕ уведомлён. Опасные показатели: ${alerts.join(', ')}. При угрозе жизни звоните 103, затем позвоните врачу TURA. Отчёт отправится автоматически при появлении связи.`, { confirmText: 'Понятно' });
      else ui.toast(submit ? 'Нет связи: отчёт сохранён на телефоне и отправится автоматически' : 'Нет связи: черновик сохранён на телефоне', 'ok');
      if (submit) location.hash = '/pro/today';
    } finally { setBusy(false); }
  };
  const toggle = (code: string) => setItems((it) => { const n = { ...it }; if (n[code]) delete n[code]; else n[code] = { category: code }; return n; });
  const setItem = (code: string, k: string, v: any) => setItems((it) => ({ ...it, [code]: { ...it[code], [k]: v } }));
  const R = ({ k }: { k: string }) => req.has(k) ? <span style={{ color: 'var(--bad)' }}> *</span> : null;
  const prev = cfg.data.previous?.structured;
  return <>
    <a href="#/pro/today" className="small">← назад</a>
    <h1 style={{ marginTop: 6 }}>Визит #{s.data.seq} · {dt(s.data.scheduled_start)}</h1>
    {(cfg.data.riskLevel ?? 1) >= 2 && <div className="alert warn"><Icon n="alert" />Пациент повышенного риска: обязательны АД до/после и ЧСС{req.has('spo2') ? ', SpO2' : ''}.</div>}
    {s.data.plan && <Card className="tight"><div className="small"><b>План:</b> {s.data.plan.summary}{s.data.plan.precautions && <div style={{ color: 'var(--bad)' }}>Меры: {s.data.plan.precautions}</div>}</div>
      {s.data.goals?.length > 0 && <div className="small" style={{ marginTop: 4 }}><b>Цели:</b> {s.data.goals.map((g: any) => g.text).join('; ')}</div>}</Card>}
    {locked && <div className="alert ok"><Icon n="check" />Отчёт отправлен. Исправления — через клинического руководителя.</div>}
    <fieldset disabled={locked || busy} style={{ border: 0, padding: 0, margin: 0 }}>
      <Card title="Что делали" actions={prev && !locked && !Object.keys(items).length ? <button className="sm" onClick={() => { setItems(Object.fromEntries(prev.items.map((i: any) => [i.category, i]))); setX({ ...x, aids: prev.aids ?? [] }); }}>Как в прошлый раз</button> : null}>
        <div className="cat-grid">{cfg.data.categories.map((c: any) => <button key={c.code} type="button" className={'cat' + (items[c.code] ? ' on' : '')} aria-pressed={!!items[c.code]} onClick={() => toggle(c.code)}>{c.name}</button>)}</div>
        {Object.values(items).map((it: any) => { const name = cfg.data.categories.find((c: any) => c.code === it.category)?.name ?? it.category; return <div key={it.category} className="card tight flat" style={{ marginTop: 8 }}>
          <b>{name}</b>
          <div className="grid g3" style={{ marginTop: 6 }}><label>Мин<Num v={it.minutes} set={(v) => setItem(it.category, 'minutes', v)} step={5} max={240} label="Минуты" /></label>
            <label>Повторы<Num v={it.reps} set={(v) => setItem(it.category, 'reps', v)} max={1000} label="Повторения" /></label>
            {['gait', 'functional'].includes(it.category) && <label>Метры<Num v={it.distanceM} set={(v) => setItem(it.category, 'distanceM', v)} step={10} max={5000} label="Дистанция" /></label>}</div>
          <div className="row">{ASSIST.map(([k, l]) => <button type="button" key={k} className={'chip' + (it.assistance === k ? ' on' : '')} onClick={() => setItem(it.category, 'assistance', k)}>{l}</button>)}</div>
        </div>; })}
      </Card>
      <Card title="Опора и переносимость">
        <div className="row">{AIDS.map(([k, l]) => <button type="button" key={k} className={'chip' + (x.aids?.includes(k) ? ' on' : '')} onClick={() => setX({ ...x, aids: x.aids?.includes(k) ? x.aids.filter((a: string) => a !== k) : [...(x.aids ?? []).filter((a: string) => k !== 'none' && a !== 'none'), k] })}>{l}</button>)}</div>
        <h3>Переносимость</h3><div className="row">{([['good', 'Хорошая'], ['moderate', 'Удовл.'], ['poor', 'Плохая']] as [string, string][]).map(([k, l]) => <button type="button" key={k} className={'chip' + (x.tolerance === k ? ' on' : '')} onClick={() => setX({ ...x, tolerance: k })}>{l}</button>)}</div>
        <div className="grid g2" style={{ marginTop: 8 }}><label>Утомляемость 0–10<Num v={x.fatigue} set={(v) => setX({ ...x, fatigue: v })} max={10} label="Утомляемость" /></label><label>Боль 0–10<Num v={x.painScore} set={(v) => setX({ ...x, painScore: v })} max={10} label="Боль" /></label></div>
      </Card>
      <Card title="Показатели">
        <div className="grid g2">
          <label>АД до<R k="bp" /><div className="row"><input inputMode="numeric" placeholder="сист." value={x.bpBefore?.sys ?? ''} onChange={(e) => setX({ ...x, bpBefore: { ...x.bpBefore, sys: Number(e.target.value) || undefined } })} style={{ width: 80 }} />/<input inputMode="numeric" placeholder="диаст." value={x.bpBefore?.dia ?? ''} onChange={(e) => setX({ ...x, bpBefore: { ...x.bpBefore, dia: Number(e.target.value) || undefined } })} style={{ width: 80 }} /></div></label>
          <label>АД после<R k="bp" /><div className="row"><input inputMode="numeric" placeholder="сист." value={x.bpAfter?.sys ?? ''} onChange={(e) => setX({ ...x, bpAfter: { ...x.bpAfter, sys: Number(e.target.value) || undefined } })} style={{ width: 80 }} />/<input inputMode="numeric" placeholder="диаст." value={x.bpAfter?.dia ?? ''} onChange={(e) => setX({ ...x, bpAfter: { ...x.bpAfter, dia: Number(e.target.value) || undefined } })} style={{ width: 80 }} /></div></label>
          <label>ЧСС<R k="hr" /><input inputMode="numeric" value={x.hr ?? ''} onChange={(e) => setX({ ...x, hr: Number(e.target.value) || undefined })} /></label>
          <label>SpO2, %<R k="spo2" /><input inputMode="numeric" value={x.spo2 ?? ''} onChange={(e) => setX({ ...x, spo2: Number(e.target.value) || undefined })} /></label>
        </div>
        <h3>Жалобы</h3><div className="row">{COMPLAINTS.map(([k, l]) => <button type="button" key={k} className={'chip' + (x.complaints?.includes(k) ? ' on' : '')} onClick={() => setX({ ...x, complaints: x.complaints?.includes(k) ? x.complaints.filter((a: string) => a !== k) : [...(x.complaints ?? []).filter((a: string) => k !== 'none' && a !== 'none'), k] })}>{l}</button>)}</div>
      </Card>
      <Card title="Комментарии (по желанию)">
        <label>Клинические наблюдения<textarea value={txt.observations} onChange={(e) => setTxt({ ...txt, observations: e.target.value })} /></label>
        <label>Рекомендации семье (увидит семья после подтверждения)<textarea value={txt.familyRecommendations} onChange={(e) => setTxt({ ...txt, familyRecommendations: e.target.value })} /></label>
        <label>План следующего занятия<textarea value={txt.nextPlan} onChange={(e) => setTxt({ ...txt, nextPlan: e.target.value })} /></label>
      </Card>
      {!locked && <div className="row" style={{ position: 'sticky', bottom: 70, background: 'var(--bg)', padding: '8px 0' }}>
        <button onClick={() => save(false)}>Черновик</button><button className="primary lg" style={{ flex: 1 }} onClick={() => save(true)} disabled={!Object.keys(items).length}>Отправить отчёт</button></div>}
    </fieldset>
    {!locked && <Card><button className="danger" style={{ width: '100%' }} onClick={async () => { const r = await ui.ask('Остановить занятие и уведомить врача', { placeholder: 'Причина (симптомы, показатели)', required: true, confirmText: 'Остановить' }); if (r) { try { await api.post(`/pro/sessions/${id}/stop`, { reason: r }); ui.toast('Занятие остановлено, врач уведомлён', 'ok'); location.hash = '/pro/today'; } catch (e) { if (!isNetworkError(e)) { ui.toast(errText(e), 'err'); return; } await enqueue({ method: 'POST', url: `/pro/sessions/${id}/stop`, body: { reason: r }, label: `Остановка занятия #${s.data!.seq}` }, `stop:${id}`); await ui.ask('Нет связи — врач НЕ уведомлён. При угрозе жизни звоните 103, затем позвоните врачу TURA по телефону. Остановка будет отправлена автоматически при появлении связи.', { confirmText: 'Понятно' }); location.hash = '/pro/today'; } } }}><Icon n="alert" s={16} />Остановить занятие и уведомить врача</button></Card>}
    {restored && !locked && <p className="small muted">Восстановлено с телефона: несохранённые изменения от {new Date(restored).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}.</p>}
    <p className="small muted">Пока отчёт не отправлен, изменения сохраняются на телефоне в зашифрованном виде. Без связи «Черновик» и «Отправить» ставят отчёт в очередь — он уйдёт сам, когда появится интернет.</p>
  </>;
}

import { useState } from 'react';
import { api, dt, errText, Me } from '../api';
import { useLoad } from '../hooks';

export function Crm({ me, openId }: { me: Me; openId?: string }) {
  const [search, setSearch] = useState('');
  const { data: stages } = useLoad(() => api.get('/crm/stages'));
  const { data: leads, reload, error } = useLoad(() => api.get(`/crm/leads${search ? `?search=${encodeURIComponent(search)}` : ''}`), [search]);
  const [creating, setCreating] = useState(false);
  const canWrite = me.permissions.includes('lead.write');
  return (
    <>
      <div className="row"><h1>CRM · Воронка</h1><span className="spacer" />
        <input placeholder="Поиск: имя или телефон" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 240 }} />
        {canWrite && <button className="primary" onClick={() => setCreating(true)}>+ Заявка</button>}</div>
      {error && <div className="alert err" role="alert">{error}</div>}
      <div className="kanban">
        {(stages ?? []).map((s: any) => {
          const items = (leads ?? []).filter((l: any) => l.stage_code === s.code);
          if (!items.length && ['archive', 'long_term', 'postponed'].includes(s.code)) return null;
          return (
            <div className="col" key={s.code}><h4><span>{s.name}</span><span>{items.length}</span></h4>
              {items.map((l: any) => (
                <div className="lead" key={l.id} onClick={() => (location.hash = `/crm/${l.id}`)}>
                  <b>{l.contact_name}</b><div className="muted small">{l.source_name ?? '—'}{l.partner_name ? ` · ${l.partner_name}` : ''}</div>
                  <div className="muted small">{l.district ?? ''} {l.next_contact_at ? `· контакт ${dt(l.next_contact_at)}` : ''}</div>
                </div>))}
            </div>);
        })}
      </div>
      {creating && <NewLead onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); reload(); location.hash = `/crm/${id}`; }} />}
      {openId && <LeadDrawer id={openId} stages={stages ?? []} me={me} onClose={() => { location.hash = '/crm'; reload(); }} />}
    </>
  );
}

function NewLead({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { data: sources } = useLoad(() => api.get('/crm/sources'));
  const [f, setF] = useState<any>({ contactName: '', phone: '', district: '', sourceCode: 'instagram', preliminaryInfo: '' });
  const [err, setErr] = useState(''); const [dup, setDup] = useState<any>(null);
  const submit = async (force = false) => {
    try { const r = await api.post('/crm/leads', { ...f, force, phone: f.phone || undefined, district: f.district || undefined, preliminaryInfo: f.preliminaryInfo || undefined }); onDone(r.id); }
    catch (e: any) { if (e.status === 409) setDup(e.body.details); else setErr(errText(e)); }
  };
  return (<><div className="scrim" onClick={onClose} /><div className="drawer"><h2>Новая заявка</h2>
    {err && <div className="alert err" role="alert">{err}</div>}
    {dup && <div className="alert err" role="alert">Найдена заявка с тем же телефоном: <a href={`#/crm/${dup.duplicateLeadId}`}>{dup.contactName}</a>. <button onClick={() => submit(true)}>Всё равно создать</button></div>}
    <label>Контактное лицо<input value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} /></label>
    <label>Телефон<input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+7 7__ ___ __ __" /></label>
    <label>Район<input value={f.district} onChange={(e) => setF({ ...f, district: e.target.value })} /></label>
    <label>Источник<select value={f.sourceCode} onChange={(e) => setF({ ...f, sourceCode: e.target.value })}>{(sources ?? []).map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
    <label>Первичная информация (со слов, не медицинская запись)<textarea value={f.preliminaryInfo} onChange={(e) => setF({ ...f, preliminaryInfo: e.target.value })} /></label>
    <div className="row"><button className="primary" disabled={!f.contactName} onClick={() => submit()}>Создать</button><button onClick={onClose}>Отмена</button></div>
  </div></>);
}

function LeadDrawer({ id, stages, me, onClose }: { id: string; stages: any[]; me: Me; onClose: () => void }) {
  const { data: l, reload, error } = useLoad(() => api.get(`/crm/leads/${id}`), [id]);
  const { data: physicians } = useLoad(() => api.get('/admin/physicians'));
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [comm, setComm] = useState(''); const [cons, setCons] = useState({ physicianId: '', at: '' });
  const [pt, setPt] = useState({ fullName: '', birthDate: '' }); const [lost, setLost] = useState('');
  const act = async (fn: () => Promise<any>, ok: string) => { setErr(''); try { await fn(); setMsg(ok); reload(); } catch (e) { setErr(errText(e)); } };
  const canWrite = me.permissions.includes('lead.write');
  return (<><div className="scrim" onClick={onClose} /><div className="drawer">
    {error && <div className="alert err" role="alert">{error}</div>}
    {!l ? <p className="muted">Загрузка…</p> : <>
      <div className="row"><h2 style={{ margin: 0 }}>{l.contact_name}</h2><span className="spacer" /><button onClick={onClose}>✕</button></div>
      <p className="muted">{l.phone ?? 'без телефона'} · {l.district ?? 'район не указан'} · создана {dt(l.created_at)}</p>
      {l.referral && <p><span className="badge info">Направление: {l.referral.partner_name} ({l.referral.channel})</span></p>}
      {Object.keys(l.utm ?? {}).length > 0 && <p className="small muted">UTM: {Object.entries(l.utm).map(([k, v]) => `${k}=${v}`).join(', ')}</p>}
      {msg && <div className="alert ok">{msg}</div>}{err && <div className="alert err" role="alert">{err}</div>}
      <label>Этап<select value={l.stage_code} disabled={!canWrite} onChange={(e) => e.target.value !== 'lost' && act(() => api.patch(`/crm/leads/${id}/stage`, { to: e.target.value }), 'Этап обновлён')}>
        {stages.map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
      {canWrite && <div className="row"><input placeholder="Причина отказа" value={lost} onChange={(e) => setLost(e.target.value)} style={{ flex: 1 }} /><button className="danger" disabled={!lost} onClick={() => act(() => api.patch(`/crm/leads/${id}/stage`, { to: 'lost', lostReason: lost }), 'Отмечен отказ')}>Отказ</button></div>}
      {l.preliminary_info && <div className="card"><div className="small muted">Первичная информация</div>{l.preliminary_info}</div>}

      <h3>Консультация</h3>
      {l.consultations.map((c: any) => <div key={c.id} className="small">{dt(c.scheduled_at)} · {c.physician_name} · <span className="badge">{c.status}</span></div>)}
      {canWrite && <div className="row"><select aria-label="Врач для консультации" value={cons.physicianId} onChange={(e) => setCons({ ...cons, physicianId: e.target.value })} style={{ flex: 1 }}><option value="">Врач…</option>{(physicians ?? []).map((p: any) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select>
        <input type="datetime-local" value={cons.at} onChange={(e) => setCons({ ...cons, at: e.target.value })} style={{ flex: 1 }} />
        <button disabled={!cons.physicianId || !cons.at} onClick={() => act(() => api.post(`/crm/leads/${id}/consultations`, { physicianId: cons.physicianId, scheduledAt: new Date(cons.at).toISOString() }), 'Консультация назначена')}>Назначить</button></div>}

      <h3>Пациент</h3>
      {l.patient_id ? <a href={`#/patients/${l.patient_id}`}>Открыть карточку пациента →</a> : me.permissions.includes('patient.write') && <div className="row">
        <input placeholder="ФИО пациента" value={pt.fullName} onChange={(e) => setPt({ ...pt, fullName: e.target.value })} style={{ flex: 2 }} />
        <input type="date" value={pt.birthDate} onChange={(e) => setPt({ ...pt, birthDate: e.target.value })} style={{ flex: 1 }} />
        <button disabled={!pt.fullName} onClick={() => act(() => api.post(`/crm/leads/${id}/patient`, { fullName: pt.fullName, birthDate: pt.birthDate || undefined }), 'Карточка пациента создана')}>Создать карточку</button></div>}

      <h3>Коммуникации</h3>
      {canWrite && <div className="row"><input value={comm} onChange={(e) => setComm(e.target.value)} placeholder="Итог звонка/переписки" style={{ flex: 1 }} />
        <button disabled={!comm} onClick={() => act(async () => { await api.post(`/crm/leads/${id}/communications`, { channel: 'phone', direction: 'out', summary: comm }); setComm(''); }, 'Добавлено')}>Добавить</button></div>}
      {l.communications.map((c: any) => <div key={c.id} className="small" style={{ margin: '6px 0' }}><span className="badge">{c.channel}</span> {dt(c.created_at)} — {c.summary}</div>)}

      <h3>История статусов</h3>
      {l.history.map((h: any) => <div key={h.id} className="small muted">{dt(h.changed_at)} · {h.from_stage ?? '∅'} → <b>{h.to_stage}</b> {h.by_name ? `· ${h.by_name}` : ''} {h.comment ?? ''}</div>)}
    </>}
  </div></>);
}

import { useEffect, useState } from 'react';
import { api, errText, kzt, toMinor, Me } from '../api';
import { useLoad } from '../hooks';

export function Settings({ me }: { me: Me }) {
  const can = (x: string) => me.permissions.includes(x);
  return (<><h1>Настройки</h1>{can('settings.manage') && <><Services /><Weights /></>}{can('users.manage') && <Users />}</>);
}

function Services() {
  const { data, reload } = useLoad(() => api.get('/admin/services'));
  const [edit, setEdit] = useState<Record<string, any>>({}); const [err, setErr] = useState('');
  return (<div className="card"><h2>Услуги и цены</h2><p className="small muted">Цены и выплаты меняются здесь, без изменения кода. Изменения журналируются.</p>{err && <div className="err">{err}</div>}
    <table><thead><tr><th>Услуга</th><th className="num">Занятий</th><th className="num">Цена</th><th className="num">Выплата/занятие</th><th></th></tr></thead><tbody>
      {(data ?? []).map((s: any) => { const e = edit[s.code]; return (<tr key={s.code}><td>{s.name}<div className="small muted">{s.code}</div></td><td className="num">{s.sessions_count}</td>
        <td className="num">{e ? <input value={e.price} onChange={(x) => setEdit({ ...edit, [s.code]: { ...e, price: x.target.value } })} style={{ width: 120 }} /> : kzt(s.price_minor)}</td>
        <td className="num">{e ? <input value={e.payout} onChange={(x) => setEdit({ ...edit, [s.code]: { ...e, payout: x.target.value } })} style={{ width: 120 }} /> : kzt(s.default_payout_per_session_minor)}</td>
        <td>{e ? <button className="primary" onClick={async () => { try { await api.put(`/admin/services/${s.code}`, { priceMinor: toMinor(e.price), defaultPayoutPerSessionMinor: toMinor(e.payout) }); setEdit({ ...edit, [s.code]: undefined }); reload(); } catch (x) { setErr(errText(x)); } }}>Сохранить</button>
          : <button onClick={() => setEdit({ ...edit, [s.code]: { price: s.price_minor / 100, payout: s.default_payout_per_session_minor / 100 } })}>Изменить</button>}</td></tr>); })}
    </tbody></table></div>);
}

function Weights() {
  const { data } = useLoad(() => api.get('/admin/settings'));
  const [w, setW] = useState<any>(null); const [msg, setMsg] = useState('');
  useEffect(() => { const x = data?.find((s: any) => s.key === 'matching.weights'); if (x) setW(x.value); }, [data]);
  if (!w) return null;
  const labels: any = { competence: 'Клиническая компетенция', quality: 'Качество работы', geography: 'География', availability: 'Доступность', continuity: 'Преемственность' };
  return (<div className="card"><h2>Веса Matching Engine</h2>{msg && <div className="okmsg">{msg}</div>}
    <div className="grid g3">{Object.keys(labels).map((k) => <label key={k}>{labels[k]}<input type="number" step="0.05" min="0" value={w[k]} onChange={(e) => setW({ ...w, [k]: Number(e.target.value) })} /></label>)}</div>
    <p className="small muted">Веса нормализуются к 100%. Клинические ограничения (компетенции, допуск по риску, конфликт расписания) не зависят от весов.</p>
    <button className="primary" onClick={async () => { await api.put('/admin/settings/matching.weights', { value: w }); setMsg('Сохранено'); }}>Сохранить</button></div>);
}

function Users() {
  const { data, reload } = useLoad(() => api.get('/admin/users'));
  const [f, setF] = useState({ fullName: '', email: '', password: '', role: 'sales_manager' }); const [err, setErr] = useState('');
  const roles = ['sales_manager', 'regional_manager', 'finance_manager', 'marketing_manager', 'partnership_manager', 'clinical_supervisor', 'physician', 'medical_director', 'instructor', 'physical_therapist', 'speech_therapist', 'auditor', 'technical_administrator'];
  return (<div className="card"><h2>Пользователи и роли</h2>{err && <div className="err">{err}</div>}
    <table><tbody>{(data ?? []).map((u: any) => <tr key={u.id}><td>{u.full_name}<div className="small muted">{u.email}</div></td><td className="small">{u.roles.map((r: any) => r.role).join(', ')}</td>
      <td>{u.is_active ? <button className="danger" onClick={async () => { if (confirm('Деактивировать и завершить все сессии?')) { await api.post(`/admin/users/${u.id}/deactivate`); reload(); } }}>Отключить</button> : <span className="badge">отключён</span>}</td></tr>)}</tbody></table>
    <div className="row" style={{ marginTop: 10 }}><input placeholder="ФИО" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} style={{ flex: 1 }} />
      <input placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} style={{ flex: 1 }} />
      <input placeholder="Пароль (≥10)" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} style={{ flex: 1 }} />
      <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} style={{ flex: 1 }}>{roles.map((r) => <option key={r}>{r}</option>)}</select>
      <button onClick={async () => { try { await api.post('/admin/users', { fullName: f.fullName, email: f.email, password: f.password, roles: [{ role: f.role }] }); setF({ ...f, fullName: '', email: '', password: '' }); reload(); } catch (e) { setErr(errText(e)); } }}>Создать</button></div>
    <p className="small muted">Профиль специалиста (компетенции, районы, допуск по риску) — пока через API/сид; экран в плане.</p></div>);
}

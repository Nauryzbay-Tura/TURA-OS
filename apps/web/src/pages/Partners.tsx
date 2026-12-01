import { useState } from 'react';
import { api, d, errText, kzt, Me } from '../api';
import { useLoad } from '../hooks';

export function Partners({ me }: { me: Me }) {
  const can = (x: string) => me.permissions.includes(x);
  const { data, reload } = useLoad(() => (can('partner.read') ? api.get('/partners') : Promise.resolve([])));
  const { data: attr } = useLoad(() => (can('analytics.marketing') ? api.get('/marketing/attribution') : Promise.resolve([])));
  const [f, setF] = useState({ name: '', category: 'neurologist', model: 'medical', contact: '' }); const [err, setErr] = useState('');
  return (<><h1>TURA Connect · Партнёры</h1>
    <p className="demo-note">Автоматические выплаты врачам за направление пациентов не реализуются. Финансовые условия партнёра выключены по умолчанию и включаются только владельцем после юридического подтверждения.</p>
    {can('partner.read') && <div className="card" style={{ marginTop: 12 }}><h2>Партнёрская сеть</h2>{err && <div className="err">{err}</div>}
      <table><thead><tr><th>Партнёр</th><th>Модель</th><th>Код / ссылка</th><th>Статус</th><th className="num">Направлений</th><th className="num">Курсов</th><th>Фин. условия</th></tr></thead><tbody>
        {(data ?? []).map((p: any) => <tr key={p.id}><td>{p.name}<div className="small muted">{p.category}</div></td><td>{p.model}</td>
          <td className="small"><code>{p.referral_code}</code><div className="muted">/api/v1/public/referral · код {p.referral_code}</div></td><td><span className="badge">{p.status}</span></td>
          <td className="num">{p.referrals}</td><td className="num">{p.converted}</td><td>{p.financial_terms_enabled ? <span className="badge warn">включены</span> : <span className="badge">выкл.</span>}</td></tr>)}
      </tbody></table>
      {can('partner.write') && <div className="row" style={{ marginTop: 10 }}><input placeholder="Название / ФИО" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} style={{ flex: 2 }} />
        <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} style={{ flex: 1 }}>{['neurologist', 'reflexologist', 'neurosurgeon', 'rehab_physician', 'gp', 'geriatrician', 'speech_therapist', 'nursing_service', 'clinic', 'hospital', 'rehab_center', 'equipment', 'community', 'marketing_agent'].map((c) => <option key={c}>{c}</option>)}</select>
        <select value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} style={{ flex: 1 }}><option value="medical">медицинский</option><option value="institutional">институциональный</option><option value="marketing">маркетинговый</option></select>
        <button disabled={!f.name} onClick={async () => { try { await api.post('/partners', f); setF({ ...f, name: '' }); reload(); } catch (e) { setErr(errText(e)); } }}>Добавить</button></div>}
    </div>}
    {can('analytics.marketing') && <div className="card"><h2>Атрибуция (агрегаты, без персональных данных)</h2>
      <table><thead><tr><th>Источник</th><th>Кампания</th><th>Контент</th><th className="num">Заявки</th><th className="num">Консультации</th><th className="num">Курсы</th><th className="num">Стоимость курсов</th></tr></thead><tbody>
        {(attr ?? []).map((a: any, i: number) => <tr key={i}><td>{a.source}</td><td>{a.campaign}</td><td>{a.content}</td><td className="num">{a.leads}</td><td className="num">{a.consultations}</td><td className="num">{a.courses}</td><td className="num">{kzt(a.course_value_minor)}</td></tr>)}</tbody></table></div>}
  </>);
}

export function PartnerPortal() {
  const { data: me } = useLoad(() => api.get('/partner/me'));
  const { data: refs } = useLoad(() => api.get('/partner/referrals'));
  const link = me ? `${location.origin}/#/r/${me.referral_code}` : '';
  return (<div className="mobile"><h1>Кабинет партнёра</h1>
    {me && <div className="card"><b>{me.name}</b><div className="muted">{me.category}</div>
      <p>Ваш код направления: <code className="big">{me.referral_code}</code></p>
      <p className="small muted">Персональная ссылка и QR-код: {link} (страница приёма направления — в плане, сейчас приём через API).</p></div>}
    <div className="card"><h2>Мои направления</h2>
      {(refs ?? []).length === 0 && <p className="muted">Пока нет направлений.</p>}
      <table><tbody>{(refs ?? []).map((r: any) => <tr key={r.id}><td>{d(r.created_at)}</td><td>{r.contact_initial}</td><td>{r.status}</td></tr>)}</tbody></table>
      <p className="small muted">Отображается только обобщённый статус. Медицинские сведения передаются партнёру только по отдельному согласию пациента.</p></div>
  </div>);
}

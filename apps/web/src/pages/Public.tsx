import { useState } from 'react';
import { ApiError } from '../api';

/** Public pages: referral landing (/r/<code>) and self-request (/request). Minimal data, explicit consent, no tracking. */
async function post(url: string, body: unknown) {
  const r = await fetch('/api/v1' + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, j);
  return j;
}

function Form({ title, lead, onSubmit }: { title: string; lead: string; onSubmit: (b: { contactName: string; phone: string }) => Promise<void> }) {
  const [name, setName] = useState(''); const [phone, setPhone] = useState(''); const [consent, setConsent] = useState(false);
  const [done, setDone] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  return <div style={{ minHeight: '100vh', background: 'var(--bg)' }}>
    <header style={{ background: '#fff', borderBottom: '1px solid var(--line)', padding: '14px 18px' }}><img src="/tura-logo.png" alt="TURA Rehabilitation" style={{ height: 40 }} /></header>
    <main className="family" style={{ maxWidth: 520, margin: '0 auto', padding: 18 }}>
      <h1 style={{ fontSize: 26 }}>{title}</h1><p className="muted">{lead}</p>
      {done ? <div className="card"><h2>Спасибо!</h2><p>{done}</p></div> :
        <form className="card" onSubmit={async (e) => { e.preventDefault(); setErr(''); setBusy(true); try { await onSubmit({ contactName: name, phone }); setDone('Координатор TURA свяжется с вами в ближайшее рабочее время.'); } catch (x) { setErr(x instanceof ApiError && x.status === 429 ? 'Слишком много попыток. Попробуйте позже.' : 'Не удалось отправить. Проверьте данные или позвоните нам.'); } finally { setBusy(false); } }}>
          {err && <div className="alert err">{err}</div>}
          <label>Как к вам обращаться<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required /></label>
          <label>Телефон<input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="+7 7__ ___ __ __" required /></label>
          <label className="row" style={{ color: 'var(--ink)', alignItems: 'flex-start' }}><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ width: 22, minHeight: 22, marginTop: 2 }} required />
            <span>Я согласен(на) на обработку моих персональных данных TURA Rehabilitation для связи по моему обращению.</span></label>
          <p className="small muted">Пожалуйста, не указывайте здесь диагнозы и медицинские сведения — врач уточнит всё на консультации.</p>
          <button className="primary lg" style={{ width: '100%' }} disabled={!consent || busy}>Отправить</button>
        </form>}
    </main>
  </div>;
}

const utm = () => Object.fromEntries([...new URLSearchParams(location.search)].filter(([k]) => k.startsWith('utm_')).map(([k, v]) => [k, v.slice(0, 100)]));

export const PublicReferral = ({ code }: { code: string }) => <Form title="Запись в TURA Rehabilitation" lead="Вас направил врач-партнёр TURA. Оставьте контакты — мы перезвоним и подберём время консультации."
  onSubmit={(b) => post('/public/referral', { code, ...b, consentPersonalData: true, utm: { ...utm(), channel: new URLSearchParams(location.search).get('utm_medium') === 'qr' ? 'qr' : 'link' } })} />;

export const PublicRequest = () => <Form title="Выездная нейрореабилитация на дому" lead="Оставьте контакты — координатор TURA перезвонит, ответит на вопросы и запишет на консультацию врача."
  onSubmit={(b) => post('/public/request', { ...b, consentPersonalData: true, utm: utm() })} />;

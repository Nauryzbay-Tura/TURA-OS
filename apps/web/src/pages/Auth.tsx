import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, errText, Me } from '../api';
import { ErrorBox, Icon, useUi } from '../ui/kit';

const Frame = ({ children }: { children: React.ReactNode }) => (
  <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'linear-gradient(160deg, #1f3b00, #2f5410)', padding: 16 }}>
    <div className="card" style={{ width: 'min(400px, 100%)', padding: 24 }}>
      <img src="/tura-logo.png" alt="TURA Rehabilitation" style={{ width: 170, display: 'block', marginBottom: 6 }} />
      <div className="muted small" style={{ marginBottom: 18 }}>TURA OS · Встань. Иди. Живи.</div>
      {children}
    </div>
  </div>
);

export function Login({ onIn }: { onIn: () => void }) {
  const ui = useUi();
  const [step, setStep] = useState<'pw' | 'mfa' | 'reset'>('pw');
  const [email, setEmail] = useState(''); const [pw, setPw] = useState(''); const [code, setCode] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [token, setToken] = useState(''); const [np, setNp] = useState(''); const [ok, setOk] = useState('');
  const run = async (fn: () => Promise<void>) => { setErr(''); setBusy(true); try { await fn(); } catch (x) { setErr(errText(x)); } finally { setBusy(false); } };
  return <Frame>
    {err && <ErrorBox msg={err} />}{ok && <div className="alert ok">{ok}</div>}
    {step === 'pw' && <form onSubmit={(e) => { e.preventDefault(); run(async () => { const r = await api.post('/auth/login', { email, password: pw }); if (r.mfaRequired) setStep('mfa'); else onIn(); }); }}>
      <label>Email<input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" inputMode="email" required /></label>
      <label>Пароль<input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" required /></label>
      <button className="primary lg" style={{ width: '100%' }} disabled={busy}>Войти</button>
      <p className="small" style={{ marginTop: 12 }}><a href="#" onClick={(e) => { e.preventDefault(); setStep('reset'); }}>У меня есть токен восстановления</a></p>
      <p className="demo-note" style={{ marginTop: 12 }}>Демо-стенд: только синтетические данные. Учётные записи — в README.</p>
    </form>}
    {step === 'mfa' && <form onSubmit={(e) => { e.preventDefault(); run(async () => { const r = await api.post('/auth/mfa/verify', { code }); if (r.usedRecoveryCode) ui.toast('Использован резервный код. Сгенерируйте новые в разделе «Безопасность».', 'err'); onIn(); }); }}>
      <p>Введите 6-значный код из приложения-аутентификатора или резервный код.</p>
      <label>Код<input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" inputMode="numeric" autoFocus required /></label>
      <button className="primary lg" style={{ width: '100%' }} disabled={busy}>Подтвердить</button>
    </form>}
    {step === 'reset' && <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api.post('/auth/reset', { token, newPassword: np }); setOk('Пароль изменён. Войдите с новым паролем.'); setStep('pw'); }); }}>
      <p className="small muted">Токен восстановления выдаёт администратор лично. Он одноразовый и действует 24 часа.</p>
      <label>Токен<input value={token} onChange={(e) => setToken(e.target.value)} required /></label>
      <label>Новый пароль (не короче 12 символов)<input type="password" value={np} onChange={(e) => setNp(e.target.value)} autoComplete="new-password" required /></label>
      <div className="row"><button className="primary" disabled={busy}>Сменить пароль</button><button type="button" onClick={() => setStep('pw')}>Назад</button></div>
    </form>}
  </Frame>;
}

export function MfaSetup({ onDone }: { onDone: () => void }) {
  const [data, setData] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [qr, setQr] = useState(''); const [code, setCode] = useState(''); const [err, setErr] = useState(''); const [codes, setCodes] = useState<string[] | null>(null);
  useEffect(() => { api.post('/auth/mfa/setup').then(async (d) => { setData(d); setQr(await QRCode.toDataURL(d.otpauthUri, { margin: 1, width: 200, color: { dark: '#1f3b00' } })); }).catch((e) => setErr(errText(e))); }, []);
  if (codes) return <div>
    <div className="alert ok"><Icon n="check" />Двухфакторная аутентификация включена.</div>
    <p><b>Резервные коды</b> — сохраните их в надёжном месте. Каждый код работает один раз. Они показываются только сейчас.</p>
    <pre style={{ background: 'var(--brand-50)', padding: 12, borderRadius: 8, fontSize: 16, columns: 2 }}>{codes.join('\n')}</pre>
    <button className="primary" onClick={onDone}>Я сохранил коды</button>
  </div>;
  return <div>
    {err && <ErrorBox msg={err} />}
    <ol className="small" style={{ paddingLeft: 18 }}><li>Установите приложение-аутентификатор (Google Authenticator, Microsoft Authenticator и др.).</li><li>Отсканируйте QR-код или введите ключ вручную.</li><li>Введите 6-значный код из приложения.</li></ol>
    {qr && <img src={qr} alt="QR-код для приложения-аутентификатора" style={{ display: 'block', margin: '8px auto' }} />}
    {data && <p className="small" style={{ wordBreak: 'break-all' }}>Ключ: <code>{data.secret}</code></p>}
    <label>Код из приложения<input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" /></label>
    <button className="primary" disabled={code.length !== 6} onClick={async () => { setErr(''); try { const r = await api.post('/auth/mfa/enable', { code }); setCodes(r.recoveryCodes); } catch (e) { setErr(errText(e)); } }}>Включить</button>
  </div>;
}

export const MfaGate = ({ me, onDone }: { me: Me; onDone: () => void }) => <Frame>
  <h2>Нужна двухфакторная аутентификация</h2>
  <p className="small muted">Для роли «{me.roles.map((r) => r.name).join(', ')}» политика организации требует MFA. Без неё доступ к данным закрыт.</p>
  <MfaSetup onDone={onDone} />
  <p className="small" style={{ marginTop: 12 }}><a href="#" onClick={async (e) => { e.preventDefault(); await api.post('/auth/logout'); location.reload(); }}>Выйти</a></p>
</Frame>;

export function PasswordForm({ onDone }: { onDone: () => void }) {
  const [cur, setCur] = useState(''); const [np, setNp] = useState(''); const [np2, setNp2] = useState(''); const [err, setErr] = useState('');
  return <form onSubmit={async (e) => { e.preventDefault(); setErr(''); if (np !== np2) return setErr('Пароли не совпадают'); try { await api.post('/auth/password', { currentPassword: cur, newPassword: np }); onDone(); } catch (x) { setErr(errText(x)); } }}>
    {err && <ErrorBox msg={err} />}
    <label>Текущий пароль<input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required /></label>
    <label>Новый пароль — от 12 символов, буквы и цифры/знаки<input type="password" value={np} onChange={(e) => setNp(e.target.value)} autoComplete="new-password" required /></label>
    <label>Повторите новый пароль<input type="password" value={np2} onChange={(e) => setNp2(e.target.value)} autoComplete="new-password" required /></label>
    <button className="primary">Сменить пароль</button>
    <p className="small muted">После смены все другие сессии будут завершены.</p>
  </form>;
}

export const PasswordGate = ({ onDone }: { onDone: () => void }) => <Frame><h2>Смените временный пароль</h2><PasswordForm onDone={onDone} /></Frame>;

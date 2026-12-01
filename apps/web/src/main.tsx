import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { useRoute } from './hooks';
import './ui.css';
import { api, Me, errText } from './api';
import { Dashboard } from './pages/Dashboard';
import { Crm } from './pages/Crm';
import { Patients, PatientCard } from './pages/Patients';
import { Marketplace } from './pages/Marketplace';
import { Finance } from './pages/Finance';
import { Pro } from './pages/Pro';
import { Family } from './pages/Family';
import { PartnerPortal, Partners } from './pages/Partners';
import { Settings } from './pages/Settings';

function Login({ onIn }: { onIn: () => void }) {
  const [email, setEmail] = useState(''); const [pw, setPw] = useState(''); const [err, setErr] = useState('');
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--brand)' }}>
      <form className="card" style={{ width: 360 }} onSubmit={async (e) => { e.preventDefault(); try { await api.post('/auth/login', { email, password: pw }); onIn(); } catch (x) { setErr(errText(x)); } }}>
        <div style={{ fontWeight: 800, letterSpacing: '.14em', fontSize: 24, color: 'var(--brand)' }}>TURA OS</div>
        <div className="muted small" style={{ marginBottom: 16 }}>Встань. Иди. Живи.</div>
        {err && <div className="err">{err}</div>}
        <label>Email<input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></label>
        <label>Пароль<input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></label>
        <button className="primary" style={{ width: '100%' }}>Войти</button>
        <p className="demo-note" style={{ marginTop: 14 }}>Демо-стенд: только синтетические данные. Учётные записи — в README.</p>
      </form>
    </div>
  );
}

type NavItem = { to: string; label: string; perm?: string[] };
const NAV: NavItem[] = [
  { to: '/', label: 'Дашборд', perm: ['dashboard.read'] },
  { to: '/crm', label: 'CRM · Воронка', perm: ['lead.read'] },
  { to: '/patients', label: 'Пациенты', perm: ['patient.read', 'clinical.read'] },
  { to: '/marketplace', label: 'Маркетплейс', perm: ['assignment.manage', 'assignment.confirm', 'session.confirm'] },
  { to: '/finance', label: 'Финансы', perm: ['finance.read', 'finance.write'] },
  { to: '/partners', label: 'Партнёры', perm: ['partner.read', 'analytics.marketing'] },
  { to: '/pro', label: 'TURA Pro', perm: ['marketplace.participate'] },
  { to: '/family', label: 'TURA Family', perm: ['family.portal'] },
  { to: '/partner', label: 'Кабинет партнёра', perm: ['partner.portal'] },
  { to: '/settings', label: 'Настройки', perm: ['settings.manage', 'users.manage'] },
];

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [route, go] = useRoute();
  const [menu, setMenu] = useState(false);
  const load = () => api.get<Me>('/auth/me').then(setMe).catch(() => setMe(null));
  useEffect(() => { load(); }, []);
  if (me === undefined) return null;
  if (me === null) return <Login onIn={load} />;
  const can = (p?: string[]) => !p || p.some((x) => me.permissions.includes(x));
  const items = NAV.filter((n) => can(n.perm));
  // Specialists/family/partners land on their own cabinet
  const home = items[0]?.to ?? '/';
  const path = route === '/' && !can(NAV[0].perm) ? home : route;
  const [seg, id] = path.split('/').filter(Boolean);
  let page;
  switch (seg) {
    case undefined: page = <Dashboard me={me} />; break;
    case 'crm': page = <Crm me={me} openId={id} />; break;
    case 'patients': page = id ? <PatientCard id={id} me={me} /> : <Patients />; break;
    case 'marketplace': page = <Marketplace me={me} openId={id} />; break;
    case 'finance': page = <Finance />; break;
    case 'partners': page = <Partners me={me} />; break;
    case 'pro': page = <Pro me={me} sessionId={id} />; break;
    case 'family': page = <Family patientId={id} />; break;
    case 'partner': page = <PartnerPortal />; break;
    case 'settings': page = <Settings me={me} />; break;
    default: page = <div className="card">Страница не найдена</div>;
  }
  return (
    <div className="shell">
      <div className="topbar"><button onClick={() => setMenu(!menu)}>☰</button><b style={{ letterSpacing: '.14em' }}>TURA OS</b></div>
      <nav className={'side' + (menu ? ' open' : '')} onClick={() => setMenu(false)}>
        <div className="brand">TURA OS</div>
        <div className="tagline">Встань. Иди. Живи.</div>
        {items.map((n) => <a key={n.to} href={'#' + n.to} className={(n.to === '/' ? path === '/' : path.startsWith(n.to)) ? 'on' : ''}>{n.label}</a>)}
        <div className="me">{me.name}<br /><span style={{ opacity: .7 }}>{me.roles.map((r) => r.name).join(', ')}</span><br />
          <a href="#" onClick={async (e) => { e.preventDefault(); await api.post('/auth/logout'); setMe(null); go('/'); }}>Выйти</a></div>
      </nav>
      <main className="main">{page}</main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

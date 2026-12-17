import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import './ui.css';
import { api, Me, errText } from './api';
import { useRoute } from './hooks';
import { Icon, UiProvider } from './ui/kit';
import { Login, MfaGate, PasswordGate } from './pages/Auth';
import { Dashboard } from './pages/Dashboard';
import { Crm } from './pages/Crm';
import { Patients, PatientCard } from './pages/Patients';
import { Marketplace } from './pages/Marketplace';
import { Finance } from './pages/Finance';
import { Pro } from './pages/Pro';
import { Family } from './pages/Family';
import { PartnerPortal, Partners } from './pages/Partners';
import { Settings } from './pages/Settings';
import { Dispatch } from './pages/Dispatch';
import { Quality } from './pages/Quality';
import { Retention } from './pages/Retention';
import { Units } from './pages/Units';
import { Account } from './pages/Account';
import { PublicReferral, PublicRequest } from './pages/Public';
import { bindUser, cacheGet, cacheSet, isNetworkError, wipe } from './offline';

// App-shell service worker (production builds only): lets TURA Pro open without a connection.
if (import.meta.env.PROD && 'serviceWorker' in navigator) window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });

type NavItem = { to: string; label: string; icon: string; perm?: string[]; group?: string };
const NAV: NavItem[] = [
  { to: '/', label: 'Панель владельца', icon: 'chart', perm: ['dashboard.read'], group: 'Управление' },
  { to: '/crm', label: 'CRM · воронка', icon: 'list', perm: ['lead.read'] },
  { to: '/patients', label: 'Пациенты', icon: 'users', perm: ['patient.read', 'clinical.read'] },
  { to: '/dispatch', label: 'Диспетчеризация', icon: 'calendar', perm: ['assignment.manage', 'assignment.confirm'] },
  { to: '/marketplace', label: 'Маркетплейс', icon: 'briefcase', perm: ['assignment.manage', 'assignment.confirm'] },
  { to: '/retention', label: 'Завершение курсов', icon: 'refresh', perm: ['retention.manage'] },
  { to: '/quality', label: 'Качество', icon: 'shield', perm: ['quality.read'], group: 'Клиника' },
  { to: '/finance', label: 'Финансы', icon: 'wallet', perm: ['finance.read', 'finance.write'], group: 'Деньги и сеть' },
  { to: '/units', label: 'Подразделения', icon: 'building', perm: ['finance.read', 'settings.manage'] },
  { to: '/partners', label: 'Партнёры · Connect', icon: 'link', perm: ['partner.read', 'analytics.marketing'] },
  { to: '/settings', label: 'Настройки', icon: 'settings', perm: ['settings.manage', 'users.manage'], group: 'Система' },
];
const MOBILE_HOME: [string, string][] = [['marketplace.participate', '/pro'], ['family.portal', '/family'], ['partner.portal', '/partner']];

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [route] = useRoute();
  const [menu, setMenu] = useState(false);
  const load = () => api.get<Me>('/auth/me').then(async (m) => {
    setMe(m);
    // Specialists may need the app without a connection: remember who is signed in (encrypted, 24 h)
    if (m.permissions.includes('marketplace.participate')) { await bindUser(m.id).catch(() => {}); cacheSet('me', m).catch(() => {}); }
  }).catch(async (e) => {
    if (isNetworkError(e)) { const c = await cacheGet<Me>('me').catch(() => null); if (c) return setMe(c.value); }
    setMe(null);
  });
  const logout = () => { wipe().catch(() => {}); setMe(null); };
  useEffect(() => { load(); }, []);
  const path = location.pathname;
  if (path.startsWith('/r/')) return <PublicReferral code={decodeURIComponent(path.slice(3))} />;
  if (path === '/request') return <PublicRequest />;
  if (me === undefined) return null;
  if (me === null) return <Login onIn={load} />;
  if (me.mfaSetupRequired) return <MfaGate me={me} onDone={load} />;
  if (me.mustChangePassword) return <PasswordGate onDone={load} />;
  const can = (p?: string[]) => !p || p.some((x) => me.permissions.includes(x));
  const items = NAV.filter((n) => can(n.perm));
  const mobileHome = MOBILE_HOME.find(([p]) => me.permissions.includes(p))?.[1];
  const r = route === '/' && !can(NAV[0].perm) ? (items[0]?.to ?? mobileHome ?? '/account') : route;
  const [seg, id, sub] = r.split('/').filter(Boolean);
  // Mobile-first cabinets have their own shell
  if (seg === 'pro') return <Pro me={me} tab={id} sub={sub} onLogout={logout} />;
  if (seg === 'family') return <Family tab={id} sub={sub} onLogout={logout} />;
  if (seg === 'partner') return <PartnerPortal onLogout={logout} />;
  if (!items.length && mobileHome && seg !== 'account' && seg !== 'partner') { location.hash = mobileHome; return null; }
  let page;
  switch (seg) {
    case undefined: page = <Dashboard me={me} />; break;
    case 'crm': page = <Crm me={me} openId={id} />; break;
    case 'patients': page = id ? <PatientCard id={id} me={me} /> : <Patients />; break;
    case 'dispatch': page = <Dispatch me={me} />; break;
    case 'marketplace': page = <Marketplace me={me} openId={id} />; break;
    case 'retention': page = <Retention me={me} />; break;
    case 'quality': page = <Quality />; break;
    case 'finance': page = <Finance me={me} tab={id} />; break;
    case 'units': page = <Units me={me} />; break;
    case 'partners': page = <Partners me={me} openId={id} />; break;
    case 'settings': page = <Settings me={me} />; break;
    case 'account': page = <Account me={me} reload={load} />; break;
    default: page = <div className="card">Страница не найдена</div>;
  }
  let lastGroup = '';
  return (
    <div className="shell">
      <div className="topbar"><button aria-label="Меню" onClick={() => setMenu(!menu)}><Icon n="menu" /></button><img src="/tura-logo-white.png" alt="TURA" /></div>
      <nav className={'side' + (menu ? ' open' : '')} onClick={() => setMenu(false)} aria-label="Разделы">
        <div className="logo"><img src="/tura-logo-white.png" alt="TURA Rehabilitation" /></div>
        {items.map((n) => {
          const g = n.group && n.group !== lastGroup ? (lastGroup = n.group, <div key={'g' + n.group} className="group">{n.group}</div>) : null;
          return [g, <a key={n.to} href={'#' + n.to} className={(n.to === '/' ? r === '/' : r.startsWith(n.to)) ? 'on' : ''}><Icon n={n.icon} />{n.label}</a>];
        })}
        {mobileHome && <a href={'#' + mobileHome}><Icon n="user" />Мой кабинет</a>}
        <div className="me"><b>{me.name}</b><br /><span style={{ opacity: .7 }}>{me.roles.map((x) => x.name).join(', ')}</span>
          <a href="#/account"><Icon n="key" s={14} />Безопасность и сессии</a>
          <a href="#" onClick={async (e) => { e.preventDefault(); await api.post('/auth/logout'); logout(); }}><Icon n="logout" s={14} />Выйти</a></div>
      </nav>
      <main className="main" id="main">{page}</main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<UiProvider><App /></UiProvider>);
export { errText };

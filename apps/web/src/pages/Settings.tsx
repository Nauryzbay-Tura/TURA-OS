import { useEffect, useState } from 'react';
import { api, can, errText, kzt, Me, toMinor } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, DataTable, ErrorBox, Icon, Loading, Tabs, useUi } from '../ui/kit';

const ROLES = ['owner', 'sales_manager', 'regional_manager', 'finance_manager', 'marketing_manager', 'partnership_manager', 'clinical_supervisor', 'physician', 'medical_director', 'instructor', 'physical_therapist', 'speech_therapist', 'tech_admin'];

export function Settings({ me }: { me: Me }) {
  const tabs: [string, string][] = [
    ...(can(me, 'settings.manage') ? [['services', 'Услуги и цены'], ['matching', 'Подбор специалистов'], ['templates', 'Шаблоны документов'], ['security', 'Безопасность']] as [string, string][] : []),
    ...(can(me, 'users.manage') ? [['users', 'Пользователи']] as [string, string][] : []),
  ];
  const [tab, setTab] = useState(tabs[0]?.[0] ?? 'users');
  return <>
    <div className="page-head"><h1>Настройки</h1></div>
    <Tabs tabs={tabs} value={tab} onChange={setTab} />
    {tab === 'services' && <Services />}{tab === 'matching' && <Weights />}{tab === 'templates' && <Templates />}{tab === 'security' && <Security me={me} />}{tab === 'users' && <Users />}
  </>;
}

function Services() {
  const r = useLoad(() => api.get('/admin/services'));
  const ui = useUi();
  const [edit, setEdit] = useState<Record<string, any>>({});
  return <Card title="Услуги и цены"><p className="small muted">Цены и базовые выплаты меняются без изменения кода. Индивидуальные ставки — «Финансы → Схемы оплаты». Изменения записываются в журнал.</p>
    {r.error ? <ErrorBox msg={r.error} /> : !r.data ? <Loading /> : <table><thead><tr><th>Услуга</th><th className="num">Занятий</th><th className="num">Цена</th><th className="num">Выплата / занятие</th><th /></tr></thead><tbody>
      {r.data.map((s: any) => { const e = edit[s.code]; return <tr key={s.code}><td>{s.name}<div className="small muted">{s.code}</div></td><td className="num">{s.sessions_count}</td>
        <td className="num">{e ? <input value={e.price} onChange={(x) => setEdit({ ...edit, [s.code]: { ...e, price: x.target.value } })} style={{ width: 120 }} aria-label="Цена" /> : kzt(s.price_minor)}</td>
        <td className="num">{e ? <input value={e.payout} onChange={(x) => setEdit({ ...edit, [s.code]: { ...e, payout: x.target.value } })} style={{ width: 120 }} aria-label="Выплата" /> : kzt(s.default_payout_per_session_minor)}</td>
        <td>{e ? <div className="row"><button className="sm primary" onClick={async () => { try { await api.put(`/admin/services/${s.code}`, { priceMinor: toMinor(e.price), defaultPayoutPerSessionMinor: toMinor(e.payout) }); const n = { ...edit }; delete n[s.code]; setEdit(n); r.reload(); ui.toast('Сохранено', 'ok'); } catch (x) { ui.toast(errText(x), 'err'); } }}>Сохранить</button><button className="sm" onClick={() => { const n = { ...edit }; delete n[s.code]; setEdit(n); }}>Отмена</button></div>
          : <button className="sm" onClick={() => setEdit({ ...edit, [s.code]: { price: s.price_minor / 100, payout: s.default_payout_per_session_minor / 100 } })}>Изменить</button>}</td></tr>; })}
    </tbody></table>}
  </Card>;
}

function Weights() {
  const r = useLoad(() => api.get('/admin/settings'));
  const ui = useUi();
  const [w, setW] = useState<any>(null);
  useEffect(() => { const x = r.data?.find((s: any) => s.key === 'matching.weights'); if (x) setW(x.value); }, [r.data]);
  if (!w) return <Loading />;
  const labels: Record<string, string> = { competence: 'Клиническая компетенция', quality: 'Качество работы', geography: 'География', availability: 'Доступность', continuity: 'Преемственность' };
  const sum = Object.keys(labels).reduce((s, k) => s + Number(w[k] || 0), 0);
  return <Card title="Веса подбора специалистов">
    <div className="grid g3">{Object.keys(labels).map((k) => <label key={k}>{labels[k]} <span className="muted small">({sum ? Math.round((w[k] / sum) * 100) : 0}%)</span><input type="number" step="0.05" min="0" value={w[k]} onChange={(e) => setW({ ...w, [k]: Number(e.target.value) })} /></label>)}</div>
    <p className="small muted">Веса нормализуются к 100%. Клинические ограничения (компетенции, допуск по риску, конфликт расписания, отпуск) не взвешиваются — это жёсткие фильтры.</p>
    <button className="primary" onClick={async () => { try { await api.put('/admin/settings/matching.weights', { value: w }); ui.toast('Сохранено', 'ok'); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сохранить</button>
  </Card>;
}

function Templates() {
  const r = useLoad(() => api.get('/documents/templates'));
  const ui = useUi();
  const [e, setE] = useState<any>(null);
  return <Card title="Шаблоны документов">
    <p className="small muted">В PDF/DOCX добавляются логотип TURA, дата, автор, статус и версия. Внутреннее утверждение документа не является электронной цифровой подписью (ЭЦП) — это указывается в документе автоматически.</p>
    {!r.data ? <Loading /> : r.data.map((t: any) => <div key={t.kind} className="list-item" style={{ alignItems: 'flex-start' }}>
      {e?.kind === t.kind ? <div style={{ flex: 1 }}>
        <label>Заголовок<input value={e.title} onChange={(x) => setE({ ...e, title: x.target.value })} /></label>
        <label>Вступление<textarea value={e.intro} onChange={(x) => setE({ ...e, intro: x.target.value })} /></label>
        <label>Заключительный текст<textarea value={e.closing} onChange={(x) => setE({ ...e, closing: x.target.value })} /></label>
        <label>Нижний колонтитул<input value={e.footer} onChange={(x) => setE({ ...e, footer: x.target.value })} /></label>
        <div className="row"><button onClick={() => setE(null)}>Отмена</button><button className="primary" onClick={async () => { try { await api.put(`/documents/templates/${t.kind}`, { title: e.title, intro: e.intro || undefined, closing: e.closing || undefined, footer: e.footer || undefined }); setE(null); r.reload(); ui.toast('Шаблон сохранён', 'ok'); } catch (x) { ui.toast(errText(x), 'err'); } }}>Сохранить</button></div>
      </div> : <><div style={{ flex: 1 }}><b>{t.title}</b><div className="small muted">{t.kind} · {t.footer}</div></div><button className="sm" onClick={() => setE({ ...t })}>Изменить</button></>}
    </div>)}
  </Card>;
}

function Security({ me }: { me: Me }) {
  const r = useLoad(() => api.get('/admin/settings'));
  const ui = useUi(); const owner = me.roles.some((x) => x.code === 'owner');
  if (!r.data) return <Loading />;
  const v = r.data.find((s: any) => s.key === 'security.mfa_required_for_privileged')?.value;
  const on = v === undefined ? true : v === true || v === 'true';
  return <Card title="Политика безопасности">
    <div className="list-item"><div style={{ flex: 1 }}><b>Обязательная двухфакторная аутентификация</b><div className="small muted">Для владельца, финансов, врачей, руководителей и тех. администратора. Без MFA доступ только к настройке MFA.</div></div>
      <Badge kind={on ? 'ok' : 'warn'}>{on ? 'включена' : 'выключена'}</Badge>
      {owner && <button className="sm" onClick={async () => { if (on && await ui.ask('Отключить обязательную MFA? Это снижает защиту медицинских и финансовых данных.', { confirmText: 'Отключить' }) === null) return; try { await api.put('/admin/settings/security.mfa_required_for_privileged', { value: !on }); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>{on ? 'Отключить' : 'Включить'}</button>}</div>
    <div className="small stack" style={{ marginTop: 8 }}>
      <div>Пароль: не короче 12 символов, ≥2 типов символов, без распространённых слов и части email.</div>
      <div>Блокировка: 5 неудачных попыток → 15 минут. Сессия: 12 ч, простой 120 мин.</div>
      <div>Журнал действий неизменяем. Подписанные оценки, подтверждённые отчёты и утверждённые документы защищены от изменения на уровне БД.</div>
    </div>
    <a className="btn sm" href="#/account" style={{ marginTop: 8 }}><Icon n="key" s={14} />Моя безопасность и сессии</a>
  </Card>;
}

function Users() {
  const r = useLoad(() => api.get('/admin/users'));
  const ui = useUi();
  const [f, setF] = useState({ fullName: '', email: '', password: '', role: 'sales_manager' });
  const reset = async (u: any) => { const mfa = await ui.ask(`Выдать токен сброса для ${u.full_name}? Сбросить также MFA?`, { confirmText: 'Да, и MFA', cancelText: 'Только пароль' }); try { const t = await api.post(`/admin/users/${u.id}/reset-token`, { resetMfa: mfa !== null }); await ui.ask(`Токен (показывается один раз, ${t.expiresInHours} ч): ${t.token}`, { confirmText: 'Я передал токен лично' }); } catch (e) { ui.toast(errText(e), 'err'); } };
  return <Card title="Пользователи и роли">
    <DataTable loading={!r.data} rows={r.data ?? []} cols={[
      { key: 'full_name', label: 'Пользователь', render: (u) => <><b>{u.full_name}</b><div className="small muted">{u.email}</div></> },
      { key: 'roles', label: 'Роли', value: (u) => u.roles.map((x: any) => x.role).join(', '), render: (u) => <div className="row">{u.roles.map((x: any) => <Badge key={x.role}>{x.role}</Badge>)}</div> },
      { key: 'mfa_enabled', label: 'MFA', render: (u) => u.mfa_enabled ? <Badge kind="ok">вкл</Badge> : <Badge>нет</Badge> },
      { key: 'is_active', label: '', render: (u) => u.is_active ? <div className="row"><button className="sm" onClick={() => reset(u)}>Сброс доступа</button>
        <button className="sm danger" onClick={async () => { if (await ui.ask(`Деактивировать ${u.full_name} и завершить все сессии?`, { confirmText: 'Деактивировать' }) === null) return; await api.post(`/admin/users/${u.id}/deactivate`); r.reload(); }}>Деактивировать</button></div> : <Badge kind="bad">неактивен</Badge> },
    ]} />
    <h3>Новый пользователь</h3>
    <div className="filters"><input placeholder="ФИО" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /><input placeholder="Email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      <input placeholder="Временный пароль (≥12)" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />
      <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} aria-label="Роль">{ROLES.map((x) => <option key={x}>{x}</option>)}</select>
      <button className="primary" onClick={async () => { try { await api.post('/admin/users', { fullName: f.fullName, email: f.email, password: f.password, roles: [{ role: f.role }] }); setF({ ...f, fullName: '', email: '', password: '' }); r.reload(); ui.toast('Пользователь создан; при первом входе потребуется сменить пароль', 'ok'); } catch (e) { ui.toast(errText(e), 'err'); } }}>Создать</button></div>
  </Card>;
}

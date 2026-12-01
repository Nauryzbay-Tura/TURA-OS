import { useState } from 'react';
import { api, can, d, dt, errText, kzt, Me } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, DataTable, Drawer, Empty, ErrorBox, Icon, Loading, Tabs, useUi } from '../ui/kit';

const CAT: Record<string, string> = { neurologist: 'Невролог', reflexologist: 'Рефлексотерапевт', neurosurgeon: 'Нейрохирург', rehab_physician: 'Врач-реабилитолог', gp: 'Врач общей практики', geriatrician: 'Гериатр', clinic: 'Клиника', hospital: 'Стационар', blogger: 'Блогер', other: 'Другое' };
const KIND: Record<string, string> = { call: 'Звонок', meeting: 'Встреча', message: 'Сообщение', event: 'Мероприятие', negotiation: 'Переговоры', visit: 'Визит' };
const AG: Record<string, string> = { cooperation: 'О сотрудничестве', information_exchange: 'Обмен информацией', marketing_services: 'Маркетинговые услуги', b2b_services: 'B2B-услуги', event: 'Мероприятие' };

/** TURA Connect — partner network CRM. No automatic payments for referrals; commercial agreements locked until legal review. */
export function Partners({ me, openId }: { me: Me; openId?: string }) {
  const [tab, setTab] = useState<'list' | 'analytics' | 'attribution'>('list');
  return <>
    <div className="page-head"><h1>TURA Connect</h1></div>
    <div className="alert info"><Icon n="shield" /><div className="small">Автоматические выплаты врачам за направление пациентов не реализуются. Коммерческие соглашения не могут быть активированы без юридической проверки, подтверждённой владельцем.</div></div>
    <Tabs tabs={[['list', 'Партнёры'], ['analytics', 'Эффективность'], ...(can(me, 'analytics.marketing') ? [['attribution', 'Атрибуция']] as any : [])]} value={tab} onChange={setTab} />
    {tab === 'list' && <List me={me} openId={openId} />}{tab === 'analytics' && <ConnectAnalytics />}{tab === 'attribution' && <Attribution />}
  </>;
}

function List({ me, openId }: { me: Me; openId?: string }) {
  const r = useLoad(() => api.get('/partners'));
  const ui = useUi();
  const [f, setF] = useState<any>(null);
  return <Card actions={can(me, 'partner.write') && <button className="primary sm" onClick={() => setF({ name: '', category: 'neurologist', model: 'medical', contact: '' })}><Icon n="plus" s={14} />Партнёр</button>}>
    {f && <div className="filters"><input placeholder="ФИО / название" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} aria-label="Категория">{Object.entries(CAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} aria-label="Модель"><option value="medical">медицинский</option><option value="institutional">институциональный</option><option value="marketing">маркетинговый</option></select>
      <input placeholder="Контакт" value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} />
      <button className="primary" disabled={!f.name} onClick={async () => { try { await api.post('/partners', f); setF(null); r.reload(); ui.toast('Партнёр добавлен', 'ok'); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сохранить</button><button onClick={() => setF(null)}>Отмена</button></div>}
    {r.error ? <ErrorBox msg={r.error} /> : <DataTable loading={!r.data} rows={r.data ?? []} onRow={(p) => (location.hash = `/partners/${p.id}`)} cols={[
      { key: 'name', label: 'Партнёр', render: (p) => <><b>{p.name}</b><div className="small muted">{CAT[p.category] ?? p.category}{p.organization_name ? ` · ${p.organization_name}` : ''}</div></> },
      { key: 'referral_code', label: 'Код', render: (p) => <code>{p.referral_code}</code> },
      { key: 'manager_name', label: 'Менеджер' }, { key: 'status', label: 'Статус', render: (p) => <Badge kind={p.status === 'active' ? 'ok' : ''}>{p.status}</Badge> },
      { key: 'referrals', label: 'Направлений', num: true }, { key: 'converted', label: 'Начали курс', num: true },
    ]} />}
    <PartnerCard id={openId} me={me} onClose={() => { location.hash = '/partners'; r.reload(); }} />
  </Card>;
}

function PartnerCard({ id, me, onClose }: { id?: string; me: Me; onClose: () => void }) {
  const r = useLoad(() => (id ? api.get(`/partners/${id}`) : Promise.resolve(null)), [id]);
  const ui = useUi(); const write = can(me, 'partner.write'); const owner = me.roles.some((x) => x.code === 'owner');
  const [ix, setIx] = useState({ kind: 'call', summary: '', nextStep: '', nextStepAt: '' });
  const [ag, setAg] = useState<any>(null);
  if (!id) return null;
  const p = r.data;
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); ui.toast(ok, 'ok'); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } };
  return <Drawer open onClose={onClose} title={p?.name ?? 'Партнёр'}>
    {r.error ? <ErrorBox msg={r.error} /> : !p ? <Loading /> : <>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1 }} className="small stack"><div>{CAT[p.category] ?? p.category} · {p.specialty ?? ''}</div><div>{p.organization_name ?? ''} {p.city ?? ''}</div><div>{p.phone ?? ''} {p.email ?? ''}</div>
          <div>Ссылка: <code>{p.link}</code></div>
          <div className="row"><Badge>направлений {p.stats.referrals}</Badge><Badge>консультаций {p.stats.consulted}</Badge><Badge kind="ok">начали курс {p.stats.converted}</Badge></div></div>
        <img src={`/api/v1/partners/${p.id}/qr.svg`} alt={`QR-код направления ${p.referral_code}`} width={120} height={120} style={{ background: '#fff', border: '1px solid var(--line)', borderRadius: 8 }} />
      </div>
      {write && <button className="sm" style={{ marginTop: 8 }} onClick={async () => { const notes = await ui.ask('Заметки о партнёре', { placeholder: p.notes ?? 'Специализация, предпочтения, договорённости', confirmText: 'Сохранить' }); if (notes) run(() => api.patch(`/partners/${p.id}/profile`, { notes }), 'Сохранено'); }}>Заметки</button>}
      {p.notes && <p className="small">{p.notes}</p>}
      <h3>Взаимодействия</h3>
      {write && <Card className="tight flat"><div className="grid g2"><select value={ix.kind} onChange={(e) => setIx({ ...ix, kind: e.target.value })} aria-label="Тип">{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><span /></div>
        <textarea placeholder="Итог контакта" value={ix.summary} onChange={(e) => setIx({ ...ix, summary: e.target.value })} aria-label="Итог" />
        <div className="grid g2"><input placeholder="Следующий шаг" value={ix.nextStep} onChange={(e) => setIx({ ...ix, nextStep: e.target.value })} /><input type="date" value={ix.nextStepAt} onChange={(e) => setIx({ ...ix, nextStepAt: e.target.value })} aria-label="Дата следующего шага" /></div>
        <button className="primary sm" disabled={ix.summary.length < 2} onClick={() => run(async () => { await api.post(`/partners/${p.id}/interactions`, { kind: ix.kind, summary: ix.summary, nextStep: ix.nextStep || undefined, nextStepAt: ix.nextStepAt ? `${ix.nextStepAt}T10:00:00+05:00` : undefined }); setIx({ kind: 'call', summary: '', nextStep: '', nextStepAt: '' }); }, 'Записано; задача на следующий шаг создана')}>Записать</button></Card>}
      {!p.interactions.length ? <div className="small muted">Взаимодействий нет</div> : p.interactions.map((i: any) => <div key={i.id} className="small" style={{ marginBottom: 6 }}><b>{KIND[i.kind]}</b> · {dt(i.happened_at)} · {i.author_name}<div>{i.summary}</div>{i.next_step && <div className="muted">→ {i.next_step}{i.next_step_at ? ` до ${d(i.next_step_at)}` : ''}</div>}</div>)}
      <h3>Соглашения</h3>
      {p.agreements.map((a: any) => <Card key={a.id} className="tight flat"><div className="row"><b style={{ flex: 1 }}>{AG[a.kind]}{a.number ? ` № ${a.number}` : ''}</b>{a.commercial && <Badge kind="warn">коммерческое</Badge>}<Badge kind={a.status === 'active' ? 'ok' : ''}>{a.status}</Badge></div>
        <div className="small muted">{d(a.starts_on)} — {a.ends_on ? d(a.ends_on) : 'бессрочно'}{a.legal_approved_at ? ` · юр. проверка ${d(a.legal_approved_at)} (${a.legal_approved_by_name})` : a.commercial ? ' · юр. проверка не проведена' : ''}</div>
        <div className="row" style={{ marginTop: 6 }}>
          {owner && a.commercial && !a.legal_approved_at && <button className="sm" onClick={async () => { const t = await ui.ask('Введите точно: «Юридическая проверка проведена»', { placeholder: 'Юридическая проверка проведена', required: true, confirmText: 'Подтвердить' }); if (t) run(() => api.post(`/partner-agreements/${a.id}/legal-approve`, { confirmation: t }), 'Юридическая проверка отмечена'); }}>Отметить юр. проверку</button>}
          {write && a.status === 'draft' && <button className="sm primary" onClick={() => run(() => api.post(`/partner-agreements/${a.id}/status`, { status: 'active' }), 'Соглашение активно')}>Активировать</button>}
          {write && a.status === 'active' && <button className="sm" onClick={() => run(() => api.post(`/partner-agreements/${a.id}/status`, { status: 'ended' }), 'Соглашение завершено')}>Завершить</button>}</div></Card>)}
      {write && (!ag ? <button className="sm" onClick={() => setAg({ kind: 'cooperation', number: '', startsOn: new Date().toISOString().slice(0, 10), commercial: false, terms: '' })}><Icon n="plus" s={14} />Соглашение</button> : <Card className="tight flat">
        <select value={ag.kind} onChange={(e) => setAg({ ...ag, kind: e.target.value })} aria-label="Вид">{Object.entries(AG).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <div className="grid g2"><input placeholder="Номер" value={ag.number} onChange={(e) => setAg({ ...ag, number: e.target.value })} /><input type="date" value={ag.startsOn} onChange={(e) => setAg({ ...ag, startsOn: e.target.value })} aria-label="Начало" /></div>
        <label className="row"><input type="checkbox" style={{ width: 18, minHeight: 18 }} checked={ag.commercial} onChange={(e) => setAg({ ...ag, commercial: e.target.checked })} />Содержит финансовые условия (заблокировано до юридической проверки)</label>
        <textarea placeholder="Условия" value={ag.terms} onChange={(e) => setAg({ ...ag, terms: e.target.value })} aria-label="Условия" />
        <div className="row"><button onClick={() => setAg(null)}>Отмена</button><button className="primary" onClick={() => run(async () => { await api.post(`/partners/${p.id}/agreements`, { ...ag, number: ag.number || undefined, terms: ag.terms || undefined }); setAg(null); }, 'Соглашение создано (черновик)')}>Создать</button></div></Card>)}
    </>}
  </Drawer>;
}

function ConnectAnalytics() {
  const r = useLoad(() => api.get('/connect/analytics'));
  return <Card title="Эффективность партнёров">{r.error ? <ErrorBox msg={r.error} /> : <DataTable loading={!r.data} rows={r.data ?? []} cols={[
    { key: 'name', label: 'Партнёр' }, { key: 'referrals', label: 'Направлений', num: true }, { key: 'consulted', label: 'Консультаций', num: true },
    { key: 'paying_patients', label: 'Платящих пациентов', num: true }, { key: 'conv', label: 'Конверсия', num: true, value: (x) => x.referrals ? x.paying_patients / x.referrals : null, render: (x) => x.referrals ? `${Math.round((x.paying_patients / x.referrals) * 100)}%` : '—' },
    { key: 'delivered_revenue_minor', label: 'Выручка (оказано)', num: true, render: (x) => kzt(x.delivered_revenue_minor) }, { key: 'channel_cost_minor', label: 'Затраты на канал', num: true, render: (x) => kzt(x.channel_cost_minor) },
  ]} />}<p className="small muted">Затраты на канал — мероприятия, материалы, маркетинговые услуги по договору. Не вознаграждение за направление пациента.</p></Card>;
}

function Attribution() {
  const r = useLoad(() => api.get('/marketing/attribution'));
  return <Card title="Атрибуция (агрегаты, без персональных данных)"><DataTable loading={!r.data} rows={r.data ?? []} cols={[
    { key: 'source', label: 'Источник' }, { key: 'campaign', label: 'Кампания' }, { key: 'content', label: 'Контент' }, { key: 'leads', label: 'Заявки', num: true }, { key: 'consultations', label: 'Консультации', num: true }, { key: 'courses', label: 'Курсы', num: true },
  ]} /></Card>;
}

/** Partner (referring doctor) portal — mobile-first. Only generalised statuses; documents only with patient's consent. */
export function PartnerPortal({ onLogout }: { onLogout?: () => void } = {}) {
  const me = useLoad(() => api.get('/partner/me'));
  const refs = useLoad(() => api.get('/partner/referrals'));
  const docs = useLoad(() => api.get('/partner/documents'));
  const ui = useUi();
  const [tab, setTab] = useState<'home' | 'docs' | 'ask'>('home');
  const [open, setOpen] = useState<any>(null);
  const [q, setQ] = useState({ contactName: '', phone: '', question: '', consent: false });
  const link = me.data ? `${location.origin}/r/${me.data.referral_code}` : '';
  return <div className="m-shell">
    <header className="m-head"><img src="/tura-icon.png" alt="" style={{ background: '#fff', borderRadius: 6, padding: 2 }} /><span className="t">TURA Connect</span><span className="spacer" />
      {onLogout && <button className="sm ghost" style={{ color: '#fff' }} aria-label="Выйти" onClick={async () => { await api.post('/auth/logout'); onLogout(); }}><Icon n="logout" s={16} /></button>}</header>
    <div className="m-body">
      <Tabs tabs={[['home', 'Направления'], ['docs', 'Документы'], ['ask', 'Консультация']]} value={tab} onChange={setTab} />
      {tab === 'home' && <>{me.data && <Card><div className="row" style={{ alignItems: 'flex-start' }}><div style={{ flex: 1 }}><b className="big">{me.data.name}</b><div className="small muted">{CAT[me.data.category] ?? me.data.category}</div>
        <p>Код направления: <code className="big">{me.data.referral_code}</code></p><div className="small">Ссылка для пациента: <code>{link}</code></div>
        <button className="sm" style={{ marginTop: 6 }} onClick={() => { navigator.clipboard?.writeText(link); ui.toast('Ссылка скопирована', 'ok'); }}><Icon n="link" s={14} />Копировать</button></div></div></Card>}
        <Card title="Мои направления">{!refs.data ? <Loading /> : !refs.data.length ? <Empty text="Пока нет направлений" icon="link" /> : refs.data.map((x: any) => <div key={x.id} className="list-item"><span style={{ flex: 1 }}>{d(x.created_at)} · {x.contact_initial}</span><Badge>{x.status}</Badge></div>)}
          <p className="small muted">Показывается только обобщённый статус. Медицинские сведения передаются только с согласия пациента.</p></Card></>}
      {tab === 'docs' && <Card title="Документы, переданные с согласия пациента">{!docs.data ? <Loading /> : !docs.data.length ? <Empty text="Документов нет" icon="file" /> : docs.data.map((x: any) => <div key={x.id} className="list-item" style={{ cursor: 'pointer' }} onClick={async () => { try { setOpen(await api.get(`/partner/documents/${x.id}`)); } catch (e) { ui.toast(errText(e), 'err'); } }}><Icon n="file" /><div style={{ flex: 1 }}>{x.title}<div className="small muted">{x.patient_initial} · {d(x.shared_at)}</div></div><Icon n="chevronR" /></div>)}
        {open && <Card className="tight flat"><div className="row"><b style={{ flex: 1 }}>{open.title}</b><button className="sm ghost" onClick={() => setOpen(null)} aria-label="Закрыть"><Icon n="x" s={14} /></button></div><pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }} className="small">{open.body_md}</pre></Card>}</Card>}
      {tab === 'ask' && <Card title="Запросить консультацию для пациента">
        <label>Имя пациента или контактного лица<input value={q.contactName} onChange={(e) => setQ({ ...q, contactName: e.target.value })} /></label>
        <label>Телефон<input inputMode="tel" value={q.phone} onChange={(e) => setQ({ ...q, phone: e.target.value })} /></label>
        <label>Вопрос<textarea value={q.question} onChange={(e) => setQ({ ...q, question: e.target.value })} /></label>
        <label className="row"><input type="checkbox" style={{ width: 18, minHeight: 18 }} checked={q.consent} onChange={(e) => setQ({ ...q, consent: e.target.checked })} />Пациент согласен на передачу контакта в TURA</label>
        <button className="primary" disabled={!q.consent || q.question.length < 5 || q.phone.length < 5 || !q.contactName} onClick={async () => { try { await api.post('/partner/consultation-request', { contactName: q.contactName, phone: q.phone, question: q.question, patientConsentConfirmed: true }); setQ({ contactName: '', phone: '', question: '', consent: false }); ui.toast('Запрос передан координатору', 'ok'); } catch (e) { ui.toast(errText(e), 'err'); } }}>Отправить</button>
      </Card>}
    </div>
  </div>;
}

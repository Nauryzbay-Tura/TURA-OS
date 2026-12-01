import { useState } from 'react';
import { api, d, dt, download, errText, kzt, time } from '../api';
import { useLoad } from '../hooks';
import { useT } from '../i18n';
import { Badge, BottomNav, Card, Empty, ErrorBox, Icon, LineChart, Loading, ProgressBar, useUi } from '../ui/kit';

/** TURA Family — mobile-first. Shows only confirmed data; no composite "recovery %", no prognosis. */
export function Family({ tab = 'home', onLogout }: { tab?: string; sub?: string; onLogout: () => void }) {
  const { t, toggle } = useT();
  const list = useLoad(() => api.get('/family/patients'));
  const [pid, setPid] = useState<string | null>(null);
  const id = pid ?? list.data?.[0]?.id ?? null;
  const data = useLoad(() => (id ? api.get(`/family/patients/${id}`) : Promise.resolve(null)), [id]);
  const items = [
    { to: '/family/home', label: t('home'), icon: 'home' },
    { to: '/family/schedule', label: t('schedule'), icon: 'calendar' },
    { to: '/family/progress', label: t('progress'), icon: 'chart' },
    { to: '/family/documents', label: t('documents'), icon: 'file' },
    { to: '/family/support', label: t('support'), icon: 'help' },
  ];
  let body;
  if (list.error) body = <ErrorBox msg={list.error} retry={list.reload} />;
  else if (!list.data) body = <Loading rows={6} />;
  else if (!list.data.length) body = <Card><Empty text="Доступ к пациенту ещё не открыт. Обратитесь к координатору TURA." icon="users" /></Card>;
  else if (data.error) body = <ErrorBox msg={data.error} retry={data.reload} />;
  else if (!data.data) body = <Loading rows={6} />;
  else {
    const x = data.data;
    body = tab === 'schedule' ? <Schedule x={x} /> : tab === 'progress' ? <Progress x={x} /> : tab === 'documents' ? <Docs x={x} /> : tab === 'support' ? <Support x={x} id={id!} /> : <Home x={x} />;
  }
  return <div className="m-shell">
    <header className="m-head"><img src="/tura-icon.png" alt="" style={{ background: '#fff', borderRadius: 6, padding: 2 }} /><span className="t">TURA Family</span><span className="spacer" />
      <button className="sm ghost" style={{ color: '#fff' }} onClick={toggle}>{t('lang')}</button>
      <button className="sm ghost" style={{ color: '#fff' }} aria-label={t('logout')} onClick={async () => { await api.post('/auth/logout'); onLogout(); }}><Icon n="logout" s={16} /></button></header>
    <div className="m-body">
      {list.data && list.data.length > 1 && <select value={id ?? ''} onChange={(e) => setPid(e.target.value)} aria-label="Пациент">{list.data.map((p: any) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select>}
      {body}
    </div>
    <BottomNav items={items} active={`/family/${tab}`} />
  </div>;
}

function Home({ x }: { x: any }) {
  const { t } = useT();
  const course = [...x.courses].reverse().find((c: any) => c.status !== 'completed') ?? x.courses[x.courses.length - 1];
  const p = x.payments;
  return <>
    <h1 style={{ margin: '4px 0' }}>{x.patient.full_name}</h1>
    {x.next && <Card className="tight"><div className="small muted">{t('nextSession')}</div>
      <div className="row" style={{ marginTop: 4 }}><span className="pill-time">{time(x.next.scheduled_start)}</span><div><b>{d(x.next.scheduled_start)}</b><div className="small muted">{t('specialist')}: {x.next.specialist_name}</div></div></div></Card>}
    {course && <Card title={t('currentCourse')}><div>{course.service_name}</div>
      <div className="row" style={{ marginTop: 6 }}><div style={{ flex: 1 }}><ProgressBar value={course.sessions_done} max={course.sessions_planned} /></div><span className="small">{t('sessionsDone')}: {course.sessions_done}/{course.sessions_planned}</span></div></Card>}
    <Card title={t('money')}>
      <div className="grid g2">
        <div><div className="small muted">{t('paid')}</div><b className="num">{kzt(Number(p.paidMinor))}</b></div>
        <div><div className="small muted">{t('total')}</div><b className="num">{kzt(Number(p.totalDueMinor))}</b></div>
        <div><div className="small muted">{t('debt')}</div><b className="num" style={{ color: Number(p.debtForDeliveredMinor) > 0 ? 'var(--bad)' : undefined }}>{kzt(Number(p.debtForDeliveredMinor))}</b></div>
        <div><div className="small muted">{t('upcoming')}</div><b className="num">{kzt(Number(p.upcomingMinor))}</b></div>
      </div></Card>
    {x.homeTasks.length > 0 && <Card title={t('homeTasks')}>{x.homeTasks.map((h: string, i: number) => <div key={i} className="list-item"><Icon n="check" />{h}</div>)}</Card>}
    {x.achievements.length > 0 && <Card title={t('achievements')}>{x.achievements.map((g: any, i: number) => <div key={i} className="list-item"><Icon n="star" />{g.text}</div>)}</Card>}
    {x.notifications.length > 0 && <Card title={t('notifications')}>{x.notifications.map((n: any, i: number) => <div key={i} className="small" style={{ marginBottom: 6 }}><b>{n.title}</b> · <span className="muted">{dt(n.created_at)}</span><div>{n.body}</div></div>)}</Card>}
    <p className="small muted">{t('confirmedOnly')}</p>
  </>;
}

function Schedule({ x }: { x: any }) {
  const { t } = useT();
  return <>
    <Card title={t('schedule')}>{!x.upcoming.length ? <Empty text={t('noData')} icon="calendar" /> : x.upcoming.map((s: any, i: number) => <div key={i} className="list-item"><span className="pill-time">{time(s.scheduled_start)}</span><div style={{ flex: 1 }}><b>{new Date(s.scheduled_start).toLocaleDateString('ru-RU', { timeZone: 'Asia/Almaty', weekday: 'short', day: 'numeric', month: 'long' })}</b><div className="small muted">#{s.seq} · {s.specialist_name}</div></div></div>)}</Card>
    <Card title={t('specialist')}>{x.specialists.map((s: any, i: number) => <div key={i} className="list-item"><Icon n="user" />{s.full_name}</div>)}</Card>
    <p className="small muted">Перенос или отмена — через вкладку «{t('support')}».</p>
  </>;
}

function Progress({ x }: { x: any }) {
  const { t } = useT();
  const dirBadge = (s: any) => s.direction === 'baseline_only' ? <Badge>{t('baseline')}</Badge> : s.direction === 'improved' ? <Badge kind="ok">{t('improved')}</Badge> : s.direction === 'worse' ? <Badge kind="warn">{t('worse')}</Badge> : <Badge>{t('noChange')}</Badge>;
  return <>
    <Card title={t('goals')}>{!x.goals.length ? <Empty text={t('noData')} /> : x.goals.map((g: any, i: number) => <div key={i} className="list-item"><div style={{ flex: 1 }}>{g.text}{g.target && <div className="small muted">{g.target}</div>}</div><Badge kind={g.status === 'achieved' ? 'ok' : ''}>{({ active: 'в работе', achieved: 'достигнута', not_achieved: 'не достигнута' } as any)[g.status] ?? g.status}</Badge></div>)}</Card>
    {!x.scales.length ? <Card><Empty text={t('noData')} icon="chart" /></Card> : x.scales.map((s: any) => <Card key={s.code} title={s.name} actions={dirBadge(s)}>
      {s.singleMeasurement ? <><div className="big">{s.baseline.value}{s.unit ? ` ${s.unit}` : ''}</div><div className="small muted">{d(s.baseline.date)} · {t('baselineOnly')}</div></> : <>
        <div className="grid g3"><div><div className="small muted">{t('baseline')}</div><b>{s.baseline.value}</b></div><div><div className="small muted">{t('current')}</div><b>{s.current.value}</b></div><div><div className="small muted">{t('change')}</div><b>{s.absoluteChange > 0 ? '+' : ''}{s.absoluteChange}</b></div></div>
        <LineChart labels={s.series.map((p: any) => d(p.date))} series={[{ name: s.name, values: s.series.map((p: any) => p.value) }]} height={140} />
      </>}
      <div className="small muted">{s.higherIsBetter ? t('higherBetter') : t('lowerBetter')}</div>
    </Card>)}
    <p className="small muted">Показаны отдельные шкалы, подписанные специалистом. Общий «процент восстановления» и прогноз не рассчитываются — обсуждайте динамику с лечащим специалистом.</p>
    {x.recommendations.length > 0 && <Card title="Рекомендации после занятий">{x.recommendations.map((r: any, i: number) => <div key={i} className="small" style={{ marginBottom: 6 }}><b>#{r.seq} · {d(r.scheduled_start)}</b><div>{r.family_recommendations}</div></div>)}</Card>}
  </>;
}

function Docs({ x }: { x: any }) {
  const { t } = useT(); const ui = useUi();
  return <>
    <Card title={t('documents')}>{!x.documents.length ? <Empty text={t('noData')} icon="file" /> : x.documents.map((doc: any) => <div key={doc.id} className="list-item"><Icon n="file" /><div style={{ flex: 1 }}>{doc.title}<div className="small muted">{d(doc.approved_at)}</div></div>
      <button className="sm" onClick={async () => { try { await download(`/api/v1/family/documents/${doc.id}/export?format=pdf`, `${doc.title}.pdf`); } catch (e) { ui.toast(errText(e), 'err'); } }}><Icon n="download" s={14} />PDF</button></div>)}</Card>
    <Card title="Счета">{!x.invoices.length ? <Empty text={t('noData')} /> : x.invoices.map((i: any) => <div key={i.number} className="list-item"><div style={{ flex: 1 }}>№ {i.number}<div className="small muted">{d(i.issued_at)}</div></div><div style={{ textAlign: 'right' }}><b className="num">{kzt(Number(i.amount_minor))}</b><div className="small muted">{t('paid')}: {kzt(Number(i.paid_minor))}</div></div></div>)}</Card>
    <p className="small muted">Документы подтверждены внутри TURA и не являются электронной цифровой подписью (ЭЦП).</p>
  </>;
}

function Support({ x, id }: { x: any; id: string }) {
  const { t } = useT(); const ui = useUi();
  const [kind, setKind] = useState('question'); const [text, setText] = useState('');
  const [rating, setRating] = useState(0); const [fb, setFb] = useState('');
  return <>
    <Card title={t('ask')}>
      <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Тема"><option value="question">Вопрос</option><option value="consultation">Консультация врача</option><option value="replace_specialist">Замена специалиста</option><option value="feedback">Перенос / отмена занятия</option></select>
      <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Опишите вопрос" aria-label="Сообщение" />
      <button className="primary" disabled={text.trim().length < 2} onClick={async () => { try { await api.post(`/family/patients/${id}/requests`, { kind, text }); setText(''); ui.toast(t('sent'), 'ok'); } catch (e) { ui.toast(errText(e), 'err'); } }}>{t('send')}</button>
    </Card>
    <Card title={t('rate')}>
      <div className="row" role="radiogroup" aria-label={t('rate')}>{[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" className={'chip' + (rating >= n ? ' on' : '')} aria-checked={rating === n} role="radio" onClick={() => setRating(n)}>{n}★</button>)}</div>
      <textarea value={fb} onChange={(e) => setFb(e.target.value)} placeholder="Комментарий (по желанию)" aria-label="Комментарий" />
      <button disabled={!rating} onClick={async () => { try { await api.post(`/family/patients/${id}/feedback`, { rating, text: fb || undefined }); setRating(0); setFb(''); ui.toast('Спасибо за отзыв', 'ok'); } catch (e) { ui.toast(errText(e), 'err'); } }}>{t('send')}</button>
    </Card>
    <Card className="tight"><div className="small">При резком ухудшении состояния (слабость в руке/ноге, нарушение речи, асимметрия лица, сильная головная боль) — звоните <b>103</b> немедленно. Чат TURA не предназначен для экстренной помощи.</div></Card>
    {x.specialists.length > 0 && <p className="small muted">{t('specialist')}: {x.specialists.map((s: any) => s.full_name).join(', ')}</p>}
  </>;
}

import { lazy, Suspense, useMemo, useState } from 'react';
import { addDays, api, can, d, dt, errText, iso, Me, time } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, DataTable, Drawer, Empty, ErrorBox, Icon, Loading, ProgressBar, Seg, Tabs, useUi } from '../ui/kit';

/** TURA Dispatch — schedule, conflicts, free slots, utilization, geography. Geo grouping by district (no paid map APIs). */
const HOUR0 = 8, HOUR1 = 21, PX = 48; // px per hour
const localHM = (s: string) => { const t = new Date(new Date(s).getTime() + 5 * 3600e3); return t.getUTCHours() + t.getUTCMinutes() / 60; };
const localDay = (s: string) => new Date(new Date(s).getTime() + 5 * 3600e3).toISOString().slice(0, 10);
const monday = (s: string) => { const x = new Date(s + 'T12:00:00Z'); const wd = (x.getUTCDay() + 6) % 7; return addDays(s, -wd); };
const PatientMap = lazy(() => import('../ui/PatientMap'));
const W = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export function Dispatch({ me }: { me: Me }) {
  const manage = can(me, 'assignment.manage', 'assignment.confirm');
  const [tab, setTab] = useState<'cal' | 'map' | 'slots' | 'util' | 'geo' | 'travel'>('cal');
  return <>
    <div className="page-head"><h1>Расписание</h1></div>
    <Tabs tabs={[['cal', 'Календарь'], ['map', 'Карта'], ['slots', 'Свободные окна'], ['util', 'Загрузка'], ...(manage ? [['geo', 'По районам'], ['travel', 'Время в пути']] as any : [])]} value={tab} onChange={setTab} />
    {tab === 'cal' && <Calendar manage={manage} />}
    {tab === 'map' && <MapTab manage={manage} />}
    {tab === 'slots' && <Slots me={me} />}
    {tab === 'util' && <Util />}
    {tab === 'geo' && <Geo />}
    {tab === 'travel' && <Travel />}
  </>;
}

function Calendar({ manage }: { manage: boolean }) {
  const [view, setView] = useState<'day' | 'week' | 'month'>('week');
  const [anchor, setAnchor] = useState(iso(new Date()));
  const [sp, setSp] = useState(''); const [district, setDistrict] = useState('');
  const [open, setOpen] = useState<any>(null);
  const range = useMemo(() => {
    if (view === 'day') return { from: anchor, to: anchor };
    if (view === 'week') { const m = monday(anchor); return { from: m, to: addDays(m, 6) }; }
    const first = anchor.slice(0, 8) + '01'; const m = monday(first); return { from: m, to: addDays(m, 41) };
  }, [view, anchor]);
  const sps = useLoad(() => (manage ? api.get('/specialists') : Promise.resolve([])));
  const qs = new URLSearchParams({ ...range, ...(sp ? { specialistId: sp } : {}), ...(district ? { district } : {}) }).toString();
  const cal = useLoad(() => api.get(`/dispatch/calendar?${qs}`), [qs]);
  const step = (n: number) => setAnchor(view === 'day' ? addDays(anchor, n) : view === 'week' ? addDays(anchor, 7 * n) : (() => { const x = new Date(anchor + 'T12:00:00Z'); x.setUTCMonth(x.getUTCMonth() + n); return iso(x); })());
  const conflictIds = new Set((cal.data?.conflicts ?? []).map((c: any) => c.sessionId));
  const days = view === 'day' ? [anchor] : view === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(range.from, i)) : [];
  const districts = [...new Set((cal.data?.sessions ?? []).map((s: any) => s.district).filter(Boolean))] as string[];
  return <>
    <div className="filters">
      <Seg items={[['day', 'День'], ['week', 'Неделя'], ['month', 'Месяц']]} value={view} onChange={setView} />
      <button className="sm" onClick={() => step(-1)} aria-label="Назад"><Icon n="chevronL" s={16} /></button>
      <input type="date" value={anchor} onChange={(e) => e.target.value && setAnchor(e.target.value)} aria-label="Дата" />
      <button className="sm" onClick={() => step(1)} aria-label="Вперёд"><Icon n="chevronR" s={16} /></button>
      <button className="sm ghost" onClick={() => setAnchor(iso(new Date()))}>Сегодня</button>
      {manage && <select value={sp} onChange={(e) => setSp(e.target.value)} aria-label="Специалист"><option value="">Все специалисты</option>{(sps.data ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select>}
      <select value={district} onChange={(e) => setDistrict(e.target.value)} aria-label="Район"><option value="">Все районы</option>{districts.map((x) => <option key={x}>{x}</option>)}</select>
    </div>
    {cal.error ? <ErrorBox msg={cal.error} retry={cal.reload} /> : !cal.data ? <Loading rows={8} /> : <>
      {cal.data.conflicts.length > 0 && <div className="alert warn"><Icon n="alert" /><div><b>Конфликты: {cal.data.conflicts.length}</b>{cal.data.conflicts.slice(0, 5).map((c: any, i: number) => { const s = cal.data.sessions.find((x: any) => x.id === c.sessionId); return <div key={i} className="small">{s ? `${dt(s.scheduled_start)} ${s.specialist_name} — ${s.patient_name}: ` : ''}{c.issue}</div>; })}</div></div>}
      {view === 'month' ? <div className="cal-month">{W.map((w) => <div key={w} className="small muted" style={{ textAlign: 'center' }}>{w}</div>)}
        {Array.from({ length: 42 }, (_, i) => addDays(range.from, i)).map((day) => { const ss = cal.data.sessions.filter((s: any) => localDay(s.scheduled_start) === day); return <div key={day} className={'d' + (day.slice(0, 7) !== anchor.slice(0, 7) ? ' out' : '')} onClick={() => { setAnchor(day); setView('day'); }} style={{ cursor: 'pointer' }}>
          <div className="n">{Number(day.slice(8))}</div>{ss.length > 0 && <div>{ss.length} виз.</div>}{ss.some((s: any) => conflictIds.has(s.id)) && <Badge kind="bad">конфликт</Badge>}</div>; })}</div>
        : <div className="cal-week" style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(${view === 'day' ? 280 : 110}px, 1fr))` }}>
          <div className="h" />{days.map((day, i) => <div key={day} className="h">{W[(new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7]} {day.slice(8)}.{day.slice(5, 7)}{view === 'week' && i >= 0 ? '' : ''}</div>)}
          <div>{Array.from({ length: HOUR1 - HOUR0 }, (_, h) => <div key={h} className="t">{String(HOUR0 + h).padStart(2, '0')}:00</div>)}</div>
          {days.map((day) => <div key={day} className="c" style={{ height: (HOUR1 - HOUR0) * PX + 'px' }}>
            {cal.data.timeOff.filter((t: any) => localDay(t.starts_at) <= day && localDay(t.ends_at) >= day).map((t: any) => <div key={t.id} className="cal-ev off" style={{ top: 0, height: (HOUR1 - HOUR0) * PX - 4 }}>{t.specialist_name}: {({ vacation: 'отпуск', day_off: 'выходной', sick: 'больничный', training: 'обучение', restriction: 'ограничение' } as any)[t.kind]}</div>)}
            {cal.data.sessions.filter((s: any) => localDay(s.scheduled_start) === day).map((s: any) => { const a = localHM(s.scheduled_start), b = localHM(s.scheduled_end); return <div key={s.id} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(s)} onClick={() => setOpen(s)}
              className={'cal-ev' + (s.status === 'completed' ? ' done' : '') + (conflictIds.has(s.id) ? ' conflict' : '')} style={{ top: Math.max(0, (a - HOUR0) * PX), height: Math.max(20, (b - a) * PX - 2), opacity: s.status === 'cancelled' ? .45 : 1 }}>
              <b>{time(s.scheduled_start)}</b> {s.patient_name}<div>{s.specialist_name} · {s.district ?? ''}</div></div>; })}
          </div>)}
        </div>}
      {!cal.data.sessions.length && <Empty text="За выбранный период визитов нет" icon="calendar" />}
    </>}
    <SessionDrawer s={open} onClose={() => setOpen(null)} manage={manage} conflicts={(cal.data?.conflicts ?? []).filter((c: any) => c.sessionId === open?.id)} sps={sps.data ?? []} onDone={() => { setOpen(null); cal.reload(); }} />
  </>;
}

function SessionDrawer({ s, onClose, manage, conflicts, sps, onDone }: { s: any; onClose: () => void; manage: boolean; conflicts: any[]; sps: any[]; onDone: () => void }) {
  const ui = useUi();
  const hist = useLoad(() => (s ? api.get(`/dispatch/sessions/${s.id}/history`) : Promise.resolve([])), [s?.id]);
  const [mode, setMode] = useState<'' | 'move' | 'reassign'>('');
  const [f, setF] = useState({ date: '', time: '', reason: '', specialistId: '' });
  const slots = useLoad(() => (s && mode === 'move' && f.date ? api.get(`/dispatch/free-slots?specialistId=${s.specialist_id}&date=${f.date}&minutes=${Math.round((new Date(s.scheduled_end).getTime() - new Date(s.scheduled_start).getTime()) / 60000)}${s.district ? `&district=${encodeURIComponent(s.district)}` : ''}`) : Promise.resolve(null)), [s?.id, mode, f.date]);
  if (!s) return null;
  const act = async (fn: () => Promise<any>, ok: string) => { try { const r = await fn(); ui.toast(r?.makeUpNotPlaced ? 'Отменено. Замещающий визит не удалось поставить автоматически — назначьте вручную' : ok, 'ok'); setMode(''); onDone(); } catch (e) { ui.toast(errText(e), 'err'); } };
  return <Drawer open={!!s} onClose={() => { setMode(''); onClose(); }} title={`${s.patient_name} · визит #${s.seq}/${s.sessions_planned}`}>
    <div className="stack small">
      <div><b>{dt(s.scheduled_start)}–{time(s.scheduled_end)}</b> {s.is_makeup && <Badge kind="info">замещающий</Badge>}</div>
      <div>Специалист: {s.specialist_name}</div><div>Адрес: {s.district ?? '—'} {s.address ?? ''}</div>
      <div>Статус: <Badge kind={s.status === 'completed' ? 'ok' : s.status === 'cancelled' ? 'bad' : ''}>{({ scheduled: 'запланирован', completed: 'проведён', cancelled: 'отменён', missed: 'пропущен' } as any)[s.status] ?? s.status}</Badge>{s.actual_start && <> · факт: {time(s.actual_start)}{s.actual_end ? `–${time(s.actual_end)}` : ''}</>}</div>
      {(s.risk_level ?? 1) >= 2 && <Badge kind="bad">риск {s.risk_level}</Badge>}
      {conflicts.map((c, i) => <div key={i} className="alert warn"><Icon n="alert" />{c.issue}</div>)}
    </div>
    {manage && s.status === 'scheduled' && <>
      <div className="row" style={{ margin: '12px 0' }}><button className={mode === 'move' ? 'primary' : ''} onClick={() => setMode('move')}>Перенести</button><button className={mode === 'reassign' ? 'primary' : ''} onClick={() => setMode('reassign')}>Заменить специалиста</button>
        <button className="danger" onClick={async () => { const r = await ui.ask('Отменить визит', { placeholder: 'Причина отмены', required: true, confirmText: 'Отменить визит' }); if (r) { const makeUp = await ui.ask('Поставить замещающий визит?', { confirmText: 'Да, поставить', cancelText: 'Нет' }) !== null; act(() => api.post(`/dispatch/sessions/${s.id}/cancel`, { reason: r, makeUp }), 'Визит отменён'); } }}>Отменить</button></div>
      {mode === 'move' && <Card className="tight flat">
        <label>Дата<input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value, time: '' })} /></label>
        {slots.data && <div><div className="small muted">Свободное время (с учётом дороги):</div><div className="row">{slots.data.startTimes.length ? slots.data.startTimes.slice(0, 24).map((t: string) => <button key={t} className={'chip' + (f.time === t ? ' on' : '')} onClick={() => setF({ ...f, time: t })}>{t}</button>) : <span className="small">свободных окон нет</span>}</div></div>}
        <label>Причина<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
        <button className="primary" disabled={!f.date || !f.time || f.reason.length < 3} onClick={() => act(() => api.post(`/dispatch/sessions/${s.id}/reschedule`, { date: f.date, time: f.time, reason: f.reason }), 'Визит перенесён')}>Перенести</button>
      </Card>}
      {mode === 'reassign' && <Card className="tight flat">
        <label>Новый специалист<select value={f.specialistId} onChange={(e) => setF({ ...f, specialistId: e.target.value })}><option value="">—</option>{sps.filter((x) => x.id !== s.specialist_id).map((x) => <option key={x.id} value={x.id}>{x.full_name} · TURA {x.tura_level} · риск ≤{x.max_risk_level}</option>)}</select></label>
        <label>Причина<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
        <p className="small muted">Система проверит допуск по риску, компетенции, рабочие часы и пересечения.</p>
        <button className="primary" disabled={!f.specialistId || f.reason.length < 3} onClick={() => act(() => api.post(`/dispatch/sessions/${s.id}/reassign`, { specialistId: f.specialistId, reason: f.reason }), 'Специалист заменён на этот визит')}>Заменить</button>
      </Card>}
    </>}
    <h3>История изменений</h3>
    {!hist.data?.length ? <div className="small muted">Изменений не было</div> : hist.data.map((h: any) => <div key={h.id} className="small" style={{ marginBottom: 4 }}>{dt(h.at)} · {h.kind} · {h.by_name ?? 'система'}{h.reason ? ` — ${h.reason}` : ''}</div>)}
  </Drawer>;
}

function MapTab({ manage }: { manage: boolean }) {
  const [view, setView] = useState<'day' | 'week' | 'month'>('week');
  const [anchor, setAnchor] = useState(iso(new Date()));
  const [sp, setSp] = useState('');
  const range = useMemo(() => {
    if (view === 'day') return { from: anchor, to: anchor };
    if (view === 'week') { const m = monday(anchor); return { from: m, to: addDays(m, 6) }; }
    const first = anchor.slice(0, 8) + '01'; const x = new Date(first + 'T12:00:00Z'); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return { from: first, to: iso(x) };
  }, [view, anchor]);
  const sps = useLoad(() => (manage ? api.get('/specialists') : Promise.resolve([])));
  const qs = new URLSearchParams({ ...range, ...(sp ? { specialistId: sp } : {}) }).toString();
  const r = useLoad(() => api.get(`/dispatch/map?${qs}`), [qs]);
  return <>
    <div className="filters">
      <Seg items={[['day', 'День'], ['week', 'Неделя'], ['month', 'Месяц']]} value={view} onChange={setView} />
      <input type="date" value={anchor} onChange={(e) => e.target.value && setAnchor(e.target.value)} aria-label="Дата" />
      <button className="sm ghost" onClick={() => setAnchor(iso(new Date()))}>Сегодня</button>
      {manage && <select value={sp} onChange={(e) => setSp(e.target.value)} aria-label="Специалист"><option value="">Все специалисты</option>{(sps.data ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select>}
      <span className="small muted">{d(range.from)} — {d(range.to)}</span>
    </div>
    {r.error ? <ErrorBox msg={r.error} retry={r.reload} /> : !r.data ? <Loading rows={8} /> : <Suspense fallback={<Loading rows={8} />}><PatientMap data={r.data} manage={manage} onChanged={r.reload} /></Suspense>}
    <p className="small muted">Пациенты с визитами за период. Точка ставится вручную или по GPS телефона специалиста у пациента; адреса никуда не отправляются.</p>
  </>;
}

function Slots({ me }: { me: Me }) {
  const manage = can(me, 'assignment.manage', 'assignment.confirm');
  const sps = useLoad(() => (manage ? api.get('/specialists') : Promise.resolve([{ id: me.specialistId, full_name: me.name }])));
  const [f, setF] = useState({ sp: me.specialistId ?? '', date: iso(new Date()), minutes: 60, district: '' });
  const r = useLoad(() => (f.sp ? api.get(`/dispatch/free-slots?specialistId=${f.sp}&date=${f.date}&minutes=${f.minutes}${f.district ? `&district=${encodeURIComponent(f.district)}` : ''}`) : Promise.resolve(null)), [f.sp, f.date, f.minutes, f.district]);
  return <Card>
    <div className="filters">
      <select value={f.sp} onChange={(e) => setF({ ...f, sp: e.target.value })} aria-label="Специалист"><option value="">Выберите специалиста</option>{(sps.data ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select>
      <input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} aria-label="Дата" />
      <select value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} aria-label="Длительность">{[45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} мин</option>)}</select>
      <input placeholder="Район пациента" value={f.district} onChange={(e) => setF({ ...f, district: e.target.value })} />
    </div>
    {!f.sp ? <Empty text="Выберите специалиста" /> : r.error ? <ErrorBox msg={r.error} /> : !r.data ? <Loading /> : <>
      <div className="small muted">Рабочие интервалы: {r.data.hours.map((h: any) => `${h.from}–${h.to}`).join(', ') || 'нерабочий день'}</div>
      <h3>Можно начать в</h3>
      <div className="row">{r.data.startTimes.length ? r.data.startTimes.map((t: string) => <span key={t} className="chip">{t}</span>) : <Empty text="Свободных окон нет" />}</div>
    </>}
  </Card>;
}

function Util() {
  const [from, setFrom] = useState(monday(iso(new Date()))); const to = addDays(from, 6);
  const r = useLoad(() => api.get(`/dispatch/utilization?from=${from}&to=${to}`), [from]);
  return <Card title={`Загрузка ${d(from)} — ${d(to)}`} actions={<div className="row"><button className="sm" onClick={() => setFrom(addDays(from, -7))}><Icon n="chevronL" s={16} /></button><button className="sm" onClick={() => setFrom(addDays(from, 7))}><Icon n="chevronR" s={16} /></button></div>}>
    {r.error ? <ErrorBox msg={r.error} /> : <DataTable loading={!r.data} rows={r.data ?? []} search={false} cols={[
      { key: 'name', label: 'Специалист' },
      { key: 'sessions', label: 'Визитов', num: true },
      { key: 'bookedMinutes', label: 'Занятия, ч', num: true, render: (x) => (x.bookedMinutes / 60).toFixed(1) },
      { key: 'travelMinutes', label: 'Дорога, ч', num: true, render: (x) => (x.travelMinutes / 60).toFixed(1) },
      { key: 'availableMinutes', label: 'Доступно, ч', num: true, render: (x) => (x.availableMinutes / 60).toFixed(1) },
      { key: 'utilizationPct', label: 'Загрузка', num: true, render: (x) => x.utilizationPct == null ? '—' : <div className="row" style={{ minWidth: 140 }}><div style={{ flex: 1 }}><ProgressBar value={Math.min(100, x.utilizationPct)} max={100} kind={x.utilizationPct > 90 ? 'bad' : x.utilizationPct < 40 ? 'warn' : ''} /></div>{x.utilizationPct}%</div> },
      { key: 'defaultHours', label: '', render: (x) => x.defaultHours ? <Badge>часы по умолчанию</Badge> : null },
    ]} />}
    <p className="small muted">Загрузка = (время занятий + дорога между визитами) / доступное рабочее время за вычетом отпусков. Определение — METRICS.md, M-25.</p>
  </Card>;
}

function Geo() {
  const [date, setDate] = useState(iso(new Date()));
  const r = useLoad(() => api.get(`/dispatch/geo?date=${date}`), [date]);
  return <>
    <div className="filters"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Дата" /></div>
    {r.error ? <ErrorBox msg={r.error} /> : !r.data ? <Loading /> : !r.data.length ? <Card><Empty text="На эту дату визитов нет" icon="map" /></Card> :
      <div className="grid g3">{r.data.map((g: any) => <Card key={g.district} title={<><Icon n="map" s={16} /> {g.district}</>} actions={<Badge>{g.sessions} виз. · {g.specialists} спец.</Badge>}>
        {g.visits.map((v: any, i: number) => <div key={i} className="small">{v.time} · {v.patient} — {v.specialist}{v.status === 'completed' ? ' ✓' : ''}</div>)}</Card>)}</div>}
    <p className="small muted">Группировка по районам без платных картографических сервисов. Время между районами задаётся на вкладке «Время в пути».</p>
  </>;
}

function Travel() {
  const r = useLoad(() => api.get('/dispatch/travel-matrix'));
  const ui = useUi();
  const [rows, setRows] = useState<any[] | null>(null);
  const data = rows ?? (r.data ?? []).map((x: any) => ({ from: x.from_district ?? x.from, to: x.to_district ?? x.to, minutes: x.minutes }));
  if (r.error) return <ErrorBox msg={r.error} />;
  if (!r.data) return <Loading />;
  const upd = (i: number, k: string, v: any) => setRows(data.map((x: any, j: number) => (j === i ? { ...x, [k]: v } : x)));
  return <Card title="Время в пути между районами, мин" actions={<button className="primary sm" onClick={async () => { try { await api.put('/dispatch/travel-matrix', { rows: data.filter((x: any) => x.from && x.to) }); ui.toast('Сохранено', 'ok'); setRows(null); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сохранить</button>}>
    <table><thead><tr><th>Откуда</th><th>Куда</th><th className="num">Мин</th><th /></tr></thead><tbody>
      {data.map((x: any, i: number) => <tr key={i}><td><input value={x.from} onChange={(e) => upd(i, 'from', e.target.value)} aria-label="Откуда" /></td><td><input value={x.to} onChange={(e) => upd(i, 'to', e.target.value)} aria-label="Куда" /></td>
        <td><input type="number" value={x.minutes} onChange={(e) => upd(i, 'minutes', Number(e.target.value))} style={{ width: 80 }} aria-label="Минуты" /></td><td><button className="sm ghost" onClick={() => setRows(data.filter((_: any, j: number) => j !== i))} aria-label="Удалить"><Icon n="x" s={14} /></button></td></tr>)}
    </tbody></table>
    <button className="sm" style={{ marginTop: 8 }} onClick={() => setRows([...data, { from: '', to: '', minutes: 30 }])}><Icon n="plus" s={14} />Добавить</button>
    <p className="small muted">Если пары нет в таблице — используется буфер специалиста; внутри одного района — не более 15 мин.</p>
  </Card>;
}

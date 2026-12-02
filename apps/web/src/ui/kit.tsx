/** TURA OS component kit: icons, feedback states, tables, charts, overlays. No external UI dependencies. */
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

// ── Icons (24×24 stroke, currentColor) ──
const P: Record<string, string> = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z', users: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2', wallet: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l12-4v4M16 13h2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3.6 15H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 9.7 3.6V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7h.1a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.1.3z',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', file: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M9 13h6M9 17h6', bell: 'M18 16V11a6 6 0 1 0-12 0v5l-2 2h16zM10 21h4',
  plus: 'M12 5v14M5 12h14', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3', check: 'M5 12l5 5 9-11', x: 'M6 6l12 12M18 6L6 18', alert: 'M12 3l10 18H2zM12 10v5M12 18h.01',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2', map: 'M12 21s-7-6-7-11a7 7 0 1 1 14 0c0 5-7 11-7 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', phone: 'M5 4h4l2 5-3 2a12 12 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z',
  user: 'M20 21v-1a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v1M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', briefcase: 'M3 8h18v11H3zM8 8V5h8v3M3 13h18', star: 'M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z',
  logout: 'M15 4h4v16h-4M10 17l5-5-5-5M15 12H3', menu: 'M4 6h16M4 12h16M4 18h16', chevronR: 'M9 6l6 6-6 6', chevronL: 'M15 6l-6 6 6 6', download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z', list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01', link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  activity: 'M3 12h4l3-8 4 16 3-8h4', target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01', layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5', help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01',
  play: 'M7 4l13 8-13 8z', refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7', key: 'M15 7a4 4 0 1 1-3.9 5H3v3h3v3h3v-3h2.1A4 4 0 0 1 15 7z', building: 'M4 21V5l8-3v19M12 9h8v12M8 8h.01M8 12h.01M8 16h.01M16 13h.01M16 17h.01',
};
export function Icon({ n, s = 18, className }: { n: keyof typeof P | string; s?: number; className?: string }) {
  return <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}><path d={P[n] ?? P.help} /></svg>;
}

// ── Feedback states ──
export const Loading = ({ rows = 3 }: { rows?: number }) => <div aria-busy="true" aria-label="Загрузка">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ width: `${90 - i * 12}%` }} />)}</div>;
export const ErrorBox = ({ msg, retry }: { msg: string; retry?: () => void }) => <div className="alert err" role="alert"><Icon n="alert" /><div style={{ flex: 1 }}>{msg}</div>{retry && <button className="sm" onClick={retry}>Повторить</button>}</div>;
export const Empty = ({ text, icon = 'list', action }: { text: string; icon?: string; action?: ReactNode }) => <div className="empty"><div className="ico"><Icon n={icon} s={36} /></div><div>{text}</div>{action && <div style={{ marginTop: 10 }}>{action}</div>}</div>;
export const Kpi = ({ v, l, d, onClick, hint }: { v: ReactNode; l: string; d?: { value: number | null; goodWhenUp?: boolean; suffix?: string } | null; onClick?: () => void; hint?: string }) => (
  <div className={'kpi' + (onClick ? ' click' : '')} onClick={onClick} title={hint} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={(e) => onClick && e.key === 'Enter' && onClick()}>
    <div className="v">{v ?? '—'}</div><div className="l">{l}</div>
    {d && d.value !== null && <div className={'d ' + ((d.value >= 0) === (d.goodWhenUp ?? true) ? 'up' : 'down')}>{d.value >= 0 ? '▲' : '▼'} {Math.abs(d.value)}{d.suffix ?? '%'} к прошлому периоду</div>}
  </div>);
export const Badge = ({ kind = '', children }: { kind?: string; children: ReactNode }) => <span className={'badge ' + kind}>{children}</span>;
export function Card({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={'card ' + className}>{(title || actions) && <div className="card-head">{title && <h2>{title}</h2>}<span className="spacer" />{actions}</div>}{children}</section>;
}
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (v: T) => void }) {
  return <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={value === k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}</div>;
}
export function Seg<T extends string>({ items, value, onChange }: { items: [T, string][]; value: T; onChange: (v: T) => void }) {
  return <div className="seg" role="group">{items.map(([k, l]) => <button key={k} className={value === k ? 'on' : ''} aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>)}</div>;
}
export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode }) {
  if (!open) return null;
  return <><div className="scrim" onClick={onClose} /><aside className="drawer" role="dialog" aria-modal="true"><div className="row" style={{ marginBottom: 10 }}><h2 style={{ margin: 0 }}>{title}</h2><span className="spacer" /><button className="ghost" aria-label="Закрыть" onClick={onClose}><Icon n="x" /></button></div>{children}</aside></>;
}

// ── Toasts & dialogs (replace alert/confirm/prompt) ──
type Toast = { id: number; text: string; kind: 'ok' | 'err' | '' };
const Ctx = createContext<{ toast: (t: string, k?: Toast['kind']) => void; ask: (title: string, opts?: { placeholder?: string; required?: boolean; confirmText?: string; cancelText?: string }) => Promise<string | null> }>({ toast: () => {}, ask: async () => null });
let toastSeq = 0;
export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dlg, setDlg] = useState<{ title: string; placeholder?: string; required?: boolean; confirmText?: string; cancelText?: string; resolve: (v: string | null) => void } | null>(null);
  const [val, setVal] = useState('');
  const toast = useCallback((text: string, kind: Toast['kind'] = '') => { const id = ++toastSeq; setToasts((t) => [...t, { id, text, kind }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200); }, []);
  const ask = useCallback((title: string, opts: any = {}) => new Promise<string | null>((resolve) => { setVal(''); setDlg({ title, ...opts, resolve }); }), []);
  const v = useMemo(() => ({ toast, ask }), [toast, ask]);
  return <Ctx.Provider value={v}>{children}
    <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={'toast ' + t.kind}>{t.text}</div>)}</div>
    {dlg && <><div className="scrim" onClick={() => { dlg.resolve(null); setDlg(null); }} /><div className="modal" role="dialog" aria-modal="true"><h2>{dlg.title}</h2>
      {dlg.placeholder !== undefined && <textarea autoFocus value={val} placeholder={dlg.placeholder} onChange={(e) => setVal(e.target.value)} />}
      <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}><button onClick={() => { dlg.resolve(null); setDlg(null); }}>{dlg.cancelText ?? 'Отмена'}</button>
        <button className="primary" disabled={dlg.required && val.trim().length < 3} onClick={() => { dlg.resolve(dlg.placeholder !== undefined ? val.trim() : 'ok'); setDlg(null); }}>{dlg.confirmText ?? 'Подтвердить'}</button></div></div></>}
  </Ctx.Provider>;
}
export const useUi = () => useContext(Ctx);

// ── Data table with search, sort, paging ──
export interface Col<T> { key: string; label: string; render?: (r: T) => ReactNode; value?: (r: T) => any; num?: boolean; sortable?: boolean }
export function DataTable<T extends Record<string, any>>({ rows, cols, onRow, search = true, pageSize = 25, empty = 'Нет данных', loading }: { rows: T[] | null; cols: Col<T>[]; onRow?: (r: T) => void; search?: boolean; pageSize?: number; empty?: string; loading?: boolean }) {
  const [qs, setQs] = useState(''); const [sort, setSort] = useState<{ k: string; dir: 1 | -1 } | null>(null); const [page, setPage] = useState(0);
  const data = useMemo(() => {
    let r = rows ?? [];
    if (qs) { const ql = qs.toLowerCase(); r = r.filter((x) => cols.some((c) => String(c.value ? c.value(x) : x[c.key] ?? '').toLowerCase().includes(ql))); }
    if (sort) { const c = cols.find((x) => x.key === sort.k)!; const g = (x: T) => (c.value ? c.value(x) : x[c.key]); r = [...r].sort((a, b) => { const A = g(a), B = g(b); return (A === B ? 0 : A === null || A === undefined ? 1 : B === null || B === undefined ? -1 : A > B ? 1 : -1) * sort.dir; }); }
    return r;
  }, [rows, qs, sort, cols]);
  if (loading || rows === null) return <Loading />;
  const pages = Math.max(1, Math.ceil(data.length / pageSize));
  const view = data.slice(page * pageSize, page * pageSize + pageSize);
  return <div>
    {search && (rows?.length ?? 0) > 5 && <div className="table-tools"><input type="search" placeholder="Поиск…" aria-label="Поиск по таблице" value={qs} onChange={(e) => { setQs(e.target.value); setPage(0); }} /><span className="muted small">{data.length} из {rows?.length}</span></div>}
    {!data.length ? <Empty text={empty} /> : <div className="table-wrap"><table><thead><tr>{cols.map((c) => <th key={c.key} className={(c.num ? 'num ' : '') + (c.sortable !== false ? 'sort' : '')} onClick={() => c.sortable !== false && setSort((s) => ({ k: c.key, dir: s?.k === c.key && s.dir === 1 ? -1 : 1 }))} aria-sort={sort?.k === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>{c.label}{sort?.k === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</th>)}</tr></thead>
      <tbody>{view.map((r, i) => <tr key={r.id ?? i} className={onRow ? 'click' : ''} onClick={() => onRow?.(r)} tabIndex={onRow ? 0 : undefined} onKeyDown={(e) => onRow && e.key === 'Enter' && onRow(r)}>{cols.map((c) => <td key={c.key} className={c.num ? 'num' : ''}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>)}</tr>)}</tbody></table></div>}
    {pages > 1 && <div className="row" style={{ marginTop: 8, justifyContent: 'flex-end' }}><button className="sm" disabled={page === 0} onClick={() => setPage(page - 1)}><Icon n="chevronL" s={14} /></button><span className="small muted">{page + 1} / {pages}</span><button className="sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><Icon n="chevronR" s={14} /></button></div>}
  </div>;
}

// ── Charts (SVG, responsive, accessible via <title>) ──
const COLORS = ['#1f3b00', '#7fa64a', '#c8a45c', '#22578f', '#b3261e', '#6d5410'];
const niceMax = (v: number) => { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); return Math.ceil(v / p) * p; };
export interface Series { name: string; values: (number | null)[]; color?: string; dashed?: boolean }
export function LineChart({ labels, series, height = 220, format = (v: number) => String(v), bars = false }: { labels: string[]; series: Series[]; height?: number; format?: (v: number) => string; bars?: boolean }) {
  const ref = useRef<HTMLDivElement>(null); const [cw, setCw] = useState(760);
  useEffect(() => { const el = ref.current; if (!el || typeof ResizeObserver === 'undefined') return; const ro = new ResizeObserver(([e]) => setCw(Math.max(280, Math.round(e.contentRect.width)))); ro.observe(el); return () => ro.disconnect(); }, []);
  const W = cw, H = height, L = 64, R = 12, T = 12, B = 28;
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const max = niceMax(Math.max(0, ...all)), min = Math.min(0, ...all);
  const lo = min < 0 ? -niceMax(-min) : 0;
  const x = (i: number) => L + (labels.length <= 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (labels.length - 1));
  const y = (v: number) => T + ((max - v) * (H - T - B)) / (max - lo || 1);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => lo + t * (max - lo));
  const bw = Math.max(4, ((W - L - R) / Math.max(1, labels.length)) / (series.length + 1));
  const step = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor((W - L) / 70))));
  return <div ref={ref}><svg className="chart" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img"><title>{series.map((s) => s.name).join(', ')}</title>
    {ticks.map((t, i) => <g key={i}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#e6ece2" /><text x={L - 6} y={y(t) + 4} textAnchor="end">{format(t)}</text></g>)}
    {lo < 0 && <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="#9aa69c" />}
    {labels.map((l, i) => i % step === 0 && <text key={i} x={bars ? L + (i + 0.5) * ((W - L - R) / labels.length) : x(i)} y={H - 8} textAnchor="middle">{l}</text>)}
    {series.map((s, si) => bars
      ? s.values.map((v, i) => v === null ? null : <rect key={si + '-' + i} x={L + i * ((W - L - R) / labels.length) + (si + 0.5) * bw} y={Math.min(y(v), y(0))} width={bw * 0.9} height={Math.abs(y(v) - y(0))} fill={s.color ?? COLORS[si % COLORS.length]} rx="2"><title>{`${s.name}: ${format(v)}`}</title></rect>)
      : <g key={si}><polyline fill="none" stroke={s.color ?? COLORS[si % COLORS.length]} strokeWidth="2.4" strokeDasharray={s.dashed ? '6 5' : undefined} points={s.values.map((v, i) => (v === null ? null : `${x(i)},${y(v)}`)).filter(Boolean).join(' ')} />
        {s.values.map((v, i) => v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r="3.2" fill={s.color ?? COLORS[si % COLORS.length]}><title>{`${labels[i]} · ${s.name}: ${format(v)}`}</title></circle>)}</g>)}
  </svg><div className="legend">{series.map((s, i) => <span key={s.name}><i style={{ background: s.color ?? COLORS[i % COLORS.length] }} />{s.name}</span>)}</div></div>;
}
export const ProgressBar = ({ value, max, kind = '' }: { value: number; max: number; kind?: string }) => <div className={'bar ' + kind} role="progressbar" aria-valuenow={value} aria-valuemax={max}><i style={{ width: `${max ? Math.min(100, (value / max) * 100) : 0}%` }} /></div>;

// ── Bottom navigation (mobile cabinets) ──
export function BottomNav({ items, active }: { items: { to: string; label: string; icon: string; badge?: number }[]; active: string }) {
  return <nav className="bottom-nav" style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }} aria-label="Основная навигация">
    {items.map((i) => <a key={i.to} href={'#' + i.to} className={active === i.to ? 'on' : ''} aria-current={active === i.to ? 'page' : undefined}><span style={{ position: 'relative' }}><Icon n={i.icon} s={22} />{!!i.badge && <span className="badge bad" style={{ position: 'absolute', top: -6, right: -14, padding: '0 5px' }}>{i.badge}</span>}</span>{i.label}</a>)}
  </nav>;
}

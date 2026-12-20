import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { api, dt, errText } from '../api';
import { Badge, Card, Empty, Icon, useUi } from './kit';

/**
 * Карта пациентов (T-42). Подложка — OpenStreetMap или MAP_TILE_URL сервера; адреса наружу не уходят.
 * Точку пациента ставят кликом по карте или по GPS телефона на визите.
 */
const PALETTE = ['#1F3B00', '#2563eb', '#c2410c', '#7c3aed', '#0f766e', '#be185d', '#a16207', '#4338ca', '#15803d', '#b91c1c'];
const ASTANA: [number, number] = [51.13, 71.43];
const ST: Record<string, string> = { scheduled: 'запланирован', completed: 'проведён', missed: 'пропущен' };

export interface MapData { own: boolean; points: any[]; unplaced: any[]; districtCenters: { district: string; lat: number; lon: number }[]; tiles: { url: string; attribution: string } }

export default function PatientMap({ data, manage, onChanged }: { data: MapData; manage: boolean; onChanged: () => void }) {
  const ui = useUi();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const [sel, setSel] = useState<any>(null);
  const [placing, setPlacing] = useState<any>(null); // patient waiting for a click
  const placingRef = useRef<any>(null); placingRef.current = placing;

  const colors = useMemo(() => {
    const m = new Map<string, string>(); let i = 0;
    for (const p of [...data.points, ...data.unplaced]) for (const s of p.specialists) if (!m.has(s.id)) m.set(s.id, PALETTE[i++ % PALETTE.length]);
    return m;
  }, [data]);
  const names = useMemo(() => { const m = new Map<string, string>(); for (const p of [...data.points, ...data.unplaced]) for (const s of p.specialists) m.set(s.id, s.name); return m; }, [data]);

  // Create the map once.
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: true }).setView(ASTANA, 11);
    m.attributionControl.setPrefix('Leaflet');
    if (data.tiles.url) L.tileLayer(data.tiles.url, { attribution: data.tiles.attribution, maxZoom: 19 }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => { const p = placingRef.current; if (p) save(p, e.latlng.lat, e.latlng.lng, 'map'); });
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);

  // Draw points whenever data changes.
  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const bounds: L.LatLngExpression[] = [];
    for (const p of data.points) {
      const color = p.specialists.length === 1 ? colors.get(p.specialists[0].id)! : '#475569';
      const exact = p.precision === 'exact';
      const mk = L.circleMarker([p.lat, p.lon], { radius: exact ? 9 : 8, color, weight: exact ? 2 : 2, fillColor: color, fillOpacity: exact ? 0.85 : 0.15, dashArray: exact ? undefined : '3 3' });
      mk.bindTooltip(`${p.name}${exact ? '' : ' (примерно)'}`, { direction: 'top' });
      mk.on('click', () => setSel(p));
      g.addLayer(mk);
      bounds.push([p.lat, p.lon]);
    }
    if (bounds.length) m.fitBounds(L.latLngBounds(bounds), { padding: [32, 32], maxZoom: 14 });
    setTimeout(() => m.invalidateSize(), 0);
  }, [data, colors]);

  useEffect(() => { if (el.current) el.current.style.cursor = placing ? 'crosshair' : ''; }, [placing]);

  async function save(p: any, lat: number, lon: number, source: 'map' | 'gps') {
    try {
      await api.put(`/patients/${p.patientId}/geo`, { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6, source });
      ui.toast(`Точка пациента «${p.name}» сохранена`, 'ok'); setPlacing(null); setSel(null); onChanged();
    } catch (e) { ui.toast(errText(e), 'err'); }
  }
  function gps(p: any) {
    if (!navigator.geolocation) return ui.toast('Телефон не даёт координаты', 'err');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        if (pos.coords.accuracy > 150) { const ok = await ui.ask(`Точность GPS около ${Math.round(pos.coords.accuracy)} м. Сохранить всё равно?`, { confirmText: 'Сохранить', cancelText: 'Отмена' }); if (ok === null) return; }
        save(p, pos.coords.latitude, pos.coords.longitude, 'gps');
      },
      (err) => ui.toast(err.code === 1 ? 'Разрешите доступ к геолокации в браузере' : 'Не удалось получить координаты', 'err'),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  }
  async function clear(p: any) {
    if (await ui.ask(`Убрать точку пациента «${p.name}»?`, { confirmText: 'Убрать', cancelText: 'Отмена' }) === null) return;
    try { await api.put(`/patients/${p.patientId}/geo`, { clear: true }); ui.toast('Точка убрана', 'ok'); setSel(null); onChanged(); } catch (e) { ui.toast(errText(e), 'err'); }
  }

  const exactN = data.points.filter((p) => p.precision === 'exact').length;
  return <>
    {placing && <div className="alert info" role="status"><Icon n="map" /><div style={{ flex: 1 }}>Нажмите на карте место, где живёт <b>{placing.name}</b>.</div><button className="sm" onClick={() => setPlacing(null)}>Отмена</button></div>}
    <div className="pmap-wrap"><div ref={el} className="pmap" role="application" aria-label="Карта пациентов" /></div>
    <div className="row small" style={{ flexWrap: 'wrap', gap: 12, margin: '8px 0 12px' }}>
      {[...colors.entries()].map(([id, c]) => <span key={id} className="row" style={{ gap: 4 }}><span className="pmap-dot" style={{ background: c }} />{names.get(id)}</span>)}
      <span className="row muted" style={{ gap: 4 }}><span className="pmap-dot hollow" />примерно, по центру района</span>
      <span className="muted">Точных точек: {exactN} из {data.points.length + data.unplaced.length}</span>
    </div>
    {sel && <Card className="tight" title={<>{sel.name} {sel.precision === 'exact' ? <Badge kind="ok">{sel.source === 'gps' ? 'по GPS' : 'отмечено'}</Badge> : <Badge kind="warn">примерно</Badge>}</>} actions={<button className="sm ghost" onClick={() => setSel(null)} aria-label="Закрыть"><Icon n="x" s={14} /></button>}>
      <PatientInfo p={sel} />
      <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
        <button className="sm" onClick={() => { setPlacing(sel); setSel(null); }}><Icon n="map" s={14} />Указать на карте</button>
        <button className="sm" onClick={() => gps(sel)}><Icon n="map" s={14} />Я у пациента — взять GPS</button>
        {sel.precision === 'exact' && <button className="sm ghost" onClick={() => clear(sel)}>Убрать точку</button>}
      </div>
    </Card>}
    {data.unplaced.length > 0 && <Card title={`Без точки и без района · ${data.unplaced.length}`}>
      {data.unplaced.map((p) => <div key={p.patientId} className="list-item" style={{ flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 180 }}><PatientInfo p={p} /></div>
        <button className="sm" onClick={() => setPlacing(p)}>На карте</button><button className="sm" onClick={() => gps(p)}>По GPS</button></div>)}
    </Card>}
    {!data.points.length && !data.unplaced.length && <Card><Empty text="За выбранный период визитов нет" icon="map" /></Card>}
    {manage && <DistrictCenters data={data} getCenter={() => map.current?.getCenter()} onChanged={onChanged} />}
  </>;
}

function PatientInfo({ p }: { p: any }) {
  return <div className="small stack" style={{ gap: 2 }}>
    <div>{p.district ?? 'Район не указан'}{p.address ? ` · ${p.address}` : ''}</div>
    <div>Специалист: {p.specialists.map((s: any) => s.name).join(', ')}</div>
    <div>Визитов за период: {p.visits}, проведено {p.visitsDone}{p.nextVisit ? ` · следующий ${dt(p.nextVisit)}` : ''}{(p.riskLevel ?? 1) >= 2 ? <> · <Badge kind="bad">риск {p.riskLevel}</Badge></> : null}</div>
    <details><summary className="muted">Визиты</summary>{p.sessions.map((s: any) => <div key={s.id}>{dt(s.start)} · {s.specialist} · {ST[s.status] ?? s.status}</div>)}</details>
  </div>;
}

function DistrictCenters({ data, getCenter, onChanged }: { data: MapData; getCenter: () => L.LatLng | undefined; onChanged: () => void }) {
  const ui = useUi();
  const [rows, setRows] = useState<{ district: string; lat: number; lon: number }[] | null>(null);
  const list = rows ?? data.districtCenters;
  const known = new Set(list.map((r) => r.district));
  const missing = [...new Set([...data.points, ...data.unplaced].map((p) => p.district).filter((d) => d && !known.has(d)))] as string[];
  const setHere = (district: string) => { const c = getCenter(); if (!c) return; const r = { district, lat: Math.round(c.lat * 1e5) / 1e5, lon: Math.round(c.lng * 1e5) / 1e5 };
    setRows(list.some((x) => x.district === district) ? list.map((x) => (x.district === district ? r : x)) : [...list, r]); };
  return <Card title="Центры районов" actions={rows && <button className="primary sm" onClick={async () => { try { await api.put('/dispatch/district-geo', { rows: list }); ui.toast('Центры районов сохранены', 'ok'); setRows(null); onChanged(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сохранить</button>}>
    <p className="small muted">Пациент без своей точки показывается в центре своего района. Чтобы поправить центр: передвиньте карту так, чтобы центр района был посередине, и нажмите «Сюда».</p>
    <table><thead><tr><th>Район</th><th className="num">Широта</th><th className="num">Долгота</th><th /></tr></thead><tbody>
      {list.map((r) => <tr key={r.district}><td>{r.district}</td><td className="num">{r.lat}</td><td className="num">{r.lon}</td>
        <td className="row"><button className="sm" onClick={() => setHere(r.district)}>Сюда</button><button className="sm ghost" aria-label={`Удалить ${r.district}`} onClick={() => setRows(list.filter((x) => x.district !== r.district))}><Icon n="x" s={14} /></button></td></tr>)}
      {missing.map((d) => <tr key={d}><td>{d}</td><td colSpan={2} className="small muted">центр не задан</td><td><button className="sm" onClick={() => setHere(d)}>Сюда</button></td></tr>)}
    </tbody></table>
  </Card>;
}

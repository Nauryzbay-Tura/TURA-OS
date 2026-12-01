import { useState } from 'react';
import { api, d, errText, kzt, Me, ym } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, Drawer, Empty, ErrorBox, Icon, Loading, useUi } from '../ui/kit';

/** TURA Partner Units — partner share of DISTRIBUTABLE PROFIT of a unit, separate from company ownership. */
export function Units({ me }: { me: Me }) {
  const r = useLoad(() => api.get('/partner-units'));
  const ui = useUi();
  const owner = me.roles.some((x) => x.code === 'owner');
  const [open, setOpen] = useState<any>(null);
  return <>
    <div className="page-head"><h1>Партнёрские подразделения</h1><span className="spacer" />
      {owner && <button className="primary" onClick={async () => { const name = await ui.ask('Новое подразделение', { placeholder: 'Название, например «TURA Караганда»', required: true, confirmText: 'Далее' }); if (!name) return; const city = await ui.ask('Город', { placeholder: 'Город', required: true, confirmText: 'Создать' }); if (!city) return; try { await api.post('/partner-units', { name, city }); ui.toast('Подразделение создано', 'ok'); r.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}><Icon n="plus" s={16} />Подразделение</button>}</div>
    <div className="alert info"><Icon n="help" /><div className="small">Доля партнёра рассчитывается от <b>распределяемой прибыли подразделения</b> (выручка − прямые затраты − операционные расходы − доля общих затрат − резерв), а не от оборота, и не означает долю владения компанией. Оплата личной клинической работы — отдельно, через начисления.</div></div>
    {r.error ? <ErrorBox msg={r.error} /> : !r.data ? <Loading /> : !r.data.length ? <Card><Empty text="Подразделений нет" icon="building" /></Card> :
      <div className="grid g3">{r.data.map((u: any) => <Card key={u.id} title={u.name} actions={<Badge>{u.kind === 'corporate' ? 'общие затраты' : u.city ?? ''}</Badge>}>
        <div className="small">Специалистов: {u.specialists ?? 0}{u.partner_specialists ? ` (команда партнёра: ${u.partner_specialists})` : ''}</div>
        {u.agreement ? <div className="small" style={{ marginTop: 4 }}>Партнёр: <b>{u.agreement.partner_name}</b> · доля {u.agreement.share_bp / 100}% · резерв {u.agreement.reserve_bp / 100}% · с {d(u.agreement.valid_from)}</div> : <div className="small muted" style={{ marginTop: 4 }}>Соглашения нет</div>}
        {u.branch_id && <button className="sm" style={{ marginTop: 8 }} onClick={() => setOpen(u)}>Результат и условия</button>}
      </Card>)}</div>}
    <UnitDrawer u={open} owner={owner} onClose={() => { setOpen(null); r.reload(); }} />
  </>;
}

function UnitDrawer({ u, owner, onClose }: { u: any; owner: boolean; onClose: () => void }) {
  const ui = useUi();
  const [period, setPeriod] = useState(ym());
  const res = useLoad(() => (u ? api.get(`/partner-units/${u.id}/result?period=${period}`) : Promise.resolve(null)), [u?.id, period]);
  const ags = useLoad(() => (u && owner ? api.get(`/partner-units/${u.id}/agreements`) : Promise.resolve([])), [u?.id]);
  const [f, setF] = useState<any>(null);
  if (!u) return null;
  const x = res.data;
  const Row = ({ l, v, b }: { l: string; v: number; b?: boolean }) => <div className="row" style={{ borderBottom: '1px solid var(--line-2)', padding: '4px 0' }}><span style={{ flex: 1 }}>{l}</span>{b ? <b className="num">{kzt(v)}</b> : <span className="num">{kzt(v)}</span>}</div>;
  return <Drawer open onClose={onClose} title={u.name}>
    <div className="filters"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Период" />{x && <Badge kind={x.status === 'approved' ? 'ok' : x.status === 'draft' ? 'warn' : ''}>{({ preview: 'предварительно', draft: 'черновик', approved: 'утверждено' } as any)[x.status]}</Badge>}</div>
    {res.error ? <ErrorBox msg={res.error} /> : !x ? <Loading /> : <>
      <Row l="Заработанная выручка" v={x.earnedRevenueMinor} /><Row l="Прямые затраты (оплата специалистов)" v={-x.directCostMinor} /><Row l="Валовая маржа" v={x.grossMarginMinor} b />
      <Row l="Операционные расходы подразделения" v={-x.directOpexMinor} /><Row l="Доля общих затрат" v={-x.allocatedSharedCostMinor} /><Row l="Прибыль до резерва" v={x.profitBeforeReserveMinor} b />
      <Row l="Резерв" v={-x.reserveMinor} /><Row l="Распределяемая прибыль" v={x.distributableProfitMinor} b />
      <div className="kpi" style={{ marginTop: 10 }}><div className="l">Доля партнёра{x.partnerShareBp != null ? ` (${x.partnerShareBp / 100}%)` : ''}</div><div className="v">{kzt(x.partnerShareMinor)}</div></div>
      {x.lossCarriedNote && <div className="alert warn"><Icon n="alert" />{x.lossCarriedNote}</div>}
      <p className="small muted">{x.note}</p>
      {owner && <div className="row">{x.status === 'preview' && <button onClick={async () => { try { await api.post(`/partner-units/${u.id}/close`, { period }); ui.toast('Результат зафиксирован (черновик)', 'ok'); res.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Зафиксировать период</button>}
        {x.status === 'draft' && x.id && <button className="primary" onClick={async () => { try { await api.post(`/partner-units/results/${x.id}/approve`); ui.toast('Утверждено', 'ok'); res.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Утвердить</button>}</div>}
    </>}
    {owner && <>
      <h3>История условий</h3>
      {(ags.data ?? []).map((a: any) => <div key={a.id} className="small" style={{ marginBottom: 4 }}>{d(a.valid_from)} — {a.valid_to ? d(a.valid_to) : 'действует'} · {a.partner_name} · доля {a.share_bp / 100}% · резерв {a.reserve_bp / 100}%{a.include_shared_costs ? '' : ' · без общих затрат'}</div>)}
      {!f ? <button className="sm" onClick={() => setF({ partnerName: '', share: 30, reserve: 10, shared: true, validFrom: period + '-01', terms: '' })}>Новые условия</button> : <Card className="tight flat">
        <label>Партнёр<input value={f.partnerName} onChange={(e) => setF({ ...f, partnerName: e.target.value })} /></label>
        <div className="grid g2"><label>Доля от распределяемой прибыли, %<input type="number" value={f.share} onChange={(e) => setF({ ...f, share: Number(e.target.value) })} /></label><label>Резерв, %<input type="number" value={f.reserve} onChange={(e) => setF({ ...f, reserve: Number(e.target.value) })} /></label></div>
        <label className="row"><input type="checkbox" style={{ width: 18, minHeight: 18 }} checked={f.shared} onChange={(e) => setF({ ...f, shared: e.target.checked })} />Учитывать долю общих затрат</label>
        <label>Действует с<input type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></label>
        <label>Условия<textarea value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} /></label>
        <div className="row"><button onClick={() => setF(null)}>Отмена</button><button className="primary" disabled={f.partnerName.length < 2} onClick={async () => { try { await api.post(`/partner-units/${u.id}/agreements`, { partnerName: f.partnerName, shareBp: Math.round(f.share * 100), reserveBp: Math.round(f.reserve * 100), includeSharedCosts: f.shared, validFrom: f.validFrom, terms: f.terms || undefined }); ui.toast('Условия сохранены; предыдущие закрыты', 'ok'); setF(null); ags.reload(); res.reload(); } catch (e) { ui.toast(errText(e), 'err'); } }}>Сохранить</button></div>
      </Card>}
    </>}
  </Drawer>;
}

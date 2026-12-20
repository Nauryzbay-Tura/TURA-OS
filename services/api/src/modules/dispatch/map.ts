/**
 * TURA Dispatch — карта пациентов (T-42).
 *
 * Точки ставятся вручную (на карте) или по GPS телефона специалиста на визите.
 * Внешнего геокодирования нет: адреса не покидают систему (ADR-018).
 * Пациент без своей точки показывается в центре района с пометкой «примерно».
 *
 * Доступ: диспетчеры (assignment.manage | assignment.confirm) видят всех пациентов организации
 * в пределах своих филиалов; специалист видит только пациентов своих визитов.
 */
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, q, tx } from '../../db/index.js';
import { auth, parse } from '../../app.js';
import { requirePerm, Ctx, has, assertPatientAccess } from '../../core/rbac.js';
import { audit } from '../../core/audit.js';
import { hidden, forbidden, badRequest } from '../../core/errors.js';
import { localTs } from './planner.js';

/**
 * Подложка карты. По умолчанию — OpenStreetMap (бесплатно, с указанием авторства).
 * Браузер запрашивает у сервера подложки только квадраты карты, адресов и имён там нет.
 * Другой сервер подложек (свой или коммерческий) — переменная MAP_TILE_URL; пустая строка выключает подложку.
 */
export function tileConfig() {
  const url = process.env.MAP_TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const attribution = process.env.MAP_TILE_ATTRIBUTION ?? '© участники OpenStreetMap';
  return { url, attribution };
}
export function tileOrigin(): string[] {
  const { url } = tileConfig();
  try { return url ? [new URL(url.replace(/\{[a-z]\}/g, 'a')).origin] : []; } catch { return []; }
}

const D = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const canDispatch = (c: Ctx) => has(c, 'assignment.manage') || has(c, 'assignment.confirm');

/** Казахстан с запасом: ловит перепутанные широту и долготу. */
export const KZ_BOUNDS = { latMin: 40.5, latMax: 55.5, lonMin: 46.4, lonMax: 87.4 };
const Lat = z.number().min(KZ_BOUNDS.latMin).max(KZ_BOUNDS.latMax);
const Lon = z.number().min(KZ_BOUNDS.lonMin).max(KZ_BOUNDS.lonMax);

/** Детерминированный сдвиг ~до 350 м, чтобы примерные точки одного района не слипались. */
export function jitter(id: string, lat: number, lon: number): [number, number] {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  const a = ((h >>> 0) % 360) * (Math.PI / 180);
  const r = 0.0012 + (((h >>> 9) % 1000) / 1000) * 0.0020; // градусы широты, ≈130–350 м
  return [lat + r * Math.sin(a), lon + (r * Math.cos(a)) / Math.cos((lat * Math.PI) / 180)];
}

export async function mapRoutes(app: FastifyInstance) {
  const db = getPool();

  app.get('/dispatch/map', async (req) => {
    const c = auth(req);
    const f = parse(z.object({ from: D, to: D, specialistId: z.string().uuid().optional(), district: z.string().max(80).optional() }), req.query);
    if (f.to < f.from) throw badRequest('Конец периода раньше начала');
    if ((new Date(f.to).getTime() - new Date(f.from).getTime()) / 864e5 > 62) throw badRequest('Период не больше двух месяцев');
    const own = !canDispatch(c);
    if (own && !c.specialistId) throw hidden('map');
    const params: unknown[] = [c.orgId, localTs(f.from, '00:00'), localTs(f.to, '23:59')];
    const w = [`co.organization_id=$1`, `ts.scheduled_start between $2 and $3`, `ts.status <> 'cancelled'`];
    const add = (sql: string, v: unknown) => { params.push(v); w.push(sql.replace('?', `$${params.length}`)); };
    if (own) add('ts.specialist_id=?', c.specialistId); else if (f.specialistId) add('ts.specialist_id=?', f.specialistId);
    if (!own && c.branchScope) add('p.branch_id = any(?::uuid[])', c.branchScope);
    if (f.district) add('p.district=?', f.district);
    const rows = await q(db, `
      select p.id as patient_id, p.full_name as patient_name, p.district, p.address, p.geo_lat, p.geo_lon, p.geo_source, max(cp.risk_level) as risk_level,
             count(*)::int as visits,
             count(*) filter (where ts.status='completed')::int as visits_done,
             min(ts.scheduled_start) filter (where ts.status='scheduled' and ts.scheduled_end > now()) as next_visit,
             json_agg(json_build_object('id', ts.id, 'start', ts.scheduled_start, 'status', ts.status, 'specialistId', ts.specialist_id, 'specialist', u.full_name) order by ts.scheduled_start) as sessions
        from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
        join specialists sp on sp.id=ts.specialist_id join users u on u.id=sp.user_id left join clinical_profiles cp on cp.patient_id=p.id
       where ${w.join(' and ')}
       group by p.id order by p.full_name`, params);
    const centers = await q(db, `select district, lat, lon from district_geo where organization_id=$1 order by district`, [c.orgId]);
    const byDistrict = new Map(centers.map((x) => [x.district, x]));
    const points = [], unplaced = [];
    for (const r of rows) {
      const specialists = [...new Map((r.sessions as any[]).map((s) => [s.specialistId, { id: s.specialistId, name: s.specialist }])).values()];
      const base = { patientId: r.patient_id, name: r.patient_name, district: r.district, address: r.address, riskLevel: r.risk_level,
        visits: r.visits, visitsDone: r.visits_done, nextVisit: r.next_visit, specialists, sessions: r.sessions };
      if (r.geo_lat != null) { points.push({ ...base, lat: r.geo_lat, lon: r.geo_lon, precision: 'exact', source: r.geo_source }); continue; }
      const ctr = r.district ? byDistrict.get(r.district) : null;
      if (ctr) { const [lat, lon] = jitter(r.patient_id, ctr.lat, ctr.lon); points.push({ ...base, lat, lon, precision: 'district', source: null }); continue; }
      unplaced.push(base);
    }
    return { from: f.from, to: f.to, own, points, unplaced, districtCenters: centers, tiles: tileConfig() };
  });

  /** Поставить или убрать точку пациента. Диспетчер — для пациентов своей зоны; специалист — для своих пациентов (на визите по GPS). */
  app.put('/patients/:id/geo', async (req) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const b = parse(z.union([
      z.object({ lat: Lat, lon: Lon, source: z.enum(['map', 'gps']).default('map') }),
      z.object({ clear: z.literal(true) }),
    ]), req.body);
    if (!canDispatch(c) && !has(c, 'patient.write') && !has(c, 'session.report')) throw forbidden('requires assignment.manage | patient.write | session.report');
    await assertPatientAccess(db, c, id, 'identity');
    return tx(async (t) => {
      if ('clear' in b) {
        await q(t, `update patients set geo_lat=null, geo_lon=null, geo_source=null, geo_updated_at=now(), geo_updated_by=$2 where id=$1`, [id, c.userId]);
        await audit(t, c, 'patient.geo.clear', 'patient', id, { patientId: id });
        return { ok: true, cleared: true };
      }
      await q(t, `update patients set geo_lat=$2, geo_lon=$3, geo_source=$4, geo_updated_at=now(), geo_updated_by=$5 where id=$1`, [id, b.lat, b.lon, b.source, c.userId]);
      // В журнал — только факт и способ, без координат (это адрес пациента).
      await audit(t, c, 'patient.geo.set', 'patient', id, { patientId: id, details: { source: b.source } });
      return { ok: true };
    });
  });

  app.get('/dispatch/district-geo', async (req) => {
    const c = auth(req);
    return q(db, `select district, lat, lon from district_geo where organization_id=$1 order by district`, [c.orgId]);
  });

  app.put('/dispatch/district-geo', async (req) => {
    const c = auth(req); requirePerm(c, 'assignment.confirm', 'settings.manage');
    const b = parse(z.object({ rows: z.array(z.object({ district: z.string().trim().min(1).max(80), lat: Lat, lon: Lon })).max(200) }), req.body);
    await tx(async (t) => {
      await q(t, `delete from district_geo where organization_id=$1`, [c.orgId]);
      for (const r of b.rows) await q(t, `insert into district_geo(organization_id, district, lat, lon) values ($1,$2,$3,$4)
                                          on conflict (organization_id, district) do update set lat=excluded.lat, lon=excluded.lon, updated_at=now()`, [c.orgId, r.district, r.lat, r.lon]);
      await audit(t, c, 'dispatch.district_geo.set', 'district_geo', null, { details: { rows: b.rows.length } });
    });
    return { ok: true };
  });
}

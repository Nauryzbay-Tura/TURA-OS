/**
 * TURA Dispatch planner. Kazakhstan uses a single UTC+5 offset (since 2024-03-01), so local time = UTC+05:00.
 * Rules for a session slot [start, end) of a specialist:
 *  1. lies fully inside one working-hours interval of that weekday (default Mon–Sat 08:00–20:00 if none configured)
 *  2. does not intersect time-off
 *  3. keeps a travel gap to neighbouring sessions of OTHER patients: travel(district_a → district_b)
 *     (district_travel matrix; same district → 15 min; unknown pair → specialist.travel_buffer_minutes)
 */
import { Db, one, q } from '../../db/index.js';

export const TZ_OFFSET = '+05:00';
const MIN = 60_000;
export const localTs = (date: string, time: string) => new Date(`${date}T${time.slice(0, 5)}:00${TZ_OFFSET}`);
export const localDate = (d: Date) => new Date(d.getTime() + 5 * 3600_000).toISOString().slice(0, 10);
const isoWeekday = (date: string) => { const w = new Date(date + 'T12:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };
const addDays = (date: string, n: number) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export interface Busy { start: Date; end: Date; district: string | null; patientId: string; sessionId: string }
export interface SpecialistCalendar {
  hours: Map<number, { start: number; end: number }[]>;
  timeOff: { start: Date; end: Date; kind: string }[];
  busy: Busy[];
  buffer: number;
  travel: (from: string | null, to: string | null) => number;
  defaultHours: boolean;
}

export async function loadCalendar(db: Db, specialistId: string, from: Date, to: Date, opts: { excludeAssignmentId?: string; excludeSessionId?: string } = {}): Promise<SpecialistCalendar> {
  const sp = await one(db, `select sp.travel_buffer_minutes, u.organization_id from specialists sp join users u on u.id=sp.user_id where sp.id=$1`, [specialistId]);
  const wh = await q(db, `select weekday, start_time::text s, end_time::text e from specialist_working_hours where specialist_id=$1 order by weekday, start_time`, [specialistId]);
  const hours = new Map<number, { start: number; end: number }[]>();
  if (wh.length) for (const r of wh) hours.set(r.weekday, [...(hours.get(r.weekday) ?? []), { start: toMin(r.s), end: toMin(r.e) }]);
  else for (let d = 1; d <= 6; d++) hours.set(d, [{ start: 8 * 60, end: 20 * 60 }]);
  const pad = 24 * 3600_000;
  const timeOff = (await q(db, `select kind, starts_at, ends_at from specialist_time_off where specialist_id=$1 and ends_at > $2 and starts_at < $3`, [specialistId, new Date(from.getTime() - pad), new Date(to.getTime() + pad)]))
    .map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at), kind: r.kind }));
  const busy = (await q(db, `select ts.id, ts.scheduled_start, ts.scheduled_end, co.patient_id, p.district from therapy_sessions ts join courses co on co.id=ts.course_id join patients p on p.id=co.patient_id
                              where ts.specialist_id=$1 and ts.status in ('scheduled','completed') and ts.scheduled_end > $2 and ts.scheduled_start < $3
                                and ts.assignment_id is distinct from $4::uuid and ts.id is distinct from $5::uuid`,
    [specialistId, new Date(from.getTime() - pad), new Date(to.getTime() + pad), opts.excludeAssignmentId ?? null, opts.excludeSessionId ?? null]))
    .map((r) => ({ start: new Date(r.scheduled_start), end: new Date(r.scheduled_end), district: r.district, patientId: r.patient_id, sessionId: r.id }));
  const matrix = await q(db, `select from_district, to_district, minutes from district_travel where organization_id=$1`, [sp.organization_id]);
  const M = new Map(matrix.map((m) => [`${m.from_district}→${m.to_district}`, m.minutes]));
  const buffer = sp.travel_buffer_minutes;
  const travel = (a: string | null, b: string | null) => {
    if (a && b && M.has(`${a}→${b}`)) return M.get(`${a}→${b}`)!;
    if (a && b && M.has(`${b}→${a}`)) return M.get(`${b}→${a}`)!;
    if (a && b && a === b) return Math.min(15, buffer);
    return buffer;
  };
  return { hours, timeOff, busy, buffer, travel, defaultHours: wh.length === 0 };
}

export type SlotIssue = 'outside_hours' | 'time_off' | 'overlap' | 'travel';

/** Why a slot is not possible (empty array = ok). */
export function slotIssues(cal: SpecialistCalendar, start: Date, minutes: number, district: string | null, patientId: string): { issue: SlotIssue; detail: string }[] {
  const end = new Date(start.getTime() + minutes * MIN);
  const date = localDate(start);
  const sMin = toMin(new Date(start.getTime() + 5 * 3600_000).toISOString().slice(11, 16));
  const out: { issue: SlotIssue; detail: string }[] = [];
  const intervals = cal.hours.get(isoWeekday(date)) ?? [];
  if (!intervals.some((i) => sMin >= i.start && sMin + minutes <= i.end)) out.push({ issue: 'outside_hours', detail: intervals.length ? `рабочее время ${intervals.map((i) => `${fromMin(i.start)}–${fromMin(i.end)}`).join(', ')}` : 'выходной день' });
  for (const t of cal.timeOff) if (t.start < end && t.end > start) out.push({ issue: 'time_off', detail: t.kind });
  for (const b of cal.busy) {
    if (b.start < end && b.end > start) { out.push({ issue: 'overlap', detail: `занятие ${b.start.toISOString()}` }); continue; }
    if (b.patientId === patientId) continue;
    const gapBefore = (start.getTime() - b.end.getTime()) / MIN;  // existing ends before candidate starts
    const gapAfter = (b.start.getTime() - end.getTime()) / MIN;   // existing starts after candidate ends
    if (gapBefore >= 0 && gapBefore < cal.travel(b.district, district)) out.push({ issue: 'travel', detail: `нужно ${cal.travel(b.district, district)} мин на дорогу после предыдущего визита` });
    if (gapAfter >= 0 && gapAfter < cal.travel(district, b.district)) out.push({ issue: 'travel', detail: `нужно ${cal.travel(district, b.district)} мин на дорогу до следующего визита` });
  }
  return out;
}

/**
 * Plan `count` sessions at `time` from `startDate`, skipping days where the specialist is not available.
 * Returns null if not all sessions fit within `maxDays`.
 */
export async function planSlots(db: Db, p: { specialistId: string; startDate: string; time: string; minutes: number; count: number; district: string | null; patientId: string; excludeAssignmentId?: string; maxDays?: number }) {
  const maxDays = p.maxDays ?? Math.max(30, p.count * 3);
  const cal = await loadCalendar(db, p.specialistId, localTs(p.startDate, '00:00'), localTs(addDays(p.startDate, maxDays), '23:59'), { excludeAssignmentId: p.excludeAssignmentId });
  const dates: string[] = []; const skipped: { date: string; reasons: string[] }[] = [];
  for (let i = 0; i < maxDays && dates.length < p.count; i++) {
    const d = addDays(p.startDate, i);
    const issues = slotIssues(cal, localTs(d, p.time), p.minutes, p.district, p.patientId);
    if (!issues.length) dates.push(d);
    else if (isoWeekday(d) !== 7 || !cal.defaultHours) skipped.push({ date: d, reasons: [...new Set(issues.map((x) => x.issue))] });
  }
  if (dates.length < p.count) return null;
  return { dates, skipped, firstDate: dates[0], lastDate: dates[dates.length - 1], shifted: dates[0] !== p.startDate };
}

/** Free intervals of a day (local times) of at least `minutes`, honouring hours, time-off and busy blocks (+travel buffer). */
export async function freeSlots(db: Db, specialistId: string, date: string, minutes: number, stepMinutes = 15, district: string | null = null, patientId = '00000000-0000-0000-0000-000000000000') {
  const cal = await loadCalendar(db, specialistId, localTs(date, '00:00'), localTs(date, '23:59'));
  const intervals = cal.hours.get(isoWeekday(date)) ?? [];
  const ok: string[] = [];
  for (const i of intervals) for (let m = i.start; m + minutes <= i.end; m += stepMinutes) {
    if (!slotIssues(cal, localTs(date, fromMin(m)), minutes, district, patientId).length) ok.push(fromMin(m));
  }
  // compress consecutive starts into ranges
  const ranges: { from: string; to: string }[] = [];
  for (const t of ok) {
    const last = ranges[ranges.length - 1];
    if (last && toMin(t) - toMin(last.to) === stepMinutes) last.to = t; else ranges.push({ from: t, to: t });
  }
  return { date, minutes, startTimes: ok, ranges: ranges.map((r) => ({ earliestStart: r.from, latestStart: r.to })), hours: intervals.map((i) => ({ from: fromMin(i.start), to: fromMin(i.end) })) };
}

/** Available vs booked minutes over [from, to] (local dates). */
export async function utilization(db: Db, specialistId: string, from: string, to: string) {
  const cal = await loadCalendar(db, specialistId, localTs(from, '00:00'), localTs(to, '23:59'));
  let available = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const i of cal.hours.get(isoWeekday(d)) ?? []) {
      const s = localTs(d, fromMin(i.start)), e = localTs(d, fromMin(i.end));
      let mins = (e.getTime() - s.getTime()) / MIN;
      for (const t of cal.timeOff) { const os = Math.max(s.getTime(), t.start.getTime()), oe = Math.min(e.getTime(), t.end.getTime()); if (oe > os) mins -= (oe - os) / MIN; }
      available += Math.max(0, mins);
    }
  }
  const lo = localTs(from, '00:00').getTime(), hi = localTs(to, '23:59').getTime();
  const inRange = cal.busy.filter((b) => b.start.getTime() >= lo && b.start.getTime() <= hi).sort((a, b) => a.start.getTime() - b.start.getTime());
  const booked = inRange.reduce((s, b) => s + (b.end.getTime() - b.start.getTime()) / MIN, 0);
  let travel = 0;
  for (let k = 1; k < inRange.length; k++) {
    const a = inRange[k - 1], b = inRange[k];
    if (localDate(a.start) === localDate(b.start) && a.patientId !== b.patientId) travel += cal.travel(a.district, b.district);
  }
  return { availableMinutes: Math.round(available), bookedMinutes: Math.round(booked), travelMinutes: travel, sessions: inRange.length,
    utilizationPct: available ? Math.round(((booked + travel) / available) * 1000) / 10 : null, defaultHours: cal.defaultHours };
}

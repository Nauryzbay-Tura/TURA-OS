/**
 * Structured quick session report (target ≤ 90 s). Required fields depend on patient risk and the approved plan —
 * never "fill everything every time".
 */
import { z } from 'zod';

export const DEFAULT_CATEGORIES: [string, string][] = [
  ['transfers', 'Трансферы'], ['postural', 'Постуральный контроль'], ['balance', 'Баланс'], ['gait', 'Ходьба'],
  ['upper_limb', 'Верхняя конечность'], ['lower_limb', 'Нижняя конечность'], ['pnf', 'PNF'], ['bobath', 'Bobath'],
  ['functional', 'Функциональная тренировка'], ['family_training', 'Обучение семьи'], ['breathing', 'Дыхательные упражнения'], ['other', 'Другое'],
];

export const ASSIST = ['independent', 'supervision', 'minimal', 'moderate', 'maximal', 'dependent'] as const;
export const ASSIST_RU: Record<string, string> = { independent: 'самостоятельно', supervision: 'под наблюдением', minimal: 'минимальная помощь', moderate: 'умеренная помощь', maximal: 'максимальная помощь', dependent: 'полная зависимость' };

const Bp = z.object({ sys: z.number().int().min(60).max(260), dia: z.number().int().min(30).max(160) });
export const StructuredSchema = z.object({
  items: z.array(z.object({
    category: z.string().min(1).max(40),
    minutes: z.number().int().min(0).max(240).optional(),
    reps: z.number().int().min(0).max(1000).optional(),
    distanceM: z.number().min(0).max(5000).optional(),
    assistance: z.enum(ASSIST).optional(),
    note: z.string().max(300).optional(),
  })).max(20).default([]),
  aids: z.array(z.enum(['none', 'cane', 'quad_cane', 'walker', 'rollator', 'wheelchair', 'orthosis', 'parallel_bars', 'other'])).max(5).optional(),
  tolerance: z.enum(['good', 'moderate', 'poor']).optional(),
  fatigue: z.number().int().min(0).max(10).optional(),           // 0–10
  bpBefore: Bp.optional(), bpAfter: Bp.optional(),
  hr: z.number().int().min(30).max(220).optional(),
  spo2: z.number().int().min(70).max(100).optional(),
  complaints: z.array(z.enum(['none', 'pain', 'dizziness', 'shortness_of_breath', 'chest_pain', 'headache', 'nausea', 'weakness', 'other'])).max(6).optional(),
  painScore: z.number().int().min(0).max(10).optional(),
});
export type Structured = z.infer<typeof StructuredSchema>;

/** Required metrics for this patient: risk ≥ 2 → BP before/after and HR; plan can add spo2 / bp / hr. */
export function requiredMetrics(riskLevel: number, planRequired: string[] = []): Set<string> {
  const r = new Set(planRequired);
  if (riskLevel >= 2) { r.add('bp'); r.add('hr'); }
  return r;
}

export function validateRequired(s: Structured, req: Set<string>): string[] {
  const miss: string[] = [];
  if (!s.items.length) miss.push('хотя бы одна категория вмешательств');
  if (req.has('bp') && (!s.bpBefore || !s.bpAfter)) miss.push('АД до и после занятия');
  if (req.has('hr') && s.hr === undefined) miss.push('ЧСС');
  if (req.has('spo2') && s.spo2 === undefined) miss.push('SpO2');
  return miss;
}

/** Safety rules (approved clinical thresholds — to be confirmed by the medical director). */
export function safetyAlerts(s: Structured): string[] {
  const a: string[] = [];
  for (const [k, bp] of [['до', s.bpBefore], ['после', s.bpAfter]] as const)
    if (bp && (bp.sys >= 180 || bp.dia >= 110)) a.push(`АД ${k} занятия ${bp.sys}/${bp.dia} — выше порога 180/110`);
    else if (bp && bp.sys < 90) a.push(`АД ${k} занятия ${bp.sys}/${bp.dia} — гипотония`);
  if (s.hr !== undefined && (s.hr > 130 || s.hr < 45)) a.push(`ЧСС ${s.hr} — вне безопасного диапазона`);
  if (s.spo2 !== undefined && s.spo2 < 92) a.push(`SpO2 ${s.spo2}% — ниже 92%`);
  if (s.complaints?.includes('chest_pain')) a.push('Жалоба на боль в груди');
  if (s.complaints?.includes('shortness_of_breath') && s.tolerance === 'poor') a.push('Одышка при плохой переносимости нагрузки');
  return a;
}

/** Human-readable summary stored in the legacy text fields (shown in clinical journal and documents). */
export function summarize(s: Structured, names: Map<string, string>) {
  const items = s.items.map((i) => {
    const parts = [names.get(i.category) ?? i.category];
    if (i.minutes) parts.push(`${i.minutes} мин`);
    if (i.reps) parts.push(`${i.reps} повт.`);
    if (i.distanceM) parts.push(`${i.distanceM} м`);
    if (i.assistance) parts.push(ASSIST_RU[i.assistance]);
    if (i.note) parts.push(i.note);
    return parts.join(', ');
  }).join('; ');
  const vit: string[] = [];
  if (s.bpBefore) vit.push(`АД до ${s.bpBefore.sys}/${s.bpBefore.dia}`);
  if (s.bpAfter) vit.push(`после ${s.bpAfter.sys}/${s.bpAfter.dia}`);
  if (s.hr !== undefined) vit.push(`ЧСС ${s.hr}`);
  if (s.spo2 !== undefined) vit.push(`SpO2 ${s.spo2}%`);
  const tol = { good: 'хорошая', moderate: 'удовлетворительная', poor: 'плохая' } as const;
  const response = [s.tolerance ? `Переносимость ${tol[s.tolerance]}` : '', s.fatigue !== undefined ? `утомляемость ${s.fatigue}/10` : '', s.painScore !== undefined ? `боль ${s.painScore}/10` : '']
    .filter(Boolean).join(', ');
  return { interventions: items, safety: vit.join(', '), response };
}

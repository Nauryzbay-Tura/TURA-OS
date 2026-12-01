/**
 * TURA Matching Engine v1 — explainable, deterministic, configurable.
 * Hard clinical constraints are applied BEFORE scoring and can never be outweighed by points (§11.2).
 */
export interface MatchWeights { competence: number; quality: number; geography: number; availability: number; continuity: number; }
export const DEFAULT_WEIGHTS: MatchWeights = { competence: 0.35, quality: 0.2, geography: 0.2, availability: 0.15, continuity: 0.1 };

export interface AssignmentReq {
  requiredCompetencies: string[];
  riskLevel: number;           // 1..3
  complexity: number;          // 1..3
  district: string | null;
  language: string;            // patient's preferred language
  patientId: string;
}

export interface Candidate {
  specialistId: string;
  name: string;
  isActive: boolean;
  maxRiskLevel: number;
  level: 'associate' | 'practitioner' | 'advanced' | 'clinical_lead' | 'medical_director';
  verifiedCompetencies: string[];   // only manually verified & not expired
  districts: string[];
  languages: string[];
  qualityScore: number;             // 0..1
  activeCourses: number;
  maxActiveCourses: number;
  treatedPatientIds: string[];
  hasScheduleConflict: boolean;
  /** days the first session would shift from the requested start because of the specialist's calendar */
  startShiftDays?: number;
}

export interface MatchResult {
  specialistId: string;
  name: string;
  eligible: boolean;
  score: number;                    // 0..100
  blockers: string[];
  components: Record<keyof MatchWeights, { value: number; weight: number; points: number; why: string }>;
}

const LEVEL_RANK = { associate: 0, practitioner: 1, advanced: 2, clinical_lead: 3, medical_director: 4 } as const;

export function normalizeWeights(w: MatchWeights): MatchWeights {
  const sum = Object.values(w).reduce((a, b) => a + b, 0);
  if (sum <= 0) return DEFAULT_WEIGHTS;
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v / sum])) as unknown as MatchWeights;
}

export function scoreCandidate(req: AssignmentReq, c: Candidate, weights: MatchWeights = DEFAULT_WEIGHTS): MatchResult {
  const w = normalizeWeights(weights);
  const blockers: string[] = [];
  if (!c.isActive) blockers.push('Специалист неактивен');
  const missing = req.requiredCompetencies.filter((x) => !c.verifiedCompetencies.includes(x));
  if (missing.length) blockers.push(`Нет подтверждённых компетенций: ${missing.join(', ')}`);
  if (c.maxRiskLevel < req.riskLevel) blockers.push(`Допуск по риску ${c.maxRiskLevel} < требуемого ${req.riskLevel}`);
  if (req.complexity >= 3 && LEVEL_RANK[c.level] < LEVEL_RANK.advanced) blockers.push('Сложный случай требует уровня TURA Advanced или выше');
  if (c.activeCourses >= c.maxActiveCourses) blockers.push('Нет свободной мощности');
  if (c.hasScheduleConflict) blockers.push('Нет свободных слотов в расписании на весь курс');

  // Competence: required are a gate; beyond that, level adds depth.
  const competence = Math.min(1, 0.6 + 0.1 * LEVEL_RANK[c.level]);
  const quality = Math.max(0, Math.min(1, c.qualityScore));
  const geography = !req.district ? 0.5 : c.districts.includes(req.district) ? 1 : 0.2;
  const shift = c.startShiftDays ?? 0;
  const availability = (c.maxActiveCourses > 0 ? Math.max(0, 1 - c.activeCourses / c.maxActiveCourses) : 0) * Math.max(0, 1 - shift / 7);
  const continuity = c.treatedPatientIds.includes(req.patientId) ? 1 : 0;
  const langOk = c.languages.includes(req.language);

  const comp = (value: number, weight: number, why: string) => ({ value: round(value), weight: round(weight), points: round(value * weight * 100), why });
  const components = {
    competence: comp(competence, w.competence, `уровень ${c.level}; обязательные компетенции ${missing.length ? 'не все' : 'подтверждены'}`),
    quality: comp(quality, w.quality, `индекс качества ${quality.toFixed(2)}`),
    geography: comp(geography, w.geography, req.district ? (geography === 1 ? `работает в районе ${req.district}` : `район ${req.district} не в списке`) : 'район не указан'),
    availability: comp(availability, w.availability, `загрузка ${c.activeCourses}/${c.maxActiveCourses}${shift ? `; старт сдвинется на ${shift} дн.` : ''}`),
    continuity: comp(continuity, w.continuity, continuity ? 'уже вёл этого пациента' : 'новый для пациента'),
  };
  let score = Object.values(components).reduce((a, x) => a + x.points, 0);
  if (!langOk) score *= 0.9; // soft: language preference
  return { specialistId: c.specialistId, name: c.name, eligible: blockers.length === 0, score: round(score), blockers, components };
}

export function rank(req: AssignmentReq, cs: Candidate[], w?: MatchWeights): MatchResult[] {
  return cs.map((c) => scoreCandidate(req, c, w)).sort((a, b) =>
    Number(b.eligible) - Number(a.eligible) || b.score - a.score || a.specialistId.localeCompare(b.specialistId));
}

const round = (x: number) => Math.round(x * 100) / 100;

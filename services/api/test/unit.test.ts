import { describe, it, expect } from 'vitest';
import { allocate, mulDiv, kzt } from '../src/core/money.js';
import { scoreCandidate, rank, Candidate } from '../src/modules/marketplace/matching.js';
import { planDates } from '../src/modules/marketplace/routes.js';

describe('money', () => {
  it('allocates without losing tiyn', () => {
    expect(allocate(100, 3)).toEqual([34, 33, 33]);
    expect(allocate(kzt(150000), 10).reduce((a, b) => a + b)).toBe(kzt(150000));
  });
  it('mulDiv rounds half up with integers only', () => { expect(mulDiv(1000, 1, 3)).toBe(333); expect(mulDiv(1001, 1, 2)).toBe(501); });
});

const base: Candidate = { specialistId: 'a', name: 'A', isActive: true, maxRiskLevel: 3, level: 'practitioner', verifiedCompetencies: ['stroke_rehab'],
  districts: ['Есиль'], languages: ['ru'], qualityScore: 0.8, activeCourses: 1, maxActiveCourses: 4, treatedPatientIds: [], hasScheduleConflict: false };
const req = { requiredCompetencies: ['stroke_rehab'], riskLevel: 2, complexity: 1, district: 'Есиль', language: 'ru', patientId: 'p1' };

describe('matching engine', () => {
  it('hard constraints override any score', () => {
    const r = scoreCandidate(req, { ...base, maxRiskLevel: 1, qualityScore: 1 });
    expect(r.eligible).toBe(false);
    const ranked = rank(req, [{ ...base, specialistId: 'hi', maxRiskLevel: 1, qualityScore: 1 }, { ...base, specialistId: 'lo', qualityScore: 0.1 }]);
    expect(ranked[0].specialistId).toBe('lo');
  });
  it('continuity and geography add explainable points', () => {
    const a = scoreCandidate(req, base);
    const b = scoreCandidate(req, { ...base, treatedPatientIds: ['p1'] });
    expect(b.score - a.score).toBeCloseTo(10, 5);
    expect(scoreCandidate(req, { ...base, districts: [] }).components.geography.why).toMatch(/не в списке/);
  });
  it('complex cases require Advanced level', () => {
    expect(scoreCandidate({ ...req, complexity: 3 }, base).blockers.join()).toMatch(/Advanced/);
  });
  it('weights are configurable and normalised', () => {
    const onlyGeo = scoreCandidate(req, base, { competence: 0, quality: 0, geography: 1, availability: 0, continuity: 0 });
    expect(onlyGeo.score).toBe(100);
  });
});

describe('schedule', () => {
  it('skips Sundays', () => {
    const d = planDates('2026-12-05', 3); // Sat
    expect(d).toEqual(['2026-12-05', '2026-12-07', '2026-12-08']);
  });
});

/**
 * Fills a running dev server with a SYNTHETIC demo story via the public HTTP API (same path as users).
 * Usage: BASE=http://127.0.0.1:8080 npx tsx scripts/demo-scenario.ts
 */
const BASE = process.env.BASE ?? 'http://127.0.0.1:8080';
const PW = 'tura-demo-2026';

async function login(email: string, password = PW) {
  const r = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tura-csrf': '1' }, body: JSON.stringify({ email, password }) });
  if (!r.ok) throw new Error(`login ${email}: ${r.status}`);
  const cookie = r.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${BASE}/api/v1${url}`, { method, headers: { cookie, 'x-tura-csrf': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(j)}`);
    return j;
  };
  return { get: (u: string) => call('GET', u), post: (u: string, b: unknown = {}) => call('POST', u, b), put: (u: string, b: unknown) => call('PUT', u, b), patch: (u: string, b: unknown) => call('PATCH', u, b) };
}

const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

(async () => {
  const [mgr, doc, sup, fin, i1] = await Promise.all(['manager', 'doctor', 'supervisor', 'finance', 'instructor1'].map((n) => login(`${n}@tura.test`)));
  const me = await doc.get('/auth/me');
  // Funnel filler leads (synthetic)
  const filler: [string, string, string][] = [['Айгерим С. (синтетика)', 'instagram', 'new'], ['Болат К. (синтетика)', 'whatsapp', 'qualification'], ['Гульнара Т. (синтетика)', 'website', 'awaiting_contact'],
    ['Дамир Е. (синтетика)', 'instagram', 'fit_for_consultation'], ['Жанна М. (синтетика)', 'patient_referral', 'postponed']];
  for (const [n, s, st] of filler) { const l = await mgr.post('/crm/leads', { contactName: n, sourceCode: s, district: 'Есиль', utm: s === 'instagram' ? { utm_campaign: 'reels_dec', utm_content: 'K1' } : {} }); if (st !== 'new') await mgr.patch(`/crm/leads/${l.id}/stage`, { to: st }); }

  // Main story: active course, 5/10 sessions done
  const lead = await mgr.post('/crm/leads', { contactName: 'Ерлан Н. (синтетика)', phone: '+77019990001', sourceCode: 'instagram', district: 'Есиль', utm: { utm_campaign: 'reels_dec', utm_content: 'E2' }, preliminaryInfo: 'Со слов дочери: инсульт 2 мес назад, ходит с поддержкой' });
  await mgr.patch(`/crm/leads/${lead.id}/stage`, { to: 'fit_for_consultation' });
  const cons = await mgr.post(`/crm/leads/${lead.id}/consultations`, { physicianId: me.id, scheduledAt: new Date(Date.now() - 8 * 864e5).toISOString() });
  const p = await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: 'Ерлан Нурланович (синтетика)', birthDate: '1961-03-02', district: 'Есиль' });
  for (const kind of ['personal_data', 'medical_treatment', 'family_access']) await mgr.post(`/patients/${p.id}/consents`, { kind, grantedByName: 'Ерлан Нурланович (синтетика)' });
  await doc.post(`/consultations/${cons.id}/complete`);
  await doc.put(`/patients/${p.id}/clinical-profile`, { primaryDiagnosis: 'Последствия ишемического инсульта, правосторонний гемипарез (синтетика)', icd10: 'I69.3', riskLevel: 2, redFlags: 'АД > 180/110 — занятие не начинать, связаться с врачом', responsiblePhysicianId: me.id });
  const b0 = await doc.post(`/patients/${p.id}/assessments`, { templateCode: 'barthel', kind: 'baseline', values: { feeding: 5, bathing: 0, grooming: 0, dressing: 5, bowels: 10, bladder: 10, toilet: 5, transfers: 10, mobility: 5, stairs: 0 } });
  const t0 = await doc.post(`/patients/${p.id}/assessments`, { templateCode: 'tug', kind: 'baseline', values: { seconds: 34 } });
  await doc.post(`/assessments/${b0.id}/sign`); await doc.post(`/assessments/${t0.id}/sign`);
  const plan = await doc.post(`/patients/${p.id}/plans`, { summary: 'Трансферы, тренировка ходьбы с опорой, функция правой руки', approaches: 'PNF, функциональная тренировка', precautions: 'Контроль АД до и после занятия' });
  await doc.post(`/plans/${plan.id}/approve`);
  await doc.post(`/patients/${p.id}/goals`, { horizon: 'short', text: 'Самостоятельный трансфер кровать–кресло под наблюдением', target: 'под наблюдением' });
  await doc.post(`/patients/${p.id}/goals`, { horizon: 'long', text: 'Ходьба по квартире с тростью без помощи', target: 'FAC 4' });
  const course = await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' });
  const pay = await mgr.post(`/invoices/${course.invoice.id}/payments`, { amountMinor: course.invoice.amount_minor, method: 'kaspi_transfer', externalRef: 'SYNTH-DEMO-1' });
  await fin.post(`/payments/${pay.id}/confirm`);
  const asg = await mgr.post(`/courses/${course.id}/assignments`, { rehabType: 'Постинсультная реабилитация', requiredCompetencies: ['stroke_rehab', 'gait_training'], complexity: 2, startDate: day(-6), sessionTime: '10:00' });
  await doc.post(`/assignments/${asg.id}/review`);
  await mgr.post(`/assignments/${asg.id}/publish`, { topN: 3 });
  const offers = await i1.get('/pro/offers');
  await i1.post(`/pro/offers/${offers[0].id}/accept`);
  await doc.post(`/assignments/${asg.id}/confirm`);
  const sessions = await i1.get('/pro/sessions');
  const past = sessions.filter((s: any) => new Date(s.scheduled_start) < new Date());
  for (const [k, s] of past.entries()) await i1.put(`/pro/sessions/${s.id}/report`, {
    structured: { items: [{ category: 'transfers', minutes: 15, reps: 10, assistance: k < 2 ? 'moderate' : 'minimal' }, { category: 'gait', minutes: 20, distanceM: 30 + k * 10, assistance: 'moderate' }, { category: 'upper_limb', minutes: 15, reps: 20, assistance: 'minimal' }],
      aids: ['quad_cane'], tolerance: 'moderate', fatigue: 5, bpBefore: { sys: 142 + k, dia: 84 }, bpAfter: { sys: 148 + k, dia: 86 }, hr: 82, spo2: 96, complaints: ['weakness'], painScore: 2 },
    observations: 'Переносит удовлетворительно, к концу занятия утомление', familyRecommendations: 'Ежедневно: вставание со стула 3×5 под присмотром', submit: true });
  const pend = await sup.get('/sessions/pending-confirmation');
  for (const s of pend.slice(0, Math.max(0, pend.length - 1))) await sup.post(`/sessions/${s.id}/confirm`);
  await mgr.post(`/patients/${p.id}/family`, { fullName: 'Дочь пациента (синтетика)', email: 'family@tura.test', relation: 'дочь', consentId: (await mgr.get(`/patients/${p.id}`)).consents.find((c: any) => c.kind === 'family_access').id, initialPassword: PW });
  await fin.post('/finance/expenses', { category: 'advertising', amountMinor: 25_000_000, incurredOn: day(-10), description: 'Таргет Instagram (синтетика)', leadSourceCode: 'instagram' });
  await fin.post('/finance/expenses', { category: 'ai_services', amountMinor: 3_000_000, incurredOn: day(-5), description: 'AI-сервисы (синтетика)' });

  // A second patient at 'awaiting payment' with a pending (unreconciled) payment
  const l2 = await mgr.post('/crm/leads', { contactName: 'Сауле А. (синтетика)', sourceCode: 'medical_referral', partnerCode: 'MD-DEMO01', district: 'Сарыарка' });
  const p2 = await mgr.post(`/crm/leads/${l2.id}/patient`, { fullName: 'Сауле Ахметовна (синтетика)' });
  const c2 = await mgr.post(`/patients/${p2.id}/courses`, { serviceCode: 'course_lead_10', discountMinor: 1_000_000 });
  await mgr.post(`/invoices/${c2.invoice.id}/payments`, { amountMinor: 11_500_000, method: 'kaspi_pay', externalRef: 'SYNTH-DEMO-2' });
  // Documents: rehab plan approved and visible to the family (PDF/DOCX export in the UI)
  for (const kind of ['rehab_plan', 'family_recommendations']) {
    const dd = await doc.post(`/patients/${p.id}/documents/generate`, { kind }).catch(() => null);
    if (dd?.id) await doc.post(`/documents/${dd.id}/approve`, { visibleToFamily: true });
  }
  // P2/P3 extras: compensation plan, budget, travel matrix, time off, supervision, family feedback, partner CRM
  const own = await login('owner@tura.test');
  await fin.post('/finance/compensation-plans', { model: 'per_session', amountMinor: 900_000, validFrom: day(-60), serviceCode: 'course_instructor_10', note: 'Базовая ставка (синтетика)' }).catch(() => {});
  const ym = day(0).slice(0, 7);
  for (const [metric, planned] of [['earned_revenue', 300_000_000], ['cash_in', 280_000_000], ['opex', 60_000_000], ['new_paying_patients', 8]] as const) await own.put('/finance/budgets', { period: ym, metric, planned });
  await mgr.put('/dispatch/travel-matrix', { rows: [{ from: 'Есиль', to: 'Сарыарка', minutes: 35 }, { from: 'Есиль', to: 'Алматы', minutes: 30 }, { from: 'Сарыарка', to: 'Байконур', minutes: 25 }] }).catch(() => {});
  const sp2 = (await own.get('/specialists')).find((x: any) => x.full_name.includes('Ержан'));
  if (sp2) await own.post(`/dispatch/specialists/${sp2.id}/time-off`, { kind: 'training', startsAt: `${day(3)}T00:00:00+05:00`, endsAt: `${day(4)}T23:59:00+05:00`, note: 'Курс PNF (синтетика)' }).catch(() => {});
  await i1.post('/pro/supervision', { patientId: p.id, question: 'После занятия усиливается спастичность в кисти — снижать нагрузку или менять упражнения? (синтетика)' });
  const fam = await login('family@tura.test');
  await fam.post(`/family/patients/${p.id}/feedback`, { rating: 5, text: 'Видим, что папа увереннее встаёт (синтетика)' });
  const partners = await own.get('/partners');
  const md = partners.find((x: any) => x.referral_code === 'MD-DEMO01');
  if (md) {
    await own.post(`/partners/${md.id}/interactions`, { kind: 'meeting', summary: 'Презентация программы домашней реабилитации, обсудили критерии направления (синтетика)', nextStep: 'Передать памятку для пациентов', nextStepAt: `${day(5)}T10:00:00+05:00` });
    await own.post(`/partners/${md.id}/agreements`, { kind: 'information_exchange', number: 'ИО-01', startsOn: day(-20), terms: 'Обмен информацией о пациентах только с их согласия (синтетика)' });
  }
  console.log(`demo ready: ${past.length} sessions reported; open ${BASE}`);
})().catch((e) => { console.error(e); process.exit(1); });

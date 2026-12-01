/** Money in integer minor units (tiyn). 1 KZT = 100 tiyn. No floating point arithmetic on money. */
export type Minor = number;

export function assertMinor(v: number, label = 'amount'): Minor {
  if (!Number.isSafeInteger(v)) throw new Error(`${label} must be a safe integer of minor units`);
  return v;
}
export const kzt = (tenge: number): Minor => assertMinor(Math.round(tenge * 100));
export const add = (...xs: Minor[]): Minor => assertMinor(xs.reduce((a, b) => a + b, 0));
export const sub = (a: Minor, b: Minor): Minor => assertMinor(a - b);

/** Allocate total over n parts without losing a tiyn: earlier parts get the remainder. */
export function allocate(total: Minor, n: number): Minor[] {
  assertMinor(total);
  const base = Math.floor(total / n);
  const rem = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

/** Integer multiply-divide with banker-safe rounding half up: total * num / den. */
export function mulDiv(total: Minor, num: number, den: number): Minor {
  if (den === 0) return 0;
  const r = (BigInt(total) * BigInt(num) * 2n + BigInt(den)) / (2n * BigInt(den));
  return assertMinor(Number(r));
}

export const fmtKzt = (m: Minor) => `${(m / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₸`;

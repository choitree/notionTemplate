/**
 * 금액은 ISO 4217 최소 단위 정수(원, 센트, 엔)로 다룬다.
 * 나간 돈은 음수, 들어온 돈은 양수.
 */

export type Currency = string; // 'KRW' | 'USD' | 'JPY' | …

// ISO 4217 소수 자릿수 (없으면 2)
const MINOR_DIGITS: Record<string, number> = {
  KRW: 0, JPY: 0, VND: 0, CLP: 0, ISK: 0, TWD: 2, USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, CNY: 2, HKD: 2, SGD: 2, THB: 2, PHP: 2, MXN: 2,
  BHD: 3, KWD: 3, OMR: 3, JOD: 3,
};

export const minorDigits = (c: Currency): number => MINOR_DIGITS[c.toUpperCase()] ?? 2;

/** 12.34 (주 단위 숫자) → 1234 (최소 단위 정수) */
export function toMinor(major: number, currency: Currency): number {
  const f = 10 ** minorDigits(currency);
  return Math.round(major * f);
}

/** 1234 → 12.34 */
export function toMajor(minor: number, currency: Currency): number {
  return minor / 10 ** minorDigits(currency);
}

const SYMBOL: Record<string, string> = { KRW: '₩', USD: '$', JPY: '¥', EUR: '€', GBP: '£' };

/** 표시: -1234 KRW → "-1,234원", 12345 USD → "$123.45" */
export function formatMoney(minor: number, currency: Currency, opts: { sign?: 'auto' | 'always' | 'never' } = {}): string {
  const c = currency.toUpperCase();
  const digits = minorDigits(c);
  const abs = Math.abs(toMajor(minor, c));
  const sign = opts.sign === 'never' ? '' : minor < 0 ? '-' : opts.sign === 'always' && minor > 0 ? '+' : '';
  if (c === 'KRW') return `${sign}${abs.toLocaleString('ko-KR', { maximumFractionDigits: 0 })}원`;
  const body = abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sym = SYMBOL[c];
  return sym ? `${sign}${sym}${body}` : `${sign}${body} ${c}`;
}

/** 짧은 표시: 2730만원, $12k */
export function formatCompact(minor: number, currency: Currency): string {
  const c = currency.toUpperCase();
  const v = toMajor(minor, c);
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (c === 'KRW') {
    if (a >= 1e8) return `${sign}${trim((a / 1e8).toFixed(1))}억원`;
    if (a >= 1e4) return `${sign}${trim((a / 1e4).toFixed(a >= 1e6 ? 0 : 1))}만원`;
    return `${sign}${Math.round(a).toLocaleString('ko-KR')}원`;
  }
  const sym = SYMBOL[c] ?? `${c} `;
  if (a >= 1e6) return `${sign}${sym}${trim((a / 1e6).toFixed(1))}M`;
  if (a >= 1e3) return `${sign}${sym}${trim((a / 1e3).toFixed(a >= 1e4 ? 0 : 1))}k`;
  return `${sign}${sym}${Math.round(a)}`;
}
const trim = (s: string) => s.replace(/\.0$/, '');

/** 통화별 합계: {KRW: -44050, USD: -20133} */
export type CurrencyTotals = Record<Currency, number>;

export function addTo(totals: CurrencyTotals, currency: Currency, minor: number): CurrencyTotals {
  totals[currency] = (totals[currency] ?? 0) + minor;
  return totals;
}

/** 통화별 합계를 나란히: "₩3,240,000 · $2,180.50" (주 통화 먼저) */
export function formatTotals(totals: CurrencyTotals, primary?: Currency, opts?: { sign?: 'auto' | 'always' | 'never' }): string {
  const entries = Object.entries(totals).filter(([, v]) => v !== 0);
  if (!entries.length) return formatMoney(0, primary ?? 'KRW', opts);
  entries.sort(([a], [b]) => (a === primary ? -1 : b === primary ? 1 : a.localeCompare(b)));
  return entries.map(([c, v]) => formatMoney(v, c, opts)).join(' · ');
}

/** 입력 문자열 → 최소 단위. "1,234.5" USD → 123450. 잘못된 값이면 null */
export function parseMoneyInput(text: string, currency: Currency): number | null {
  const cleaned = text.replace(/[^\d.\-]/g, '');
  if (!cleaned || !/\d/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return toMinor(n, currency);
}

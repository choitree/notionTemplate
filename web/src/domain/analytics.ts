/**
 * 고정비 3개년 판정 — 월별 집계(v_monthly_totals) 위에서 동작
 *  - 비교는 청구서 통화끼리 (환율 변동이 이상으로 잡히지 않게)
 *  - 기준값: 같은 달의 이전 N년 평균, 올해 추세 보정, 계절 지수, 여행 영향 분리
 */

export interface MonthlyRow {
  workspace_id: string;
  category_id: string | null;
  currency: string;
  bill_currency: string;
  month: string; // 'YYYY-MM-01'
  amount_minor: number;
  bill_amount_minor: number;
  trip_amount_minor: number;
}

/** 연도 → 12개월 지출(양수, 최소 단위) */
export type YearSeries = Map<number, number[]>;

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const mean = (a: number[]) => (a.length ? sum(a) / a.length : 0);
const blank = () => new Array<number>(12).fill(0);

/** 집계 행 → 카테고리·청구서 통화별 지출 시리즈 (나간 돈을 양수로) */
export function seriesByCategory(rows: MonthlyRow[]): Map<string, { categoryId: string | null; currency: string; spend: YearSeries; trip: YearSeries }> {
  const out = new Map<string, { categoryId: string | null; currency: string; spend: YearSeries; trip: YearSeries }>();
  for (const r of rows) {
    const key = `${r.category_id ?? '-'}|${r.bill_currency}`;
    let s = out.get(key);
    if (!s) {
      s = { categoryId: r.category_id, currency: r.bill_currency, spend: new Map(), trip: new Map() };
      out.set(key, s);
    }
    const y = Number(r.month.slice(0, 4));
    const m = Number(r.month.slice(5, 7)) - 1;
    if (!s.spend.has(y)) s.spend.set(y, blank());
    if (!s.trip.has(y)) s.trip.set(y, blank());
    s.spend.get(y)![m]! += -Number(r.bill_amount_minor);
    // 여행분은 실제 지출 통화 기준이지만, 같은 통화일 때만 의미가 있으므로 청구서 금액 비율로 근사
    const ratio = Number(r.amount_minor) ? Number(r.bill_amount_minor) / Number(r.amount_minor) : 1;
    s.trip.get(y)![m]! += -Number(r.trip_amount_minor) * ratio;
  }
  return out;
}

export type RecurringStatus = 'alert' | 'warn' | 'ok' | 'low' | 'missing' | 'new' | 'nodata' | 'event';

export interface RecurringResult {
  year: number;
  month: number;
  actual: number;
  expected: number | null;
  reference: number | null;
  trendFactor: number | null;
  seasonalIndex: number | null;
  diff: number | null;
  tripAmount: number;
  diffExcludingTrips: number | null;
  status: RecurringStatus;
  baseline: { year: number; value: number }[];
}

export const STATUS_LABEL: Record<RecurringStatus, string> = {
  alert: '경고',
  warn: '주의',
  ok: '정상',
  low: '평소보다 적음',
  missing: '미납/미기록',
  new: '신규 지출',
  nodata: '비교 데이터 없음',
  event: '여행 영향',
};

export function analyzeRecurring(
  spend: YearSeries,
  trip: YearSeries,
  year: number,
  month: number,
  opts: { warn?: number; alert?: number; lookback?: number } = {},
): RecurringResult {
  const warn = opts.warn ?? 0.15;
  const alert = opts.alert ?? 0.3;
  const lookback = opts.lookback ?? 2;
  const cur = spend.get(year) ?? blank();
  const actual = cur[month - 1]!;
  const tripAmount = (trip.get(year) ?? blank())[month - 1]!;
  const baseline: { year: number; value: number; yearMean: number; priorSum: number }[] = [];
  for (let i = 1; i <= lookback; i++) {
    const s = spend.get(year - i);
    if (!s || !s.some((v) => v !== 0)) continue;
    const active = s.filter((v) => v > 0);
    baseline.push({ year: year - i, value: s[month - 1]!, yearMean: active.length ? mean(active) : 0, priorSum: sum(s.slice(0, month - 1)) });
  }
  const r: RecurringResult = {
    year, month, actual, expected: null, reference: null, trendFactor: null, seasonalIndex: null, diff: null,
    tripAmount, diffExcludingTrips: null, status: 'nodata', baseline: baseline.map(({ year: y, value }) => ({ year: y, value })),
  };
  if (!baseline.length) return r;
  r.expected = mean(baseline.map((b) => b.value));
  const idx = baseline.filter((b) => b.yearMean > 0).map((b) => b.value / b.yearMean);
  r.seasonalIndex = idx.length ? mean(idx) : null;
  const priorMonths = cur.slice(0, month - 1).filter((v) => v > 0).length;
  const basePrior = mean(baseline.map((b) => b.priorSum));
  if (priorMonths >= 3 && basePrior > 0) {
    r.trendFactor = Math.min(1.5, Math.max(0.7, sum(cur.slice(0, month - 1)) / basePrior));
  }
  const ref = r.expected * (r.trendFactor ?? 1);
  r.reference = ref;
  if (actual <= 0) {
    r.status = ref > 0 ? 'missing' : 'ok';
    r.diff = ref > 0 ? -1 : 0;
    return r;
  }
  if (ref === 0) {
    r.status = 'new';
    return r;
  }
  r.diff = (actual - ref) / ref;
  r.status = r.diff > alert ? 'alert' : r.diff > warn ? 'warn' : r.diff < -alert ? 'low' : 'ok';
  if (tripAmount > 0) {
    r.diffExcludingTrips = (actual - tripAmount - ref) / ref;
    if ((r.status === 'alert' || r.status === 'warn') && r.diffExcludingTrips <= warn) r.status = 'event';
  }
  return r;
}

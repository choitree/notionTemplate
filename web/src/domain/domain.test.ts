import { describe, expect, it } from 'vitest';
import { analyzeRecurring, seriesByCategory, type MonthlyRow } from './analytics';
import { formatCompact, formatMoney, formatTotals, parseMoneyInput, toMinor } from './money';
import { findTransferMatches, type TxLite } from './transfers';

describe('money', () => {
  it('최소 단위와 표시', () => {
    expect(toMinor(12.345, 'USD')).toBe(1235);
    expect(toMinor(1234, 'KRW')).toBe(1234);
    expect(formatMoney(-123456, 'USD')).toBe('-$1,234.56');
    expect(formatMoney(-44050, 'KRW')).toBe('-44,050원');
    expect(formatMoney(3000, 'JPY')).toBe('¥3,000');
    expect(formatCompact(27300000, 'KRW')).toBe('2730만원');
    expect(formatCompact(1234500, 'USD')).toBe('$12k');
    expect(parseMoneyInput('1,234.5', 'USD')).toBe(123450);
    expect(parseMoneyInput('abc', 'USD')).toBeNull();
  });
  it('통화별 합계를 나란히, 주 통화 먼저', () => {
    expect(formatTotals({ USD: -218050, KRW: -3240000 }, 'KRW')).toBe('-3,240,000원 · -$2,180.50');
    expect(formatTotals({ USD: -218050, KRW: -3240000 }, 'USD')).toBe('-$2,180.50 · -3,240,000원');
    expect(formatTotals({ KRW: 0 }, 'KRW')).toBe('0원');
  });
});

describe('이체 매칭', () => {
  const tx = (p: Partial<TxLite> & Pick<TxLite, 'ref' | 'accountId' | 'amountMinor' | 'postedOn'>): TxLite => ({
    accountKind: 'checking', currency: 'KRW', description: '', linked: false, ...p,
  });

  it('은행 카드대금 출금 ↔ 카드 납부', () => {
    const m = findTransferMatches(
      [tx({ ref: 'new:2', accountId: 'bank', amountMinor: -1203400, postedOn: '2026-11-25', description: '신한카드 대금' })],
      [tx({ ref: 'card-pay', accountId: 'card', accountKind: 'credit_card', amountMinor: 1203400, postedOn: '2026-11-26', description: '카드대금 결제', linked: true, openTransfer: true, transferKind: 'card_payment' })],
    );
    expect(m).toEqual([{ outRef: 'new:2', inRef: 'card-pay', kind: 'card_payment', fxRate: null, confidence: 'high', dayGap: 1 }]);
  });

  it('원화 → 달러 환전: 환율이 그날 환율 ±5% 안일 때만', () => {
    const out = tx({ ref: 'new:1', accountId: 'kr', amountMinor: -1400000, postedOn: '2026-11-03', description: '해외송금 WISE' });
    const inc = tx({ ref: 'us1', accountId: 'us', currency: 'USD', amountMinor: 100000, postedOn: '2026-11-04', description: 'WISE TRANSFER' });
    const ok = findTransferMatches([out], [inc], { rate: () => 0.000714 });
    expect(ok[0]).toMatchObject({ kind: 'fx_exchange', fxRate: 0.00071429, confidence: 'high' });
    expect(findTransferMatches([out], [inc], { rate: () => 0.0009 })).toEqual([]);
  });

  it('같은 금액이라도 이체로 보이는 내용이 없으면 묶지 않음', () => {
    expect(
      findTransferMatches(
        [tx({ ref: 'new:1', accountId: 'a', amountMinor: -50000, postedOn: '2026-11-03', description: '이마트' })],
        [tx({ ref: 'b1', accountId: 'b', amountMinor: 50000, postedOn: '2026-11-03', description: '홍길동' })],
      ),
    ).toEqual([]);
  });

  it('한 거래는 한 번만 짝지음', () => {
    const m = findTransferMatches(
      [tx({ ref: 'new:1', accountId: 'a', amountMinor: -50000, postedOn: '2026-11-03', description: '내 계좌 이체' })],
      [
        tx({ ref: 'b1', accountId: 'b', amountMinor: 50000, postedOn: '2026-11-05', description: '이체 입금' }),
        tx({ ref: 'b2', accountId: 'b', amountMinor: 50000, postedOn: '2026-11-03', description: '이체 입금' }),
      ],
    );
    expect(m.map((x) => x.inRef)).toEqual(['b2']);
  });
});

describe('고정비 판정 (청구서 통화별)', () => {
  const row = (month: string, bill: number, currency = 'KRW', billCurrency = currency, paid = bill, trip = 0): MonthlyRow => ({
    workspace_id: 'w', category_id: 'gas', currency, bill_currency: billCurrency, month,
    amount_minor: -paid, bill_amount_minor: -bill, trip_amount_minor: -trip,
  });
  const PATTERN = [180, 160, 120, 70, 40, 25, 20, 20, 25, 45, 90, 150].map((v) => v * 1000);

  it('예년보다 일찍 급등하면 경고, 겨울 상승은 정상', () => {
    const rows: MonthlyRow[] = [];
    for (const y of [2024, 2025, 2026]) PATTERN.forEach((v, i) => {
      if (y === 2026 && i > 10) return;
      rows.push(row(`${y}-${String(i + 1).padStart(2, '0')}-01`, y === 2026 && i === 9 ? 80000 : v));
    });
    const s = [...seriesByCategory(rows).values()][0]!;
    expect(analyzeRecurring(s.spend, s.trip, 2026, 10).status).toBe('alert');
    expect(analyzeRecurring(s.spend, s.trip, 2026, 1).status).toBe('ok');
  });

  it('환율이 올라 실제 지출만 늘면 판정은 그대로 (청구서 통화 기준)', () => {
    // 한국 관리비 청구서 200,000원을 달러 계좌로 납부. 2026년엔 환율이 올라 $150 → $180
    const rows = [2024, 2025, 2026].map((y) => row(`${y}-03-01`, 200000, 'USD', 'KRW', y === 2026 ? 18000 : 15000));
    const all = seriesByCategory(rows);
    expect([...all.keys()]).toEqual(['gas|KRW']);
    const s = all.get('gas|KRW')!;
    expect(analyzeRecurring(s.spend, s.trip, 2026, 3).status).toBe('ok');
  });

  it('여행 중 지출 때문에 늘었으면 여행 영향', () => {
    const rows = [2024, 2025].map((y) => row(`${y}-09-01`, 200000));
    rows.push(row('2026-09-01', 290000, 'KRW', 'KRW', 290000, 90000));
    const s = [...seriesByCategory(rows).values()][0]!;
    const r = analyzeRecurring(s.spend, s.trip, 2026, 9);
    expect(r.status).toBe('event');
    expect(r.tripAmount).toBe(90000);
  });
});

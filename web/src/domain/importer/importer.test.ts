import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeFile } from './analyze';
import { merchantKey } from './categorize';
import { normalizeDate, parseAmount, parseForeign } from './columns';
import { prepareImport } from './prepare';
import { readFileBytes, serialToDate, isDateFormat } from './xlsx';

const FIX = join(__dirname, '../../../../tests/fixtures');
const load = (rel: string) => {
  const r = readFileBytes(readFileSync(join(FIX, rel)));
  return analyzeFile(r.rows ?? r.text ?? '');
};
const prep = (rel: string, currency: string, existingKeys: string[] = []) => prepareImport(load(rel), { accountCurrency: currency, existingKeys });
const amounts = (p: ReturnType<typeof prep>) => p.rows.filter((r) => !r.transferKind).map((r) => r.amountMinor);
const catOf = (p: ReturnType<typeof prep>, start: string) => p.merchants.find((m) => m.label.startsWith(start))?.category;

describe('미국 카드사·은행', () => {
  it('Amex CSV: 구매 음수로, 납부는 이체 후보, 환불은 양수 refund', () => {
    const p = prep('us/amex.csv', 'USD');
    expect(load('us/amex.csv').format).toBe('card');
    expect(amounts(p)).toEqual([-645, -5218, -108430, -3999, 3999, -41260, -2310]);
    const refund = p.rows.find((r) => r.postedOn === '2026-10-09')!;
    expect([refund.kind, refund.flow]).toEqual(['refund', 'expense']);
    const pay = p.rows.filter((r) => r.transferKind === 'card_payment');
    expect(pay.map((r) => r.amountMinor)).toEqual([150000]);
    expect(catOf(p, 'SHELL')).toBe('주유비');
    expect(catOf(p, 'WHOLEFDS')).toBe('식비');
    expect(catOf(p, 'DELTA')).toBe('항공');
    expect(p.warnings).toEqual([]);
  });

  it('Amex 엑셀(.xlsx): 위쪽 안내 행, 날짜 셀', () => {
    const p = prep('us/amex-activity.xlsx', 'USD');
    expect(p.rows.filter((r) => !r.transferKind).map((r) => [r.postedOn, r.amountMinor])).toEqual([
      ['2026-11-01', -645],
      ['2026-11-02', -38920],
      ['2026-11-04', -4000],
    ]);
    expect(catOf(p, 'MARRIOTT')).toBe('숙박');
  });

  it('Chase 카드: 구매가 음수인 파일, Type 열', () => {
    const p = prep('us/chase-card.csv', 'USD');
    expect(amounts(p)).toEqual([-2840, -6412, -14277, 1500, -1890]);
    expect(p.rows.filter((r) => r.transferKind).length).toBe(1);
    expect(catOf(p, 'UBER *EATS')).toBe('외식/카페');
    expect(catOf(p, 'UBER *TRIP')).toBe('교통');
    expect(catOf(p, 'PG&E')).toBe('전기비');
  });

  it('Capital One Debit/Credit, Citi Pending, Discover 적립 크레딧', () => {
    expect(amounts(prep('us/capital-one.csv', 'USD'))).toEqual([-4820, -1549, -20133]);
    expect(load('us/citi.csv').pending).toBe(1);
    expect(amounts(prep('us/citi.csv', 'USD'))).toEqual([-8500, -2217]);
    expect(prep('us/discover.csv', 'USD').rows.filter((r) => r.transferKind).length).toBe(2);
  });

  it('Bank of America 계좌: 급여 = 수입, 카드 대금 출금 = 이체 후보', () => {
    const a = load('us/bofa-checking.csv');
    expect(a.format).toBe('bank');
    expect(a.errors).toEqual([]);
    const p = prepareImport(a, { accountCurrency: 'USD', existingKeys: [] });
    expect(p.rows.map((r) => [r.amountMinor, r.flow, r.transferKind])).toEqual([
      [420000, 'income', null],
      [-150000, 'expense', 'card_payment'],
      [-6140, 'expense', null],
      [-30000, 'expense', null],
    ]);
    expect(catOf(p, 'ACME')).toBe('급여');
    expect(catOf(p, 'SOCALGAS')).toBe('가스비');
  });

  it('Wells Fargo: 헤더 없는 파일', () => {
    const a = load('us/wells-fargo.csv');
    expect(a.header?.headerless).toBe(true);
    const p = prepareImport(a, { accountCurrency: 'USD', existingKeys: [] });
    expect(p.rows.map((r) => r.amountMinor)).toEqual([-4892, 310000, -9800, -85000]);
    expect(p.rows.at(-1)!.transferKind).toBe('card_payment');
  });
});

describe('국내 카드사·은행', () => {
  it('카드 이용내역 (EUC-KR, 안내 문구, 취소, 합계 행)', () => {
    const p = prep('card-preamble-euckr.csv', 'KRW');
    expect(amounts(p)).toEqual([-6500, -72000, -84300, -39900, 39900, -412000, -8000]);
    expect(p.rows.find((r) => r.postedOn === '2026-10-08')!.kind).toBe('refund');
    expect(catOf(p, 'GS칼텍스')).toBe('주유비');
    expect(catOf(p, 'AGODA')).toBe('숙박');
  });

  it('은행 출금/입금 열, 카드대금 출금은 이체 후보', () => {
    const p = prep('bank-inout-euckr.csv', 'KRW');
    expect(p.rows.map((r) => [r.amountMinor, r.transferKind])).toEqual([
      [-231000, null],
      [-1203400, 'card_payment'],
      [-81270, null],
      [4500000, null],
    ]);
  });

  it('부호로만 입출금을 나타내는 은행 파일', () => {
    expect(prep('bank-signed.csv', 'KRW').rows.map((r) => r.amountMinor)).toEqual([-48920, 50000, -98000]);
  });
});

describe('해외 결제 · 통화 · 중복', () => {
  it('국내 카드의 해외이용금액 → 청구서 통화로 보관', () => {
    const csv = '이용일자,가맹점명,이용금액,해외이용금액\n2026.11.15,FAMILYMART TOKYO,27450,JPY 3000\n2026.11.16,세븐일레븐 신오쿠보,"12,100","USD 8.20"\n2026.11.17,이마트,5000,\n';
    const p = prepareImport(analyzeFile(csv), { accountCurrency: 'KRW', existingKeys: [] });
    expect(p.rows.map((r) => [r.amountMinor, r.originalAmountMinor, r.originalCurrency])).toEqual([
      [-27450, -3000, 'JPY'],
      [-12100, -820, 'USD'],
      [-5000, null, null],
    ]);
  });

  it('달러 파일을 원화 계좌에 넣으려 하면 경고', () => {
    expect(prep('us/amex.csv', 'KRW').warnings[0]).toMatch(/달러/);
  });

  it('같은 계좌에 이미 있는 거래는 중복, 같은 파일 안의 같은 거래는 유지', () => {
    const csv = 'Date,Description,Amount\n10/01/2026,STARBUCKS,4.50\n10/01/2026,STARBUCKS,4.50\n';
    const first = prepareImport(analyzeFile(csv), { accountCurrency: 'USD', existingKeys: [] });
    expect(first.rows.map((r) => r.duplicate)).toEqual([false, false]);
    const again = prepareImport(analyzeFile(csv), { accountCurrency: 'USD', existingKeys: first.rows.map((r) => r.dedupeKey) });
    expect(again.rows.map((r) => r.duplicate)).toEqual([true, true]);
    const partial = prepareImport(analyzeFile(csv), { accountCurrency: 'USD', existingKeys: [first.rows[0]!.dedupeKey] });
    expect(partial.rows.map((r) => r.duplicate)).toEqual([true, false]);
  });

  it('학습한 가맹점 카테고리가 규칙보다 먼저', () => {
    const csv = 'Date,Description,Amount\n10/01/2026,STARBUCKS STORE 05812,4.50\n';
    const learned = new Map([[`expense|${merchantKey('STARBUCKS STORE 11234')}`, { category: '식비', source: 'user' as const }]]);
    const p = prepareImport(analyzeFile(csv), { accountCurrency: 'USD', existingKeys: [], learned });
    expect(p.merchants[0]).toMatchObject({ category: '식비', source: 'rule-user' });
  });

  it('이 앱의 예전 CSV: 지출 칸 음수는 환불', () => {
    const csv = '날짜,구분,금액,카테고리,메모\n2026-10-08,지출,-39900,쇼핑,쿠팡 취소\n2026-10-07,지출,39900,쇼핑,쿠팡\n2026-10-25,수입,4500000,급여,월급\n';
    const p = prepareImport(analyzeFile(csv), { accountCurrency: 'KRW', existingKeys: [] });
    expect(p.rows.map((r) => [r.amountMinor, r.kind, r.ledgerCategory])).toEqual([
      [39900, 'refund', '쇼핑'],
      [-39900, 'normal', '쇼핑'],
      [4500000, 'normal', '급여'],
    ]);
  });
});

describe('날짜·금액·엑셀 보조 함수', () => {
  it('형식', () => {
    expect(normalizeDate('11/03/2026')).toBe('2026-11-03');
    expect(normalizeDate('Nov 3, 2026')).toBe('2026-11-03');
    expect(normalizeDate('2026.11.03')).toBe('2026-11-03');
    expect(normalizeDate('26.11.03')).toBe('2026-11-03');
    expect(parseAmount('$-12.34')).toBe(-12.34);
    expect(parseAmount('(3,000)')).toBe(-3000);
    expect(parseForeign('298.50 USD')).toEqual({ amount: 298.5, currency: 'USD' });
    expect(serialToDate(46329)).toBe('2026-11-03');
    expect(isDateFormat('[$-409]mmmm d, yyyy')).toBe(true);
    expect(isDateFormat('#,##0.00')).toBe(false);
  });
  it('옛 바이너리 .xls는 안내', () => {
    expect(() => readFileBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).toThrow(/\.xlsx/);
  });
});

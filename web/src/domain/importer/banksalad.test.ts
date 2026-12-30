import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepo } from '../../data/memoryRepo';
import type { Account, Workspace } from '../../data/types';
import { executeBanksalad, planBanksalad, suggestAccount, type BsChoices } from '../../services/banksalad';
import { categoryFromDescription, guessAccountKind, parseBanksalad, suggestCategory } from './banksalad';
import { acceptedPairs } from '../../services/banksalad';
import { decryptOffice, isEncryptedOffice, PasswordRequiredError, WrongPasswordError } from './officeCrypto';
import { readFileBytes, readXlsxSheets, type Sheet } from './xlsx';

const FIX = join(__dirname, '../../../../tests/fixtures/banksalad');
const plain = new Uint8Array(readFileSync(join(FIX, 'banksalad.xlsx')));
const encrypted = new Uint8Array(readFileSync(join(FIX, 'banksalad-encrypted.xlsx')));

describe('암호가 걸린 엑셀', () => {
  it('Agile 암호화 파일을 암호로 열면 원본과 같은 시트', () => {
    expect(isEncryptedOffice(encrypted)).toBe(true);
    expect(isEncryptedOffice(plain)).toBe(false);
    const a = readXlsxSheets(decryptOffice(encrypted, '1234'));
    expect(a).toEqual(readXlsxSheets(plain));
    expect(a.map((s) => s.name)).toEqual(['뱅샐현황', '가계부 내역']);
  });
  it('암호 없음 / 틀린 암호는 각각 알아볼 수 있는 오류', () => {
    expect(() => readFileBytes(encrypted)).toThrow(PasswordRequiredError);
    expect(() => readFileBytes(encrypted, { password: '0000' })).toThrow(WrongPasswordError);
    expect(readFileBytes(encrypted, { password: '1234' }).encrypted).toBe(true);
  });
  it('시간 서식 셀은 HH:MM', () => {
    const rows = readXlsxSheets(plain)[1]!.rows;
    expect(rows[1]!.slice(0, 3)).toEqual(['2026-10-02', '08:31', '지출']);
  });
});

describe('뱅크샐러드 파일 읽기', () => {
  const file = parseBanksalad(readXlsxSheets(plain));

  it('가계부 내역 시트를 찾아 결제수단별로 묶음', () => {
    expect(file.sheetName).toBe('가계부 내역');
    expect(file.rows.length).toBe(14);
    expect(file.period).toEqual({ start: '2026-10-02', end: '2026-10-28' });
    expect(file.methods.map((m) => [m.method, m.count, m.kindGuess])).toEqual([
      ['신한카드 Deep Dream', 7, 'credit_card'],
      ['KB국민 직장인통장', 5, 'checking'],
      ['카카오뱅크 세이프박스', 1, 'savings'],
      ['현금', 1, 'cash'],
    ]);
    expect(file.errors).toEqual([]);
  });

  it('지출 음수, 반대 부호 지출은 환불, 이체는 종류별', () => {
    expect(file.expenseNegative).toBe(true);
    const refund = file.rows.find((r) => r.postedOn === '2026-10-08')!;
    expect([refund.amount, refund.kind]).toEqual([39900, 'refund']);
    expect(file.rows.filter((r) => r.type === 'transfer').map((r) => [r.amount, r.transferKind])).toEqual([
      [-582800, 'card_payment'],
      [582800, 'card_payment'],
      [-500000, 'between_accounts'],
      [500000, 'between_accounts'],
    ]);
    expect(file.rows.find((r) => r.type === 'income')!.amount).toBe(4500000);
  });

  it('지출이 양수로 적힌 파일도 같은 결과', () => {
    const sheets: Sheet[] = [
      {
        name: 'Sheet1',
        rows: [
          ['날짜', '타입', '대분류', '소분류', '내용', '금액', '결제수단'],
          ['2026.10.01', '지출', '식비', '장보기', '이마트', '10,000', '현대카드'],
          ['2026.10.02', '지출', '식비', '장보기', '이마트', '-3,000', '현대카드'],
          ['2026.10.02', '지출', '교통', '택시', '카카오T', '8,000', '현대카드'],
          ['2026.10.03', '수입', '급여', '월급', '회사', '50,000', '우리은행'],
        ],
      },
    ];
    const f = parseBanksalad(sheets);
    expect(f.expenseNegative).toBe(false);
    expect(f.rows.map((r) => [r.amount, r.kind])).toEqual([
      [-10000, 'normal'],
      [3000, 'refund'],
      [-8000, 'normal'],
      [50000, 'normal'],
    ]);
    expect(f.rows[0]!.currency).toBe('KRW');
  });

  it('분류 추천: 소분류 우선, 수입/지출 구분, 공과금은 내용으로 나눔', () => {
    expect(suggestCategory('expense', '자동차', '주유')).toBe('주유비');
    expect(suggestCategory('expense', '카페/간식', '커피/음료')).toBe('외식/카페');
    expect(suggestCategory('expense', '식비', '한식')).toBe('외식/카페');
    expect(suggestCategory('expense', '식비', '장보기')).toBe('식비');
    expect(suggestCategory('expense', '주거/통신', '공과금')).toBe('기타');
    expect(suggestCategory('expense', '온라인쇼핑', '인터넷쇼핑')).toBe('쇼핑');
    expect(suggestCategory('expense', '주거/통신', '인터넷')).toBe('통신비');
    expect(suggestCategory('expense', '주거/통신', '휴대폰')).toBe('통신비');
    expect(suggestCategory('income', '급여', '월급')).toBe('급여');
    expect(suggestCategory('income', '금융수입', '')).toBe('이자·배당');
    expect(categoryFromDescription({ description: '서울도시가스', type: 'expense' })).toBe('가스비');
    expect(categoryFromDescription({ description: '이마트', type: 'expense' })).toBeNull();
    expect(guessAccountKind('KB국민 노리 체크카드')).toBe('debit_card');
  });

  it('뱅크샐러드 시트가 아니면 안내', () => {
    expect(() => parseBanksalad([{ name: 'x', rows: [['a', 'b'], ['1', '2']] }])).toThrow(/뱅크샐러드/);
  });
});

describe('뱅크샐러드 가져오기 (메모리 저장소)', () => {
  let repo: MemoryRepo;
  let ws: Workspace;
  let card: Account;
  const file = parseBanksalad(readXlsxSheets(plain));
  const key = (method: string) => file.methods.find((m) => m.method === method)!.key;

  beforeEach(async () => {
    repo = new MemoryRepo();
    ws = await repo.createWorkspace({ name: '시험', kind: 'personal', base_currency: 'KRW', country: 'KR', time_zone: 'Asia/Seoul' });
    card = await repo.saveAccount({ workspace_id: ws.id, name: '신한카드 Deep Dream', kind: 'credit_card', institution: null, country: 'KR', currency: 'KRW', last4: null });
  });

  const choicesFor = (plan: Awaited<ReturnType<typeof planBanksalad>>): BsChoices => ({
    accountFor: Object.fromEntries(
      file.methods.map((m) => [m.key, plan.suggestedAccount[m.key] ? { accountId: plan.suggestedAccount[m.key]! } : { create: { name: m.method, kind: m.kindGuess, country: 'KR', currency: m.currency } }]),
    ),
    categoryFor: {},
  });

  it('결제수단별 계좌로 저장, 이체 짝짓기, 통화별 합계가 파일과 같음', async () => {
    const plan = await planBanksalad(repo, ws, 'banksalad.xlsx', file);
    expect(plan.suggestedAccount[key('신한카드 Deep Dream')]).toBe(card.id);
    expect(plan.suggestedAccount[key('현금')]).toBeNull();
    const res = await executeBanksalad(repo, plan, choicesFor(plan));
    expect(res).toMatchObject({ imports: 4, committed: 14, createdAccounts: 3, duplicates: 0, linked: 2 });

    const totals = (await repo.monthlyTotals(ws.id, '2026-10-01', '2026-10-01')).filter((r) => r.currency === 'KRW');
    const spend = totals.filter((r) => r.amount_minor < 0).reduce((a, r) => a + r.amount_minor, 0);
    const net = totals.reduce((a, r) => a + r.amount_minor, 0);
    expect(net).toBe(-902070 + 4500000);
    expect(spend).toBeLessThan(0);

    const cats = new Map((await repo.listCategories(ws.id)).map((c) => [c.id, c.name]));
    const txs = await repo.listTransactions(ws.id);
    const catOf = (desc: string) => cats.get(txs.find((t) => t.description.startsWith(desc))!.allocations[0]!.category_id!);
    expect(catOf('서울도시가스')).toBe('가스비');
    expect(catOf('GS칼텍스')).toBe('주유비');
    expect(catOf('스타벅스')).toBe('외식/카페');
    expect(catOf('AGODA')).toBe('숙박');
    expect(catOf('ABC상사')).toBe('기타');
    expect(txs.find((t) => t.description.startsWith('이마트'))!.description).toBe('이마트 성수점 — 주말 장보기');

    const transfers = txs.filter((t) => t.transfer);
    expect(transfers.length).toBe(4);
    expect(transfers.every((t) => t.transfer!.partner_id)).toBe(true);
    expect(transfers.find((t) => t.amount_minor === -582800)!.transfer!.kind).toBe('card_payment');

    const rules = await repo.learnedRules(ws.id);
    expect(rules.length).toBeGreaterThan(3);
  });

  it('같은 파일을 다시 가져오면 모두 중복으로 건너뜀', async () => {
    const plan = await planBanksalad(repo, ws, 'banksalad.xlsx', file);
    await executeBanksalad(repo, plan, choicesFor(plan));
    const again = await planBanksalad(repo, ws, 'banksalad.xlsx', file);
    const res = await executeBanksalad(repo, again, choicesFor(again));
    expect(res).toMatchObject({ committed: 0, duplicates: 14, imports: 0, createdAccounts: 0 });
  });

  it('카드사 파일로 이미 넣은 거래는 내용 표기가 달라도 같은 날·같은 금액이면 중복', async () => {
    await repo.commitImport(card.id, 'card.csv', 'card', [{ posted_on: '2026-10-02', amount_minor: -6500, description: 'STARBUCKS 강남', dedupe_key: '2026-10-02|-6500|starbucks 강남', category_id: null }], {});
    const plan = await planBanksalad(repo, ws, 'banksalad.xlsx', file);
    const res = await executeBanksalad(repo, plan, choicesFor(plan));
    expect(res.duplicates).toBe(1);
    expect(res.committed).toBe(13);
  });

  it('건너뛴 결제수단은 저장하지 않음', async () => {
    const plan = await planBanksalad(repo, ws, 'banksalad.xlsx', file);
    const choices = choicesFor(plan);
    choices.accountFor[key('현금')] = null;
    const res = await executeBanksalad(repo, plan, choices);
    expect(res).toMatchObject({ skippedRows: 1, committed: 13, createdAccounts: 2 });
  });

  it('비슷한 이름의 계좌 추천은 같은 통화에서 하나일 때만', () => {
    const acc = (name: string, currency = 'KRW', last4: string | null = null) => ({ id: name, workspace_id: 'w', name, kind: 'checking' as const, institution: null, country: 'KR', currency, last4, import_profile: null, closed_on: null });
    expect(suggestAccount({ method: 'KB국민 직장인통장', currency: 'KRW' }, [acc('KB국민'), acc('신한')])).toBe('KB국민');
    expect(suggestAccount({ method: 'KB국민 직장인통장', currency: 'KRW' }, [acc('KB국민', 'USD')])).toBeNull();
    expect(suggestAccount({ method: '현대카드 1234', currency: 'KRW' }, [acc('현대 M', 'KRW', '1234'), acc('현대 X', 'KRW', '9999')])).toBe('현대 M');
  });
});

describe('내 계좌 사이 이동 보정', () => {
  const sheet: Sheet = {
    name: '가계부 내역',
    rows: [
      ['날짜', '타입', '대분류', '소분류', '내용', '금액', '화폐', '결제수단', '메모'],
      ['2026-11-01', '지출', '이체', '계좌이체', '카카오뱅크로 보냄', '-300000', 'KRW', 'KB국민 직장인통장', ''],
      ['2026-11-01', '수입', '이체', '계좌이체', '최OO', '300000', 'KRW', '카카오뱅크 입출금', ''],
      ['2026-11-03', '지출', '쇼핑', '중고', '중고거래', '-50000', 'KRW', '현금', ''],
      ['2026-11-04', '수입', '기타수입', '', '당근 판매', '50000', 'KRW', 'KB국민 직장인통장', ''],
      ['2026-11-10', '지출', '금융', '카드대금', '신한카드', '-120000', 'KRW', 'KB국민 직장인통장', ''],
      ['2026-11-11', '지출', '식비', '장보기', '이마트', '-120000', 'KRW', '신한카드 Deep Dream', ''],
      ['2026-11-12', '지출', '식비', '장보기', '홈플러스', '-80000', 'KRW', '신한카드 Deep Dream', ''],
      ['2026-11-25', '수입', '급여', '월급', '(주)회사', '4000000', 'KRW', 'KB국민 직장인통장', ''],
    ],
  };
  const file = parseBanksalad([sheet]);

  it('지출↔수입으로 따로 적힌 같은 금액을 짝으로 찾고, 단서가 있는 것만 기본 선택', () => {
    expect(file.pairs.map((p) => [p.outLine, p.inLine, p.amount, p.hint, p.kind])).toEqual([
      [2, 3, 300000, true, 'between_accounts'],
      [4, 5, 50000, false, 'between_accounts'],
    ]);
  });

  it('은행 계좌의 카드 대금 “지출”은 이체로 바꿈 (카드 사용액과 이중 집계 방지)', () => {
    expect(file.cardPaymentsFixed).toBe(1);
    const bill = file.rows.find((r) => r.description === '신한카드')!;
    expect([bill.type, bill.transferKind, bill.fixedAs]).toEqual(['transfer', 'card_payment', 'card_payment']);
    // 카드 계좌 안의 구매는 그대로
    expect(file.rows.find((r) => r.description === '이마트')!.type).toBe('expense');
  });

  it('가져오면 선택한 쌍은 이체로 묶여 합계에서 빠지고, 고르지 않은 쌍은 지출·수입으로 남음', async () => {
    const repo = new MemoryRepo();
    const ws = await repo.createWorkspace({ name: '시험', kind: 'personal', base_currency: 'KRW', country: 'KR', time_zone: 'Asia/Seoul' });
    const plan = await planBanksalad(repo, ws, 'b.xlsx', file);
    expect(acceptedPairs(plan, { accountFor: {}, categoryFor: {} }).length).toBe(1);
    const accountFor = Object.fromEntries(file.methods.map((m) => [m.key, { create: { name: m.method, kind: m.kindGuess, country: 'KR', currency: 'KRW' } }]));
    const res = await executeBanksalad(repo, plan, { accountFor, categoryFor: {} });
    expect(res.linked).toBe(1);
    const totals = (await repo.monthlyTotals(ws.id, '2026-11-01', '2026-11-01')).filter((r) => r.currency === 'KRW');
    // 지출: 중고거래 5만 + 이마트 12만 + 홈플러스 8만, 수입: 당근 5만 + 급여 400만 (30만 이동, 카드 대금 12만은 제외)
    expect(totals.reduce((a, r) => a + r.amount_minor, 0)).toBe(-50000 - 120000 - 80000 + 50000 + 4000000);
    const txs = await repo.listTransactions(ws.id);
    const moved = txs.filter((t) => Math.abs(t.amount_minor) === 300000);
    expect(moved.every((t) => t.kind === 'transfer' && t.transfer?.partner_id)).toBe(true);
    const bill = txs.find((t) => t.description === '신한카드')!;
    expect(bill.transfer).toMatchObject({ kind: 'card_payment', partner_id: null });
  });

  it('직접 고르면 단서 없는 쌍도 이체로', async () => {
    const repo = new MemoryRepo();
    const ws = await repo.createWorkspace({ name: '시험', kind: 'personal', base_currency: 'KRW', country: 'KR', time_zone: 'Asia/Seoul' });
    const plan = await planBanksalad(repo, ws, 'b.xlsx', file);
    const accountFor = Object.fromEntries(file.methods.map((m) => [m.key, { create: { name: m.method, kind: m.kindGuess, country: 'KR', currency: 'KRW' } }]));
    const res = await executeBanksalad(repo, plan, { accountFor, categoryFor: {}, acceptPairs: [0, 1] });
    expect(res.linked).toBe(2);
  });

  it('거래 화면에서 일반 거래를 이체로 표시하면 합계에서 빠짐', async () => {
    const repo = new MemoryRepo();
    const ws = await repo.createWorkspace({ name: '시험', kind: 'personal', base_currency: 'KRW', country: 'KR', time_zone: 'Asia/Seoul' });
    const acc = await repo.saveAccount({ workspace_id: ws.id, name: 'KB', kind: 'checking', institution: null, country: 'KR', currency: 'KRW', last4: null });
    const id = await repo.saveTransaction({ account_id: acc.id, posted_on: '2026-11-05', amount_minor: -200000, description: '토스로 보냄' });
    await repo.linkTransfer(id, null, 'between_accounts');
    const totals = await repo.monthlyTotals(ws.id, '2026-11-01', '2026-11-01');
    expect(totals.reduce((a, r) => a + r.amount_minor, 0)).toBe(0);
  });
});

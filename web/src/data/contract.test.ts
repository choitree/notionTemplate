/**
 * 저장소 계약 테스트. MemoryRepo 는 항상, SupabaseRepo 는 로컬 API(PostgREST)가 있을 때 실행.
 *   npm run test:db   (supabase/tests/start-local-api.sh 가 PostgreSQL + PostgREST 를 띄움)
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PostgrestClient } from '@supabase/postgrest-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeFile } from '../domain/importer/analyze';
import { parseBanksalad } from '../domain/importer/banksalad';
import { readFileBytes, readXlsxSheets } from '../domain/importer/xlsx';
import { executeBanksalad, planBanksalad } from '../services/banksalad';
import { executeImport, planImport } from '../services/imports';
import { MemoryRepo } from './memoryRepo';
import type { AuthApi, Repo } from './repo';
import { SupabaseRepo, type Db } from './supabaseRepo';
import type { Account, Workspace } from './types';

const FIX = join(__dirname, '../../../tests/fixtures');
const fileAnalysis = (rel: string) => {
  const r = readFileBytes(readFileSync(join(FIX, rel)));
  return analyzeFile(r.rows ?? r.text ?? '');
};
const U1 = { id: '11111111-1111-1111-1111-111111111111', email: 'u1@example.com' };
const U2 = { id: '22222222-2222-2222-2222-222222222222', email: 'u2@example.com' };

function jwt(sub: string, secret: string): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 });
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
const fakeAuth = (u: typeof U1): AuthApi => ({
  user: async () => u,
  onChange: () => () => undefined,
  signIn: async () => undefined,
  signUp: async () => ({ needsConfirm: false }),
  sendMagicLink: async () => undefined,
  signOut: async () => undefined,
});

const API = process.env.LOCAL_API_URL;
const SECRET = process.env.LOCAL_JWT_SECRET ?? '';
const supabaseFor = (u: typeof U1) =>
  new SupabaseRepo(new PostgrestClient(API!, { headers: { Authorization: `Bearer ${jwt(u.id, SECRET)}` } }) as unknown as Db, fakeAuth(u));

const backends: [string, () => { u1: Repo; u2: Repo | null }][] = [['memory', () => ({ u1: new MemoryRepo({ user: U1 }), u2: null })]];
if (API) backends.push(['supabase(postgrest)', () => ({ u1: supabaseFor(U1), u2: supabaseFor(U2) })]);

describe.each(backends)('저장소 계약: %s', (_name, make) => {
  let repo: Repo;
  let other: Repo | null;
  let ws: Workspace;
  let card: Account;
  let bank: Account;
  let amex: Account;

  beforeAll(async () => {
    ({ u1: repo, u2: other } = make());
    ws = await repo.createWorkspace({ name: `시험 ${Math.random().toString(36).slice(2, 6)}`, kind: 'personal', base_currency: 'KRW', country: 'KR', time_zone: 'Asia/Seoul' });
    card = await repo.saveAccount({ workspace_id: ws.id, name: '신한카드', kind: 'credit_card', institution: 'shinhan', country: 'KR', currency: 'KRW', last4: '1234' });
    bank = await repo.saveAccount({ workspace_id: ws.id, name: '신한 입출금', kind: 'checking', institution: 'shinhan', country: 'KR', currency: 'KRW', last4: null });
    amex = await repo.saveAccount({ workspace_id: ws.id, name: 'Amex Gold', kind: 'credit_card', institution: 'amex', country: 'US', currency: 'USD', last4: '1005' });
  });

  it('워크스페이스: 소유자, 기본 카테고리', async () => {
    expect((await repo.listWorkspaces()).find((w) => w.id === ws.id)?.role).toBe('owner');
    const cats = await repo.listCategories(ws.id);
    expect(cats.length).toBe(25);
    expect(cats.filter((c) => c.is_recurring).map((c) => c.name)).toContain('렌트');
  });

  it('카드 명세서 가져오기 → 통화별 집계, 환불 차감', async () => {
    const plan = await planImport(repo, card, 'card.csv', fileAnalysis('card-preamble-euckr.csv'));
    expect(plan.prepared.rows.length).toBe(7);
    const res = await executeImport(repo, plan, { categoryByGroup: {}, acceptMatches: [] });
    expect(res.committed).toBe(7);
    const totals = await repo.monthlyTotals(ws.id, '2026-10-01', '2026-10-01');
    expect(totals.filter((r) => r.currency === 'KRW').reduce((a, r) => a + r.amount_minor, 0)).toBe(-582800);
    const txs = await repo.listTransactions(ws.id, { accountId: card.id });
    expect(txs.find((t) => t.kind === 'refund')?.amount_minor).toBe(39900);
  });

  it('같은 파일을 다시 가져오면 모두 중복', async () => {
    const plan = await planImport(repo, card, 'card.csv', fileAnalysis('card-preamble-euckr.csv'));
    expect(plan.prepared.rows.every((r) => r.duplicate)).toBe(true);
  });

  it('은행 파일: 카드대금 출금은 이체(합계 제외), 급여는 수입', async () => {
    const plan = await planImport(repo, bank, 'bank.csv', fileAnalysis('bank-inout-euckr.csv'));
    const res = await executeImport(repo, plan, { categoryByGroup: {}, acceptMatches: [] });
    expect(res.committed).toBe(4);
    const txs = await repo.listTransactions(ws.id, { accountId: bank.id });
    const pay = txs.find((t) => t.description === '신한카드')!;
    expect(pay.kind).toBe('transfer');
    expect(pay.transfer).toMatchObject({ kind: 'card_payment', partner_id: null });
    expect(pay.allocations).toEqual([]);
    const totals = await repo.monthlyTotals(ws.id, '2026-10-01', '2026-10-01');
    const krw = totals.filter((r) => r.currency === 'KRW');
    expect(krw.reduce((a, r) => a + r.amount_minor, 0)).toBe(-582800 - 231000 - 81270 + 4500000);
  });

  it('카드 쪽 납부 행이 들어오면 은행 출금과 짝을 제안하고, 연결하면 한 쌍', async () => {
    const csv = '이용일자,가맹점명,이용금액,승인구분\n2026.10.15,카드대금 결제,"-1,203,400",승인\n';
    const plan = await planImport(repo, card, 'card-payment.csv', analyzeFile(csv));
    expect(plan.matches).toHaveLength(1);
    expect(plan.matches[0]).toMatchObject({ kind: 'card_payment', confidence: 'high' });
    const res = await executeImport(repo, plan, { categoryByGroup: {}, acceptMatches: [0] });
    expect(res.linked).toBe(1);
    const bankPay = (await repo.listTransactions(ws.id, { accountId: bank.id })).find((t) => t.description === '신한카드')!;
    expect(bankPay.transfer?.partner_id).toBeTruthy();
    // 이체는 집계에 영향 없음
    const krw = (await repo.monthlyTotals(ws.id, '2026-10-01', '2026-10-01')).filter((r) => r.currency === 'KRW');
    expect(krw.reduce((a, r) => a + r.amount_minor, 0)).toBe(-582800 - 231000 - 81270 + 4500000);
  });

  it('달러 카드는 달러로 따로 집계, 고른 카테고리는 학습', async () => {
    const plan = await planImport(repo, amex, 'amex.csv', fileAnalysis('us/amex.csv'));
    const blueMoon = plan.prepared.merchants.find((m) => m.label.startsWith('BLUE MOON'))!;
    expect(blueMoon.category).toBe('기타');
    await executeImport(repo, plan, { categoryByGroup: { [blueMoon.key]: '생활용품' }, acceptMatches: [] });
    const usd = (await repo.monthlyTotals(ws.id, '2026-10-01', '2026-10-01')).filter((r) => r.currency === 'USD');
    expect(usd.reduce((a, r) => a + r.amount_minor, 0)).toBe(-645 - 5218 - 108430 - 3999 + 3999 - 41260 - 2310);
    const again = await planImport(repo, amex, 'amex-nov.csv', analyzeFile('Date,Description,Amount\n11/18/2026,BLUE MOON GENERAL STORE #77,12.00\n'));
    expect(again.prepared.merchants[0]).toMatchObject({ category: '생활용품', source: 'rule-user' });
  });

  it('해외 결제: 청구서 통화 금액은 따로', async () => {
    const csv = '이용일자,가맹점명,이용금액,해외이용금액\n2026.11.15,FAMILYMART TOKYO,27450,JPY 3000\n';
    await executeImport(repo, await planImport(repo, card, 'tokyo.csv', analyzeFile(csv)), { categoryByGroup: {}, acceptMatches: [] });
    const nov = await repo.monthlyTotals(ws.id, '2026-11-01', '2026-11-01');
    const jpy = nov.find((r) => r.bill_currency === 'JPY')!;
    expect([jpy.currency, jpy.amount_minor, jpy.bill_amount_minor]).toEqual(['KRW', -27450, -3000]);
  });

  it('직접 입력·나눠 배분·삭제, 합계가 틀리면 거부', async () => {
    const cats = await repo.listCategories(ws.id);
    const food = cats.find((c) => c.name === '식비')!.id;
    const home = cats.find((c) => c.name === '생활용품')!.id;
    const id = await repo.saveTransaction({ account_id: amex.id, posted_on: '2026-11-04', amount_minor: -20133, description: 'COSTCO' }, [
      { amount_minor: -15000, category_id: food, activity_id: null },
      { amount_minor: -5133, category_id: home, activity_id: null },
    ]);
    const saved = (await repo.listTransactions(ws.id, { accountId: amex.id })).find((t) => t.id === id)!;
    expect(saved.allocations.map((a) => a.amount_minor).sort()).toEqual([-15000, -5133].sort());
    await expect(
      repo.saveTransaction({ account_id: amex.id, posted_on: '2026-11-05', amount_minor: -1000, description: 'bad' }, [{ amount_minor: -900, category_id: null, activity_id: null }]),
    ).rejects.toThrow(/배분/);
    await repo.deleteTransaction(id);
    expect((await repo.listTransactions(ws.id, { accountId: amex.id })).some((t) => t.id === id)).toBe(false);
  });

  it('가져오기 되돌리기: 짝이었던 이체는 한쪽 이체로 남음', async () => {
    const imports = await repo.listImports(ws.id);
    const payImport = imports.find((i) => i.file_name === 'card-payment.csv')!;
    expect(await repo.revertImport(payImport.id)).toBe(1);
    const bankPay = (await repo.listTransactions(ws.id, { accountId: bank.id })).find((t) => t.description === '신한카드')!;
    expect(bankPay.kind).toBe('transfer');
    expect(bankPay.transfer?.partner_id).toBeNull();
    expect((await repo.listImports(ws.id)).find((i) => i.id === payImport.id)?.status).toBe('reverted');
  });

  it('계좌 잔액(순 변동)과 거래 수', async () => {
    const bal = (await repo.accountBalances(ws.id)).find((b) => b.account_id === bank.id)!;
    expect(bal.net_minor).toBe(-231000 - 1203400 - 81270 + 4500000);
    expect(bal.transaction_count).toBe(4);
  });

  it('뱅크샐러드 파일: 결제수단별 계좌 생성, 계좌 간 이체 짝짓기, 다시 가져오면 중복', async () => {
    const bws = await repo.createWorkspace({ name: '뱅샐 시험', kind: 'personal', base_currency: 'KRW', country: 'KR', time_zone: 'Asia/Seoul' });
    const file = parseBanksalad(readXlsxSheets(readFileSync(join(FIX, 'banksalad/banksalad.xlsx'))));
    const choose = (plan: Awaited<ReturnType<typeof planBanksalad>>) => ({
      accountFor: Object.fromEntries(file.methods.map((m) => [m.key, plan.suggestedAccount[m.key] ? { accountId: plan.suggestedAccount[m.key]! } : { create: { name: m.method, kind: m.kindGuess, country: 'KR', currency: m.currency } }])),
      categoryFor: {},
    });
    const plan = await planBanksalad(repo, bws, 'banksalad.xlsx', file);
    const res = await executeBanksalad(repo, plan, choose(plan));
    expect(res).toMatchObject({ imports: 4, committed: 14, createdAccounts: 4, linked: 2 });
    const krw = (await repo.monthlyTotals(bws.id, '2026-10-01', '2026-10-01')).filter((r) => r.currency === 'KRW');
    expect(krw.reduce((a, r) => a + r.amount_minor, 0)).toBe(-902070 + 4500000);
    const kinds = (await repo.listTransactions(bws.id)).filter((t) => t.transfer).map((t) => `${t.transfer!.kind}:${!!t.transfer!.partner_id}`).sort();
    expect(kinds).toEqual(['between_accounts:true', 'between_accounts:true', 'card_payment:true', 'card_payment:true']);
    const again = await planBanksalad(repo, bws, 'banksalad.xlsx', file);
    expect(Object.values(again.suggestedAccount).every(Boolean)).toBe(true);
    expect(await executeBanksalad(repo, again, choose(again))).toMatchObject({ committed: 0, duplicates: 14 });
  });

  it.runIf(_name !== 'memory')('다른 사용자는 이 워크스페이스를 보지도, 쓰지도 못함', async () => {
    expect((await other!.listWorkspaces()).some((w) => w.id === ws.id)).toBe(false);
    expect(await other!.listTransactions(ws.id)).toEqual([]);
    await expect(other!.saveAccount({ workspace_id: ws.id, name: 'x', kind: 'cash', institution: null, country: 'KR', currency: 'KRW', last4: null })).rejects.toThrow(/권한/);
    await expect(other!.commitImport(card.id, 'x.csv', null, [], {})).rejects.toThrow(/계좌/);
  });
});

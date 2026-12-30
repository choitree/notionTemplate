/**
 * 뱅크샐러드 내보내기 파일 가져오기
 *  1. 결제수단마다 내 계좌를 고르거나 새로 만든다
 *  2. 뱅크샐러드 분류마다 내 카테고리를 고른다 (공과금처럼 섞인 분류는 내용으로 나눔)
 *  3. 계좌별로 가져오기 기록 하나씩 저장 → 이체끼리 짝짓기 → 가맹점 분류 학습
 * 같은 계좌에 같은 날·같은 금액 거래가 이미 있으면 중복으로 보고 건너뜀 (카드사 파일과 내용 표기가 달라도 잡히도록)
 */
import { categoryFromDescription, type BsFile, type BsMethod, type BsRow } from '../domain/importer/banksalad';
import { dedupeKeyOf } from '../domain/importer/prepare';
import { toMinor } from '../domain/money';
import { findTransferMatches, type TxLite } from '../domain/transfers';
import type { Repo } from '../data/repo';
import type { Account, AccountKind, Activity, Category, CommitRow, LearnedRule, Workspace } from '../data/types';

export interface BsPlan {
  workspace: Workspace;
  fileName: string;
  file: BsFile;
  accounts: Account[];
  categories: Category[];
  activities: Activity[];
  /** `${flow}|${merchantKey}` → 사용자가 직접 고른 카테고리 id */
  userRules: Map<string, string>;
  /** 이미 있는 규칙 키 (새로 학습할 때 덮어쓰지 않음) */
  ruleKeys: Set<string>;
  /** 결제수단 → 추천 계좌 id */
  suggestedAccount: Record<string, string | null>;
}

export type AccountChoice = { accountId: string } | { create: { name: string; kind: AccountKind; country: string; currency: string } } | null;

export interface BsChoices {
  accountFor: Record<string, AccountChoice>;
  /** 뱅크샐러드 분류 키 → 내 카테고리 이름 */
  categoryFor: Record<string, string>;
  includeDuplicates?: boolean;
}

export interface BsResult {
  imports: number;
  committed: number;
  duplicates: number;
  skippedRows: number;
  createdAccounts: number;
  linked: number;
  learnedRules: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s()\-_·.]/g, '');

/** 결제수단 이름과 비슷한 기존 계좌 (같은 통화) */
export function suggestAccount(m: Pick<BsMethod, 'method' | 'currency'>, accounts: Account[]): string | null {
  const key = norm(m.method);
  const same = accounts.filter((a) => a.currency === m.currency && !a.closed_on);
  const exact = same.find((a) => norm(a.name) === key);
  if (exact) return exact.id;
  const digits = m.method.match(/(\d{4})(?!\d)/)?.[1];
  if (digits) {
    const byLast4 = same.filter((a) => a.last4 === digits);
    if (byLast4.length === 1) return byLast4[0]!.id;
  }
  const partial = same.filter((a) => norm(a.name).length >= 2 && (key.includes(norm(a.name)) || norm(a.name).includes(key)));
  return partial.length === 1 ? partial[0]!.id : null;
}

export async function planBanksalad(repo: Repo, workspace: Workspace, fileName: string, file: BsFile): Promise<BsPlan> {
  const [accounts, categories, rules, activities] = await Promise.all([
    repo.listAccounts(workspace.id),
    repo.listCategories(workspace.id),
    repo.learnedRules(workspace.id),
    repo.listActivities(workspace.id),
  ]);
  const userRules = new Map<string, string>();
  const ruleKeys = new Set<string>();
  for (const r of rules) {
    ruleKeys.add(`${r.flow}|${r.match_merchant_key}`);
    if (r.source === 'user') userRules.set(`${r.flow}|${r.match_merchant_key}`, r.category_id);
  }
  const suggestedAccount = Object.fromEntries(file.methods.map((m) => [m.key, suggestAccount(m, accounts)]));
  return { workspace, fileName, file, accounts, categories, activities, userRules, ruleKeys, suggestedAccount };
}

/** 행 → 카테고리 이름 (사용자 규칙 > 내용으로 본 고정비 > 분류 선택 > 기본값) */
export function categoryNameFor(plan: BsPlan, choices: BsChoices, r: BsRow): string {
  const flow = r.type === 'income' ? 'income' : 'expense';
  const userId = plan.userRules.get(`${flow}|${r.merchantKey}`);
  const user = userId ? plan.categories.find((c) => c.id === userId)?.name : undefined;
  if (user) return user;
  const byDesc = categoryFromDescription(r);
  if (byDesc) return byDesc;
  return choices.categoryFor[r.categoryKey] ?? plan.file.categories.find((c) => c.key === r.categoryKey)?.suggested ?? (flow === 'income' ? '기타수입' : '기타');
}

const looseKey = (dedupeKey: string) => dedupeKey.split('|').slice(0, 2).join('|');

export async function executeBanksalad(repo: Repo, plan: BsPlan, choices: BsChoices, onProgress?: (msg: string) => void): Promise<BsResult> {
  const ws = plan.workspace;
  const byName = new Map(plan.categories.map((c) => [`${c.flow}|${c.name}`, c.id]));
  const recurring = new Set(plan.categories.filter((c) => c.is_recurring && c.name !== '주유비').map((c) => c.id));
  const trips = plan.activities.filter((a) => a.kind === 'trip' && a.starts_on);
  const result: BsResult = { imports: 0, committed: 0, duplicates: 0, skippedRows: 0, createdAccounts: 0, linked: 0, learnedRules: 0 };
  const importIds: string[] = [];
  const accountOf = new Map<string, Account>();
  const merchantVotes = new Map<string, Map<string, number>>();

  for (const m of plan.file.methods) {
    const choice = choices.accountFor[m.key];
    const rows = plan.file.rows.filter((r) => r.methodKey === m.key);
    if (!choice) {
      result.skippedRows += rows.length;
      continue;
    }
    let account: Account;
    if ('create' in choice) {
      onProgress?.(`계좌 “${choice.create.name}” 만드는 중…`);
      account = await repo.saveAccount({ workspace_id: ws.id, name: choice.create.name, kind: choice.create.kind, institution: null, country: choice.create.country, currency: choice.create.currency, last4: null });
      result.createdAccounts++;
    } else {
      const found = plan.accounts.find((a) => a.id === choice.accountId);
      if (!found) throw new Error(`계좌를 찾을 수 없습니다: ${m.method}`);
      account = found;
    }
    if (account.currency !== m.currency) throw new Error(`“${m.method}”는 ${m.currency} 거래인데 “${account.name}” 계좌는 ${account.currency}입니다.`);
    accountOf.set(account.id, account);

    onProgress?.(`${m.method} 거래 ${rows.length}건 저장 중…`);
    const existing = new Map<string, number>();
    for (const k of await repo.dedupeKeys(account.id, m.start, m.end)) existing.set(looseKey(k), (existing.get(looseKey(k)) ?? 0) + 1);

    const commit: CommitRow[] = [];
    let duplicates = 0;
    for (const r of rows) {
      const amountMinor = toMinor(r.amount, account.currency);
      const dedupe_key = dedupeKeyOf(r.postedOn, amountMinor, r.description);
      const lk = looseKey(dedupe_key);
      const n = existing.get(lk) ?? 0;
      if (n > 0) {
        existing.set(lk, n - 1);
        duplicates++;
        if (!choices.includeDuplicates) continue;
      }
      const base: CommitRow = {
        posted_on: r.postedOn,
        amount_minor: amountMinor,
        description: r.memo ? `${r.description} — ${r.memo}` : r.description,
        merchant_key: r.merchantKey,
        kind: r.kind,
        tags: r.kind === 'refund' ? ['취소'] : [],
        import_row: r.line,
        dedupe_key,
      };
      if (r.type === 'transfer') {
        commit.push({ ...base, transfer_kind: r.transferKind ?? 'between_accounts' });
        continue;
      }
      const flow = r.type === 'income' ? 'income' : 'expense';
      const name = categoryNameFor(plan, choices, r);
      const category_id = byName.get(`${flow}|${name}`) ?? byName.get(`${flow}|${flow === 'income' ? '기타수입' : '기타'}`) ?? null;
      let activity_id: string | null = null;
      if (flow === 'expense' && !(category_id && recurring.has(category_id))) {
        activity_id = trips.find((a) => r.postedOn >= a.starts_on! && r.postedOn <= (a.ends_on ?? a.starts_on!))?.id ?? null;
      }
      commit.push({ ...base, category_id, activity_id });
      if (category_id && name !== '기타' && name !== '기타수입') {
        const key = `${flow}|${r.merchantKey}`;
        const votes = merchantVotes.get(key) ?? new Map<string, number>();
        votes.set(category_id, (votes.get(category_id) ?? 0) + 1);
        merchantVotes.set(key, votes);
      }
    }
    result.duplicates += duplicates;
    if (!commit.length) continue;
    const id = await repo.commitImport(account.id, `${plan.fileName} · ${m.method}`, 'banksalad', commit, {
      source: 'banksalad',
      method: m.method,
      rows: rows.length,
      duplicates,
    });
    importIds.push(id);
    result.imports++;
    result.committed += commit.length;
  }

  // 이체끼리 짝짓기: 이번에 들어간 한쪽 이체 ↔ 같은 파일의 다른 결제수단, 또는 이미 있던 한쪽 이체
  if (importIds.length && plan.file.period) {
    onProgress?.('계좌 사이 이체를 짝짓는 중…');
    const shift = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
    const all = await repo.listTransactions(ws.id, { from: shift(plan.file.period.start, -5), to: shift(plan.file.period.end, 5) });
    const accounts = await repo.listAccounts(ws.id);
    const kindOf = new Map(accounts.map((a) => [a.id, a.kind]));
    const batch = new Set(importIds);
    const open = all.filter((t) => t.transfer && !t.transfer.partner_id);
    const toLite = (t: (typeof all)[number]): TxLite => ({
      ref: t.id,
      accountId: t.account_id,
      accountKind: kindOf.get(t.account_id) ?? 'checking',
      currency: t.currency,
      postedOn: t.posted_on,
      amountMinor: t.amount_minor,
      description: t.description,
      linked: true,
      openTransfer: true,
      transferKind: t.transfer?.kind === 'card_payment' || t.transfer?.kind === 'between_accounts' || t.transfer?.kind === 'fx_exchange' ? t.transfer.kind : null,
    });
    const fresh = open.filter((t) => t.import_id && batch.has(t.import_id)).map(toLite);
    const older = open.filter((t) => !(t.import_id && batch.has(t.import_id))).map(toLite);
    const freshRefs = new Set(fresh.map((f) => f.ref));
    for (const mt of findTransferMatches(fresh, older)) {
      const bothFresh = freshRefs.has(mt.outRef) && freshRefs.has(mt.inRef);
      // 둘 다 이 파일에서 이체로 표시된 것: 날짜가 하루 이내면 확정. 기존 거래와는 확실한 것만
      if (!(mt.confidence === 'high' || (bothFresh && mt.dayGap <= 1))) continue;
      await repo.linkTransfer(mt.outRef, mt.inRef, mt.kind, mt.fxRate);
      result.linked++;
    }
  }

  // 가맹점 분류 학습 (이미 규칙이 있는 가맹점은 그대로)
  const learn: LearnedRule[] = [];
  for (const [key, votes] of merchantVotes) {
    if (plan.ruleKeys.has(key)) continue;
    const [flow, ...rest] = key.split('|');
    const mk = rest.join('|');
    if (!mk) continue;
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) learn.push({ flow: flow as 'expense' | 'income', match_merchant_key: mk, category_id: best[0], source: 'learned' });
  }
  if (learn.length) await repo.saveRules(ws.id, learn);
  result.learnedRules = learn.length;
  return result;
}

/**
 * 가져오기 흐름: 파일 분석 → (계좌 기준) 준비 → 이체 후보 찾기 → 확정 → 이체 연결 → 분류 학습
 */
import type { FileAnalysis } from '../domain/importer/analyze';
import { prepareImport, type MerchantGroup, type PreparedImport, type PreparedRow } from '../domain/importer/prepare';
import { findTransferMatches, type TransferMatch, type TxLite } from '../domain/transfers';
import type { Repo } from '../data/repo';
import type { Account, Activity, Category, CommitRow, LearnedRule } from '../data/types';

export interface ImportPlan {
  account: Account;
  fileName: string;
  analysis: FileAnalysis;
  prepared: PreparedImport;
  /** 이미 저장된 다른 계좌 거래와의 이체 후보 */
  matches: (TransferMatch & { other: TxLite })[];
  categories: Category[];
}

const shift = (date: string, days: number) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);

export async function planImport(repo: Repo, account: Account, fileName: string, analysis: FileAnalysis): Promise<ImportPlan> {
  const [categories, rules, accounts] = await Promise.all([
    repo.listCategories(account.workspace_id),
    repo.learnedRules(account.workspace_id),
    repo.listAccounts(account.workspace_id),
  ]);
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const learned = new Map<string, { category: string; source: 'user' | 'learned' }>();
  for (const r of rules) {
    const name = catName.get(r.category_id);
    if (name) learned.set(`${r.flow}|${r.match_merchant_key}`, { category: name, source: r.source });
  }

  const period = analysis.period;
  const existingKeys = period ? await repo.dedupeKeys(account.id, period.start, period.end) : [];
  const prepared = prepareImport(analysis, { accountCurrency: account.currency, existingKeys, learned });

  // 이체 후보: 이 파일의 행 ↔ 같은 워크스페이스의 다른 계좌 거래 (기간 ±7일)
  let matches: ImportPlan['matches'] = [];
  if (period) {
    const others = (await repo.listTransactions(account.workspace_id, { from: shift(period.start, -7), to: shift(period.end, 7) })).filter((t) => t.account_id !== account.id);
    const kindOf = new Map(accounts.map((a) => [a.id, a.kind]));
    const candidates: TxLite[] = others.map((t) => ({
      ref: t.id,
      accountId: t.account_id,
      accountKind: kindOf.get(t.account_id) ?? 'checking',
      currency: t.currency,
      postedOn: t.posted_on,
      amountMinor: t.amount_minor,
      description: t.description,
      linked: !!t.transfer,
      openTransfer: !!t.transfer && !t.transfer.partner_id,
      transferKind: t.transfer?.kind === 'card_payment' || t.transfer?.kind === 'between_accounts' || t.transfer?.kind === 'fx_exchange' ? t.transfer.kind : null,
    }));
    const fresh: TxLite[] = prepared.rows
      .filter((r) => !r.duplicate)
      .map((r) => ({
        ref: `new:${r.line}`,
        accountId: account.id,
        accountKind: account.kind,
        currency: account.currency,
        postedOn: r.postedOn,
        amountMinor: r.amountMinor,
        description: r.description,
        linked: false,
        transferKind: r.transferKind,
      }));
    const byRef = new Map(candidates.map((c) => [c.ref, c]));
    matches = findTransferMatches(fresh, candidates)
      .filter((m) => m.outRef.startsWith('new:') !== m.inRef.startsWith('new:')) // 이번 파일 ↔ 기존 거래
      .map((m) => ({ ...m, other: byRef.get(m.outRef.startsWith('new:') ? m.inRef : m.outRef)! }));
  }
  return { account, fileName, analysis, prepared, matches, categories };
}

export interface ImportChoices {
  /** 가맹점 묶음별 카테고리 이름 (화면에서 고친 값) */
  categoryByGroup: Record<string, string>;
  /** 중복으로 표시된 행도 넣을지 */
  includeDuplicates?: boolean;
  /** 카드 대금 행을 이체로 저장(기본) 또는 일반 거래로 */
  cardPaymentsAsTransfers?: boolean;
  /** 연결할 이체 후보 (matches의 인덱스) */
  acceptMatches: number[];
  /** 여행 기간의 지출을 그 여행에 연결 */
  linkTrips?: boolean;
  activities?: Activity[];
}

export interface ImportResult {
  importId: string;
  committed: number;
  linked: number;
  learnedRules: number;
}

export function rowsToCommit(plan: ImportPlan, choices: ImportChoices): { rows: CommitRow[]; skipped: number } {
  const byName = new Map(plan.categories.map((c) => [`${c.flow}|${c.name}`, c.id]));
  const groups = new Map(plan.prepared.merchants.map((g) => [g.key, g]));
  const trips = (choices.linkTrips ?? true) ? (choices.activities ?? []).filter((a) => a.kind === 'trip' && a.starts_on) : [];
  const recurring = new Set(plan.categories.filter((c) => c.is_recurring && c.name !== '주유비').map((c) => c.id));
  const asTransfer = choices.cardPaymentsAsTransfers ?? true;
  const matchedNew = new Set(choices.acceptMatches.map((i) => plan.matches[i]).flatMap((m) => (m ? [m.outRef, m.inRef] : [])));
  let skipped = 0;
  const rows: CommitRow[] = [];
  for (const r of plan.prepared.rows) {
    if (r.duplicate && !choices.includeDuplicates) {
      skipped++;
      continue;
    }
    const base: CommitRow = {
      posted_on: r.postedOn,
      amount_minor: r.amountMinor,
      original_amount_minor: r.originalAmountMinor,
      original_currency: r.originalCurrency,
      description: r.description,
      merchant_key: r.merchantKey,
      kind: r.kind,
      tags: r.tags,
      import_row: r.line,
      dedupe_key: r.dedupeKey,
    };
    // 이체: 카드 대금 후보 또는 기존 거래와 짝지을 행 → 배분 없이 (연결은 확정 후)
    if ((r.transferKind && asTransfer) || matchedNew.has(`new:${r.line}`)) {
      rows.push({ ...base, transfer_kind: 'card_payment' });
      continue;
    }
    const catName = r.ledgerCategory ?? choices.categoryByGroup[r.groupKey] ?? groups.get(r.groupKey)?.category ?? (r.flow === 'income' ? '기타수입' : '기타');
    const category_id = byName.get(`${r.flow}|${catName}`) ?? byName.get(`${r.flow}|${r.flow === 'income' ? '기타수입' : '기타'}`) ?? null;
    let activity_id: string | null = null;
    if (r.flow === 'expense' && !(category_id && recurring.has(category_id))) {
      activity_id = trips.find((a) => r.postedOn >= a.starts_on! && r.postedOn <= (a.ends_on ?? a.starts_on!))?.id ?? null;
    }
    rows.push({ ...base, category_id, activity_id });
  }
  return { rows, skipped };
}

export async function executeImport(repo: Repo, plan: ImportPlan, choices: ImportChoices): Promise<ImportResult> {
  const { rows, skipped } = rowsToCommit(plan, choices);
  const stats = {
    rows: plan.prepared.rows.length,
    duplicates: plan.prepared.rows.filter((r) => r.duplicate).length,
    skipped,
    pending: plan.analysis.pending,
    format: plan.analysis.format,
  };
  const importId = await repo.commitImport(plan.account.id, plan.fileName, plan.analysis.format, rows, stats);

  // 이체 연결: 새로 들어간 거래의 id를 행 번호로 찾음
  let linked = 0;
  const accepted = choices.acceptMatches.map((i) => plan.matches[i]).filter((m): m is NonNullable<typeof m> => !!m);
  if (accepted.length) {
    const inserted = await repo.listTransactions(plan.account.workspace_id, { importId });
    const byLine = new Map(inserted.map((t) => [`new:${t.import_row}`, t.id]));
    for (const m of accepted) {
      const outId = m.outRef.startsWith('new:') ? byLine.get(m.outRef) : m.outRef;
      const inId = m.inRef.startsWith('new:') ? byLine.get(m.inRef) : m.inRef;
      if (!outId || !inId) continue;
      await repo.linkTransfer(outId, inId, m.kind, m.fxRate);
      linked++;
    }
  }

  // 분류 학습: 기타가 아닌 카테고리로 정한 가맹점 묶음
  const byName = new Map(plan.categories.map((c) => [`${c.flow}|${c.name}`, c.id]));
  const learn: LearnedRule[] = [];
  for (const g of plan.prepared.merchants) {
    const chosen = choices.categoryByGroup[g.key] ?? g.category;
    const id = byName.get(`${g.flow}|${chosen}`);
    if (!id || chosen === '기타' || chosen === '기타수입') continue;
    const changed = chosen !== g.category;
    if (!changed && g.source !== 'merchant' && g.source !== 'issuer') continue; // 이미 학습된 것은 그대로
    learn.push({ flow: g.flow, match_merchant_key: g.key.slice(g.flow.length + 1), category_id: id, source: changed ? 'user' : 'learned' });
  }
  await repo.saveRules(plan.account.workspace_id, learn);
  return { importId, committed: rows.length, linked, learnedRules: learn.length };
}

export type { MerchantGroup, PreparedRow };

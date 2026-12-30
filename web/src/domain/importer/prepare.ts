/**
 * 분석 결과 → 특정 계좌에 넣을 거래 (최소 단위, 중복 표시, 카테고리 추측, 이체 후보)
 */
import { toMinor, type Currency } from '../money';
import type { FileAnalysis, ParsedRow } from './analyze';
import { guessCategory, merchantKey, type GuessSource } from './categorize';

export type Flow = 'expense' | 'income';

export interface PreparedRow {
  line: number;
  postedOn: string;
  /** 계좌 통화 최소 단위, 나간 돈 음수 */
  amountMinor: number;
  originalAmountMinor: number | null;
  originalCurrency: string | null;
  description: string;
  merchantKey: string;
  dedupeKey: string;
  kind: 'normal' | 'refund';
  flow: Flow;
  tags: string[];
  issuerCategory: string;
  /** 카드 대금 등 이체 후보: 기본으로 이체(합계 제외)로 저장 */
  transferKind: 'card_payment' | null;
  /** 이미 같은 계좌에 같은 거래가 있음 */
  duplicate: boolean;
  /** 이 앱 CSV에 적힌 카테고리·일정 이름 */
  ledgerCategory: string | null;
  ledgerEvent: string | null;
  /** 묶음 키 (flow|merchantKey). 가맹점별 카테고리 선택에 씀 */
  groupKey: string;
}

export interface MerchantGroup {
  key: string;
  label: string;
  flow: Flow;
  count: number;
  totalMinor: number;
  issuerCategory: string;
  category: string;
  source: GuessSource;
}

export interface PreparedImport {
  rows: PreparedRow[];
  merchants: MerchantGroup[];
  warnings: string[];
}

export interface PrepareContext {
  accountCurrency: Currency;
  /** 같은 계좌에 이미 있는 거래의 dedupe 키 (같은 키가 여러 개면 여러 번) */
  existingKeys: Iterable<string>;
  /** `${flow}|${merchantKey}` → 사용자가 전에 고른 카테고리 이름 */
  learned?: Map<string, { category: string; source: 'user' | 'learned' }>;
}

export const normDescription = (s: string) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
export const dedupeKeyOf = (postedOn: string, amountMinor: number, description: string) => `${postedOn}|${amountMinor}|${normDescription(description)}`;

const flowOf = (r: ParsedRow): Flow => (r.amount < 0 || r.kind === 'refund' ? 'expense' : 'income');

export function prepareImport(analysis: FileAnalysis, ctx: PrepareContext): PreparedImport {
  const cur = ctx.accountCurrency.toUpperCase();
  const warnings: string[] = [];
  if (analysis.currencyGuess && analysis.currencyGuess !== cur) {
    const name = (c: string) => (c === 'USD' ? '달러' : c === 'KRW' ? '원화' : c);
    warnings.push(`이 파일은 ${name(analysis.currencyGuess)} 금액으로 보이는데, 계좌 통화는 ${name(cur)}입니다. 다른 계좌의 파일인지 확인하세요.`);
  }

  const existing = new Map<string, number>();
  for (const k of ctx.existingKeys) existing.set(k, (existing.get(k) ?? 0) + 1);

  const rows: PreparedRow[] = analysis.rows.map((r) => {
    const amountMinor = toMinor(r.amount, cur);
    let originalAmountMinor: number | null = null;
    let originalCurrency: string | null = null;
    if (r.foreign?.currency && r.foreign.currency.toUpperCase() !== cur) {
      originalCurrency = r.foreign.currency.toUpperCase();
      originalAmountMinor = Math.sign(amountMinor) * Math.abs(toMinor(r.foreign.amount, originalCurrency));
    }
    const dedupeKey = dedupeKeyOf(r.postedOn, amountMinor, r.description);
    const n = existing.get(dedupeKey) ?? 0;
    if (n > 0) existing.set(dedupeKey, n - 1); // 같은 파일 안의 같은 거래는 하나씩만 짝지음
    const flow = flowOf(r);
    const mk = merchantKey(r.description);
    return {
      line: r.line,
      postedOn: r.postedOn,
      amountMinor,
      originalAmountMinor,
      originalCurrency,
      description: r.description || '(내용 없음)',
      merchantKey: mk,
      dedupeKey,
      kind: r.kind,
      flow,
      tags: r.kind === 'refund' && !r.tags.includes('취소') ? [...r.tags, '취소'] : r.tags,
      issuerCategory: r.issuerCategory,
      transferKind: r.role === 'card_payment' ? 'card_payment' : null,
      duplicate: n > 0,
      ledgerCategory: r.ledgerCategory,
      ledgerEvent: r.ledgerEvent,
      groupKey: `${flow}|${mk}`,
    };
  });

  const merchants = new Map<string, MerchantGroup>();
  for (const r of rows) {
    if (r.duplicate || r.transferKind || r.ledgerCategory) continue;
    let g = merchants.get(r.groupKey);
    if (!g) {
      const guess = guessCategory(r.description, r.flow, r.issuerCategory, ctx.learned);
      g = { key: r.groupKey, label: r.description, flow: r.flow, count: 0, totalMinor: 0, issuerCategory: r.issuerCategory, ...guess };
      merchants.set(r.groupKey, g);
    }
    g.count++;
    g.totalMinor += r.amountMinor;
  }

  return {
    rows,
    merchants: [...merchants.values()].sort((a, b) => b.count - a.count || Math.abs(b.totalMinor) - Math.abs(a.totalMinor)),
    warnings,
  };
}

/**
 * 이체 매칭: 같은 돈의 출금·입금 거래 쌍을 찾아 수입·지출 합계에서 빼도록 한다.
 *  - card_payment: 은행 계좌의 카드 대금 출금 ↔ 카드 계좌의 납부(Payment) 입금. 같은 금액, ±5일
 *  - between_accounts: 같은 통화의 내 계좌 간 이동. 같은 금액, ±3일, 한쪽 이상이 이체로 보이는 내용
 *  - fx_exchange: 원화 ↔ 달러 환전·송금. ±3일, 이체로 보이는 내용, 환율이 있으면 그날 환율 ±5% 안
 */
import { toMajor } from './money';
import { CARD_PAYMENT, PAYMENT, TRANSFER_HINT } from './importer/categorize';

export type TransferKind = 'card_payment' | 'between_accounts' | 'fx_exchange';

export interface TxLite {
  /** 새 행이면 'new:<line>', 저장된 거래면 거래 id */
  ref: string;
  accountId: string;
  accountKind: string;
  currency: string;
  postedOn: string;
  amountMinor: number;
  description: string;
  /** 이미 이체로 묶여 있으면 true (상대가 없는 한쪽 이체는 openTransfer) */
  linked: boolean;
  /** 한쪽만 저장된 이체 (카드 명세서의 납부 행 등) — 상대를 찾는 중 */
  openTransfer?: boolean;
  transferKind?: TransferKind | null;
}

export interface TransferMatch {
  outRef: string;
  inRef: string;
  kind: TransferKind;
  /** fx_exchange: 들어온 통화 / 나간 통화 (주 단위) */
  fxRate: number | null;
  confidence: 'high' | 'medium';
  dayGap: number;
}

const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
const isCard = (k: string) => k === 'credit_card' || k === 'debit_card';

export interface MatchOptions {
  /** 그날 환율 (1 from = ? to). 모르면 null */
  rate?: (from: string, to: string, date: string) => number | null;
}

export function findTransferMatches(newRows: TxLite[], candidates: TxLite[], opts: MatchOptions = {}): TransferMatch[] {
  const pool = [...newRows, ...candidates].filter((t) => !t.linked || t.openTransfer);
  const proposals: TransferMatch[] = [];
  const newRefs = new Set(newRows.map((r) => r.ref));

  for (const out of pool) {
    if (out.amountMinor >= 0) continue;
    for (const inc of pool) {
      if (inc.amountMinor <= 0 || inc.accountId === out.accountId) continue;
      if (!newRefs.has(out.ref) && !newRefs.has(inc.ref)) continue; // 적어도 한쪽은 이번에 가져온 행
      const gap = dayDiff(out.postedOn, inc.postedOn);
      const sameCur = out.currency === inc.currency;
      const hint = TRANSFER_HINT.test(out.description) || TRANSFER_HINT.test(inc.description) || !!out.openTransfer || !!inc.openTransfer;

      // 카드 대금
      if (sameCur && -out.amountMinor === inc.amountMinor && gap <= 5 && isCard(inc.accountKind) && !isCard(out.accountKind)) {
        const outLooks = CARD_PAYMENT.test(out.description) || out.transferKind === 'card_payment';
        const inLooks = PAYMENT.test(inc.description) || inc.transferKind === 'card_payment';
        if (outLooks || inLooks) {
          proposals.push({ outRef: out.ref, inRef: inc.ref, kind: 'card_payment', fxRate: null, confidence: outLooks && inLooks ? 'high' : 'medium', dayGap: gap });
          continue;
        }
      }
      // 같은 통화 계좌 간 이동
      if (sameCur && -out.amountMinor === inc.amountMinor && gap <= 3 && hint && !isCard(inc.accountKind)) {
        proposals.push({ outRef: out.ref, inRef: inc.ref, kind: 'between_accounts', fxRate: null, confidence: 'medium', dayGap: gap });
        continue;
      }
      // 환전·해외 송금
      if (!sameCur && gap <= 3 && hint && !isCard(inc.accountKind) && !isCard(out.accountKind)) {
        const outMajor = toMajor(-out.amountMinor, out.currency);
        const inMajor = toMajor(inc.amountMinor, inc.currency);
        const fxRate = inMajor / outMajor;
        const market = opts.rate?.(out.currency, inc.currency, out.postedOn) ?? null;
        if (market != null && Math.abs(fxRate / market - 1) > 0.05) continue;
        const bothHint = TRANSFER_HINT.test(out.description) && TRANSFER_HINT.test(inc.description);
        if (market == null && !bothHint) continue;
        proposals.push({ outRef: out.ref, inRef: inc.ref, kind: 'fx_exchange', fxRate: Math.round(fxRate * 1e8) / 1e8, confidence: market != null ? 'high' : 'medium', dayGap: gap });
      }
    }
  }

  // 확실한 것부터, 날짜가 가까운 것부터 하나씩 짝지음
  proposals.sort((a, b) => (a.confidence === b.confidence ? a.dayGap - b.dayGap : a.confidence === 'high' ? -1 : 1));
  const used = new Set<string>();
  const result: TransferMatch[] = [];
  for (const p of proposals) {
    if (used.has(p.outRef) || used.has(p.inRef)) continue;
    used.add(p.outRef);
    used.add(p.inRef);
    result.push(p);
  }
  return result;
}

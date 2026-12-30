/** 열 이름 판별, 날짜·금액 정규화 */

export type ColKey =
  | 'date'
  | 'type'
  | 'amount'
  | 'withdraw'
  | 'deposit'
  | 'category'
  | 'issuerCategory'
  | 'memo'
  | 'tags'
  | 'event'
  | 'cancel'
  | 'balance'
  | 'status'
  | 'foreignAmount'
  | 'foreignCurrency';

export type Columns = Record<ColKey, number>;

// 앞에 있을수록 우선. 비교할 때 대소문자·공백·괄호·마침표·# 무시
const COLS: Record<ColKey, string[]> = {
  date: [
    '날짜', '일자', '거래일', '거래일자', '거래일시', '이용일', '이용일자', '이용일시', '승인일', '승인일자', '승인일시', '매출일', '매출일자', '사용일', '사용일자', '결제일자',
    'transactiondate', 'date', 'transdate', 'trandate', 'purchasedate', 'postingdate', 'posteddate', 'postdate',
  ],
  type: ['구분', '유형', '수입/지출', '입출금구분', '거래유형', 'type', 'transactiontype', 'details', 'transaction', 'debitcredit'],
  amount: ['금액', '이용금액', '승인금액', '거래금액', '사용금액', '매출금액', '결제금액', '원화금액', '이용원금', 'amount', 'amountusd', 'transactionamount'],
  withdraw: ['출금액', '출금', '찾으신금액', '지급액', '출금금액', '인출금액', 'debit', 'debitamount', 'withdrawal', 'withdrawals', 'withdrawalamount'],
  deposit: ['입금액', '입금', '맡기신금액', '입금금액', 'credit', 'creditamount', 'deposit', 'deposits', 'depositamount'],
  category: ['카테고리', '분류', '항목'], // 이 앱의 카테고리
  issuerCategory: ['category', 'merchantcategory', 'transactioncategory'], // 카드사가 붙인 분류
  memo: [
    '메모', '내용', '적요', '사용처', '가맹점', '가맹점명', '이용가맹점', '이용하신가맹점', '이용처', '상호', '상호명', '거래처', '기재내용', '받는분', '보낸분',
    'merchant', 'merchantname', 'description', 'payee', 'name', 'memo',
  ],
  tags: ['태그', 'tags'],
  event: ['일정', '여행', 'event', 'trip'],
  cancel: ['취소여부', '승인구분', '취소구분', '상태', '매출구분', '거래구분', '승인상태'],
  balance: ['잔액', '거래후잔액', 'balance', 'runningbal', 'runningbalance', 'availablebalance'],
  status: ['status'],
  // 해외 결제의 현지 금액·통화 (청구서 통화)
  foreignAmount: ['해외이용금액', '현지이용금액', '현지금액', '외화금액', '현지거래금액', 'foreignamount', 'originalamount', 'localamount', 'foreigncurrencyamount'],
  foreignCurrency: ['현지통화', '통화', '결제통화', '거래통화', 'currency', 'originalcurrency', 'foreigncurrency'],
};
// 포함 매칭 금지 (예: "Extended Details"가 type으로 잡히지 않게)
const EXACT_ONLY = new Set<ColKey>(['type', 'status', 'tags', 'event', 'foreignCurrency']);
const AMOUNT_EXCLUDE = /해외|현지|외화|잔액|포인트|수수료|할인|적립|예정|청구|이자|부가세|balance|reward|points|foreign|cashback|original|local/i;

export const normHeader = (h: string): string =>
  String(h).toLowerCase().replace(/[\s"'()[\].#]/g, '').replace(/원$/, '');

export function findColumns(header: string[]): Columns {
  const H = header.map(normHeader);
  const used = new Set<number>();
  const col = {} as Columns;
  for (const [key, aliases] of Object.entries(COLS) as [ColKey, string[]][]) {
    let best = -1;
    let bestRank = Infinity;
    H.forEach((h, i) => {
      if (!h || used.has(i)) return;
      if ((key === 'amount' || key === 'withdraw' || key === 'deposit') && AMOUNT_EXCLUDE.test(h)) return;
      aliases.forEach((a, rank) => {
        const exact = h === a;
        const r = exact ? rank : !EXACT_ONLY.has(key) && a.length >= 3 && h.includes(a) ? rank + 100 : Infinity;
        if (r < bestRank) {
          bestRank = r;
          best = i;
        }
      });
    });
    col[key] = best;
    if (best >= 0 && key !== 'type' && key !== 'cancel') used.add(best);
  }
  if (col.cancel < 0 && col.type >= 0) col.cancel = col.type; // 국내 카드: "구분"에 취소 여부가 있는 경우
  return col;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const monthNum = (w: string) => MONTHS[w.slice(0, 3).toLowerCase()] ?? 0;

/** 날짜 → 'YYYY-MM-DD'. 미국식(MM/DD/YYYY, Nov 3, 2026)·국내식 모두 */
export function normalizeDate(s: unknown): string | null {
  const str = String(s ?? '').trim();
  let y: number, mo: number, d: number;
  let m: RegExpMatchArray | null;
  if ((m = str.match(/^(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/))) [y, mo, d] = [+m[1]!, +m[2]!, +m[3]!];
  else if ((m = str.match(/^(\d{4})(\d{2})(\d{2})(?!\d)/))) [y, mo, d] = [+m[1]!, +m[2]!, +m[3]!];
  else if ((m = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/))) [mo, d, y] = [+m[1]!, +m[2]!, m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!];
  else if ((m = str.match(/^(\d{2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})(?!\d)/))) [y, mo, d] = [2000 + +m[1]!, +m[2]!, +m[3]!];
  else if ((m = str.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/)) && monthNum(m[1]!)) [mo, d, y] = [monthNum(m[1]!), +m[2]!, +m[3]!];
  else if ((m = str.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s,-]+(\d{4})/)) && monthNum(m[2]!)) [d, mo, y] = [+m[1]!, monthNum(m[2]!), +m[3]!];
  else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "$1,234.56", "-$12.34", "(12.34)", "12,500원", "25.00-" → 숫자 (주 단위) */
export function parseAmount(s: unknown): number | null {
  const str = String(s ?? '').trim();
  if (!str) return null;
  const digits = str.replace(/[^\d.]/g, '');
  if (!digits || !/\d/.test(digits)) return null;
  const n = Number(digits);
  if (!Number.isFinite(n)) return null;
  const neg = /^\(.*\)$/.test(str) || /[-−]/.test(str);
  return Math.round((neg ? -n : n) * 100) / 100;
}

/** 해외 금액 칸: "USD 298.50", "298.50 USD", "¥3,000" → {amount, currency?} */
export function parseForeign(s: unknown, currencyCell?: string): { amount: number; currency: string | null } | null {
  const str = String(s ?? '').trim();
  if (!str) return null;
  const amount = parseAmount(str);
  if (amount == null || amount === 0) return null;
  const code = str.match(/\b([A-Z]{3})\b/)?.[1] ?? currencyCell?.trim().toUpperCase().match(/^[A-Z]{3}$/)?.[0] ?? null;
  const bySymbol = str.includes('¥') ? 'JPY' : str.includes('€') ? 'EUR' : str.includes('£') ? 'GBP' : null;
  return { amount, currency: code ?? bySymbol };
}

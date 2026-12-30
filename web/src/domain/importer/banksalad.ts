/**
 * 뱅크샐러드 "데이터 내보내기" 엑셀 → 결제수단(계좌·카드)별 거래
 *  - 시트 이름보다 열 이름으로 찾는다 (날짜·금액·결제수단 + 타입 또는 대분류)
 *  - 금액 부호는 파일마다 다를 수 있어 지출 행의 다수 부호로 판단. 반대 부호의 지출 = 환불
 *  - 타입 "이체"는 내 계좌 사이의 돈 이동 → 지출·수입 합계에서 뺌
 */
import type { AccountKind } from '../../data/types';
import { normalizeDate, normHeader, parseAmount } from './columns';
import { CARD_PAYMENT, merchantKey, RULES, TRANSFER_HINT } from './categorize';
import type { Sheet } from './xlsx';

export type BsType = 'expense' | 'income' | 'transfer';
export type BsTransferKind = 'card_payment' | 'between_accounts' | 'fx_exchange';

export interface BsRow {
  line: number;
  postedOn: string;
  time: string;
  type: BsType;
  /** 주 단위, 나간 돈 음수 */
  amount: number;
  currency: string;
  method: string;
  major: string;
  minor: string;
  description: string;
  memo: string;
  kind: 'normal' | 'refund';
  transferKind: BsTransferKind | null;
  /** 뱅크샐러드는 지출로 적었지만 이 앱이 이체로 바꾼 이유 */
  fixedAs: 'card_payment' | null;
  merchantKey: string;
  /** 결제수단 묶음 키 */
  methodKey: string;
  /** 뱅크샐러드 분류 묶음 키 (flow|대분류/소분류) */
  categoryKey: string;
}

export interface BsMethod {
  key: string;
  method: string;
  currency: string;
  count: number;
  transfers: number;
  /** 최소 단위 아님, 주 단위 합계 */
  spend: number;
  income: number;
  start: string;
  end: string;
  kindGuess: AccountKind;
}

export interface BsCategory {
  key: string;
  flow: 'expense' | 'income';
  major: string;
  minor: string;
  count: number;
  total: number;
  suggested: string;
}

/** 지출·수입으로 따로 적혔지만 내 계좌 사이 이동으로 보이는 한 쌍 */
export interface BsPair {
  outLine: number;
  inLine: number;
  /** 주 단위, 양수 */
  amount: number;
  currency: string;
  dayGap: number;
  /** 이체·송금 같은 단서가 있음 → 기본으로 이체 처리 */
  hint: boolean;
  kind: BsTransferKind;
}

export interface BsFile {
  sheetName: string;
  rows: BsRow[];
  /** 내 계좌끼리 옮긴 돈으로 보이는 지출↔수입 쌍 */
  pairs: BsPair[];
  /** 은행 계좌의 카드 대금 출금이 지출로 적혀 있어 이체로 바꾼 행 수 */
  cardPaymentsFixed: number;
  methods: BsMethod[];
  categories: BsCategory[];
  period: { start: string; end: string } | null;
  /** 지출이 음수로 적힌 파일인지 */
  expenseNegative: boolean;
  errors: string[];
}

const COLS = {
  date: ['날짜', '일자', '거래일', '거래일자', '사용일', '이용일'],
  time: ['시간', '거래시간', '시각'],
  type: ['타입', '구분', '유형', '거래유형', '수입지출'],
  major: ['대분류', '카테고리', '분류'],
  minor: ['소분류', '세부분류', '하위분류'],
  desc: ['내용', '사용처', '가맹점', '거래처', '적요', '내역'],
  amount: ['금액', '거래금액', '사용금액'],
  currency: ['화폐', '통화', '통화코드'],
  method: ['결제수단', '자산', '계좌', '결제 수단', '수단'],
  memo: ['메모', '비고'],
} as const;
type ColName = keyof typeof COLS;

function findHeader(rows: string[][]): { index: number; cols: Record<ColName, number> } | null {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const h = (rows[i] ?? []).map((c) => normHeader(String(c ?? '')));
    const cols = Object.fromEntries(
      (Object.keys(COLS) as ColName[]).map((k) => [k, h.findIndex((c) => COLS[k].some((n) => c === normHeader(n)))]),
    ) as Record<ColName, number>;
    if (cols.date >= 0 && cols.amount >= 0 && cols.method >= 0 && (cols.type >= 0 || cols.major >= 0)) return { index: i, cols };
  }
  return null;
}

/** 시트 묶음에서 뱅크샐러드 가계부 내역 시트 찾기 */
export function findBanksaladSheet(sheets: Sheet[]): { sheet: Sheet; index: number; cols: Record<ColName, number> } | null {
  const ordered = [...sheets].sort((a, b) => Number(/가계부|내역/.test(b.name)) - Number(/가계부|내역/.test(a.name)));
  for (const sheet of ordered) {
    const h = findHeader(sheet.rows);
    if (h) return { sheet, ...h };
  }
  return null;
}

export const looksLikeBanksalad = (sheets: Sheet[]) => !!findBanksaladSheet(sheets);

const typeOf = (s: string): BsType | null => {
  if (/이체|transfer/i.test(s)) return 'transfer';
  if (/지출|출금|expense/i.test(s)) return 'expense';
  if (/수입|입금|income/i.test(s)) return 'income';
  return null;
};

export function guessAccountKind(method: string): AccountKind {
  if (/체크/.test(method)) return 'debit_card';
  if (/카드|card/i.test(method)) return 'credit_card';
  if (/현금|cash/i.test(method)) return 'cash';
  if (/증권|투자|cma|isa|연금/i.test(method)) return 'brokerage';
  if (/적금|예금|세이프박스|저축|파킹/i.test(method)) return 'savings';
  if (/대출|loan/i.test(method)) return 'loan';
  return 'checking';
}

// 뱅크샐러드 분류 → 이 앱의 기본 카테고리 (소분류 먼저)
const MINOR_MAP: [string, RegExp][] = [
  ['주유비', /주유|충전/],
  ['관리비', /관리비/],
  ['가스비', /가스/],
  ['전기비', /전기/],
  ['수도비', /수도/],
  ['렌트', /월세|렌트/],
  ['쇼핑', /쇼핑|의류|잡화|화장품/],
  ['통신비', /통신|휴대폰|핸드폰|^인터넷$|인터넷\s*요금|iptv|tv\s*요금/i],
  ['보험료', /보험/],
  ['항공', /항공/],
  ['숙박', /숙박|호텔|펜션/],
  ['수수료', /수수료|연회비/],
  ['외식/카페', /커피|카페|음료|베이커리|디저트|한식|중식|일식|양식|분식|패스트|배달|외식|술|주점|고기|치킨|피자/],
  ['식비', /장보기|마트|식재료|편의점|반찬/],
  ['급여', /급여|월급|상여|보너스/],
  ['이자·배당', /이자|배당/],
];
const MAJOR_MAP: [string, RegExp][] = [
  ['외식/카페', /카페|간식|술|유흥/],
  ['식비', /식비/],
  ['생활용품', /생활/],
  ['쇼핑', /쇼핑|패션|뷰티|미용/],
  ['교통', /교통|자동차/],
  ['의료', /의료|건강/],
  ['문화/여가', /문화|여가/],
  ['숙박', /여행|숙박/],
  ['교육', /교육|학습/],
  ['경조사', /경조|선물/],
  ['급여', /급여/],
  ['이자·배당', /금융수입/],
  ['부수입', /사업수입|부수입|용돈/],
];
const RECURRING_BY_DESC = new Set(['주유비', '가스비', '전기비', '수도비', '렌트', '관리비', '통신비', '보험료']);

/** 뱅크샐러드 분류 묶음의 기본 추천 */
export function suggestCategory(flow: 'expense' | 'income', major: string, minor: string): string {
  const fallback = flow === 'income' ? '기타수입' : '기타';
  const incomeCats = new Set(['급여', '이자·배당', '부수입', '기타수입']);
  const ok = (c: string) => (flow === 'income') === incomeCats.has(c);
  for (const [cat, re] of MINOR_MAP) if (minor && re.test(minor) && ok(cat)) return cat;
  for (const [cat, re] of MAJOR_MAP) if (major && re.test(major) && ok(cat)) return cat;
  return fallback;
}

/**
 * 행 하나의 카테고리: 공과금처럼 여러 고정비가 한 분류에 섞여 있으면 내용으로 나눈다 (도시가스 → 가스비)
 * 반환 null = 묶음 선택을 따름
 */
export function categoryFromDescription(r: Pick<BsRow, 'description' | 'type'>): string | null {
  if (r.type !== 'expense') return null;
  for (const [cat, re] of RULES) if (RECURRING_BY_DESC.has(cat) && re.test(r.description)) return cat;
  return null;
}

export function parseBanksalad(sheets: Sheet[]): BsFile {
  const found = findBanksaladSheet(sheets);
  if (!found) throw new Error('뱅크샐러드 가계부 내역 시트를 찾지 못했습니다. 뱅크샐러드 앱의 “데이터 내보내기”로 받은 엑셀 파일인지 확인해 주세요.');
  const { sheet, index, cols } = found;
  const cell = (row: string[], k: ColName) => (cols[k] >= 0 ? String(row[cols[k]] ?? '').trim() : '');
  const errors: string[] = [];

  type Raw = { line: number; row: string[]; type: BsType; amount: number; postedOn: string };
  const raws: Raw[] = [];
  for (let i = index + 1; i < sheet.rows.length; i++) {
    const row = sheet.rows[i] ?? [];
    if (!row.some((c) => String(c ?? '').trim())) continue;
    const postedOn = normalizeDate(cell(row, 'date'));
    const amount = parseAmount(cell(row, 'amount'));
    if (!postedOn || amount == null) {
      if (cell(row, 'date') || cell(row, 'amount')) errors.push(`${i + 1}행: 날짜나 금액을 읽지 못해 건너뜀`);
      continue;
    }
    if (amount === 0) continue;
    const type = typeOf(cell(row, 'type')) ?? (/이체/.test(cell(row, 'major')) ? 'transfer' : amount < 0 ? 'expense' : 'income');
    raws.push({ line: i + 1, row, type, amount, postedOn });
  }

  const expenses = raws.filter((r) => r.type === 'expense');
  const expenseNegative = expenses.filter((r) => r.amount < 0).length >= expenses.filter((r) => r.amount > 0).length;

  const rows: BsRow[] = raws.map(({ line, row, type, amount, postedOn }) => {
    const method = cell(row, 'method') || '(결제수단 없음)';
    const currency = (cell(row, 'currency') || 'KRW').toUpperCase();
    const description = cell(row, 'desc') || cell(row, 'minor') || cell(row, 'major') || '(내용 없음)';
    const major = cell(row, 'major');
    const minor = cell(row, 'minor');
    const abs = Math.abs(amount);
    let signed: number;
    let kind: BsRow['kind'] = 'normal';
    if (type === 'expense') {
      const isRefund = expenseNegative ? amount > 0 : amount < 0;
      signed = isRefund ? abs : -abs;
      if (isRefund) kind = 'refund';
    } else if (type === 'income') {
      signed = (expenseNegative ? amount < 0 : false) ? -abs : abs;
    } else {
      signed = amount; // 이체는 적힌 부호 그대로 (나간 돈 음수)
    }
    const transferKind: BsTransferKind | null =
      type !== 'transfer' ? null : CARD_PAYMENT.test(description) || /카드\s*대금|결제\s*대금/.test(`${minor} ${description}`) ? 'card_payment' : /환전|외화|송금/.test(`${minor} ${description}`) ? 'fx_exchange' : 'between_accounts';
    // 은행 계좌에서 카드 대금이 "지출"로 빠진 행: 카드 사용액과 두 번 세지 않도록 이체로
    const methodKind = guessAccountKind(method);
    const cardBill =
      type === 'expense' && kind === 'normal' && methodKind !== 'credit_card' && methodKind !== 'debit_card' && (CARD_PAYMENT.test(description) || /카드\s*대금|결제\s*대금/.test(minor));
    const finalType: BsType = cardBill ? 'transfer' : type;
    const flow = finalType === 'income' ? 'income' : 'expense';
    return {
      line,
      postedOn,
      time: cell(row, 'time'),
      type: finalType,
      amount: signed,
      currency,
      method,
      major,
      minor,
      description,
      memo: cell(row, 'memo'),
      kind,
      transferKind: cardBill ? 'card_payment' : transferKind,
      fixedAs: cardBill ? 'card_payment' : null,
      merchantKey: merchantKey(description),
      methodKey: `${method}|${currency}`,
      categoryKey: `${flow}|${major}/${minor}`,
    };
  });

  const methods = new Map<string, BsMethod>();
  const categories = new Map<string, BsCategory>();
  for (const r of rows) {
    let m = methods.get(r.methodKey);
    if (!m) {
      m = { key: r.methodKey, method: r.method, currency: r.currency, count: 0, transfers: 0, spend: 0, income: 0, start: r.postedOn, end: r.postedOn, kindGuess: guessAccountKind(r.method) };
      methods.set(r.methodKey, m);
    }
    m.count++;
    if (r.type === 'transfer') m.transfers++;
    else if (r.type === 'expense') m.spend += r.amount;
    else m.income += r.amount;
    if (r.postedOn < m.start) m.start = r.postedOn;
    if (r.postedOn > m.end) m.end = r.postedOn;
    if (r.type === 'transfer') continue;
    let c = categories.get(r.categoryKey);
    if (!c) {
      const flow = r.type === 'income' ? 'income' : 'expense';
      c = { key: r.categoryKey, flow, major: r.major, minor: r.minor, count: 0, total: 0, suggested: suggestCategory(flow, r.major, r.minor) };
      categories.set(r.categoryKey, c);
    }
    c.count++;
    c.total += r.amount;
  }
  const transfers = rows.filter((r) => r.type === 'transfer');
  if (transfers.length > 1 && transfers.every((r) => r.amount > 0)) {
    errors.push('이체 금액이 모두 양수라 나간 돈과 들어온 돈을 구분할 수 없습니다. 이체는 합계에서 빠지므로 지출·수입 합계에는 영향이 없습니다.');
  }
  const dates = rows.map((r) => r.postedOn).sort();
  return {
    sheetName: sheet.name,
    rows,
    pairs: findOwnTransfers(rows),
    cardPaymentsFixed: rows.filter((r) => r.fixedAs).length,
    methods: [...methods.values()].sort((a, b) => b.count - a.count),
    categories: [...categories.values()].sort((a, b) => b.count - a.count),
    period: dates.length ? { start: dates[0]!, end: dates[dates.length - 1]! } : null,
    expenseNegative,
    errors,
  };
}

const OWN_HINT = /이체|송금|본인|내\s*계좌|자동\s*이체|저축|적금|예금|세이프박스|모으기|파킹|충전|환전|입금|출금/;
const dayGap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

/**
 * 한 계좌의 출금(지출)과 다른 계좌의 입금(수입)이 같은 통화·같은 금액·하루 안이면 내 계좌 사이 이동 후보
 * 단서(이체·송금·저축 등, 받는 쪽이 카드·예적금·증권)가 있으면 hint
 */
export function findOwnTransfers(rows: BsRow[]): BsPair[] {
  const outs = rows.filter((r) => r.type === 'expense' && r.kind === 'normal' && r.amount < 0);
  const ins = rows.filter((r) => r.type === 'income' && r.amount > 0);
  const text = (r: BsRow) => `${r.major} ${r.minor} ${r.description} ${r.memo}`;
  const cands: BsPair[] = [];
  for (const o of outs) {
    for (const i of ins) {
      if (i.methodKey === o.methodKey || i.currency !== o.currency || -o.amount !== i.amount) continue;
      const gap = dayGap(o.postedOn, i.postedOn);
      if (gap > 1) continue;
      const inKind = guessAccountKind(i.method);
      const toCard = inKind === 'credit_card' || inKind === 'debit_card';
      const hint =
        OWN_HINT.test(text(o)) || OWN_HINT.test(text(i)) || TRANSFER_HINT.test(text(o)) || TRANSFER_HINT.test(text(i)) || toCard || ['savings', 'brokerage'].includes(inKind);
      cands.push({ outLine: o.line, inLine: i.line, amount: i.amount, currency: i.currency, dayGap: gap, hint, kind: toCard ? 'card_payment' : 'between_accounts' });
    }
  }
  cands.sort((a, b) => Number(b.hint) - Number(a.hint) || a.dayGap - b.dayGap);
  const used = new Set<number>();
  const out: BsPair[] = [];
  for (const c of cands) {
    if (used.has(c.outLine) || used.has(c.inLine)) continue;
    used.add(c.outLine);
    used.add(c.inLine);
    out.push(c);
  }
  return out.sort((a, b) => a.outLine - b.outLine);
}

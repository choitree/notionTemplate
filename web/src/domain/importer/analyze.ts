/**
 * 거래 내역 파일 분석 (계좌와 무관한 단계)
 *  - 미국 카드사(Amex, Chase, Capital One, Citi, Discover, Apple Card), 미국 은행(BofA, Wells Fargo…),
 *    국내 카드사·은행, 이 앱의 CSV를 자동 구분
 *  - 카드사마다 다른 금액 부호를 파일 내용으로 판별
 *  - 결과 금액은 주 단위, 나간 돈 음수 (데이터베이스와 같은 부호)
 */
import { findColumns, normalizeDate, parseAmount, parseForeign, type Columns } from './columns';
import { CARD_PAYMENT, DEPOSIT, PAYMENT, REFUND } from './categorize';
import { parseCSV } from './text';

export type FileFormat = 'ledger' | 'card' | 'bank';

export interface ParsedRow {
  line: number;
  postedOn: string;
  /** 주 단위, 나간 돈 음수 */
  amount: number;
  description: string;
  issuerCategory: string;
  /** 이 앱의 CSV에 적힌 카테고리·일정 이름 */
  ledgerCategory: string | null;
  ledgerEvent: string | null;
  tags: string[];
  kind: 'normal' | 'refund';
  /** card_payment = 카드 대금 납부(카드 파일) 또는 카드 대금 출금(은행 파일) → 이체 후보 */
  role: 'tx' | 'card_payment';
  /** 해외 결제의 현지 금액(청구서 통화) */
  foreign: { amount: number; currency: string | null } | null;
}

export interface FileAnalysis {
  format: FileFormat | null;
  formatLabel: string;
  /** 파일 금액이 어느 통화로 보이는지 (영문 헤더·미국식 날짜·$ → USD) */
  currencyGuess: 'USD' | 'KRW' | null;
  header: { row: number; headerless: boolean; columns: Partial<Record<keyof Columns, string>> } | null;
  rows: ParsedRow[];
  pending: number;
  errors: string[];
  period: { start: string; end: string } | null;
}

export const FORMAT_LABEL: Record<FileFormat, string> = { ledger: '가계부 CSV', card: '카드 이용내역', bank: '은행 거래내역' };
const MERCHANT_HEADERS = /가맹점|이용처|상호/;
const CHARGE_TYPE = /sale|purchase|debit|fee|interest|charge|installment|withdrawal|\batm\b|check|pos/i;

function findHeader(rows: string[][]): { index: number; col: Columns } | null {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const col = findColumns(rows[i]!);
    if (col.date >= 0 && (col.amount >= 0 || col.withdraw >= 0 || col.deposit >= 0)) return { index: i, col };
  }
  return null;
}

/** 헤더 없는 파일 (예: Wells Fargo: "날짜","금액","*","","설명") */
function guessHeaderless(rows: string[][]): { index: number; col: Columns } | null {
  const sample = rows.slice(0, 15).filter((r) => r.length >= 2);
  if (!sample.length) return null;
  const ok = sample.filter((r) => normalizeDate(r[0]) && parseAmount(r[1]) != null).length;
  if (ok < Math.max(1, Math.ceil(sample.length * 0.8))) return null;
  let memo = -1;
  let best = 0;
  const width = Math.max(...sample.map((r) => r.length));
  for (let c = 2; c < width; c++) {
    const avg = sample.reduce((a, r) => a + String(r[c] ?? '').length, 0) / sample.length;
    if (avg > best) {
      best = avg;
      memo = c;
    }
  }
  const col = findColumns([]);
  return { index: -1, col: { ...col, date: 0, amount: 1, memo } };
}

/** input: CSV 텍스트 또는 행 배열(엑셀) */
export function analyzeFile(input: string | unknown[][]): FileAnalysis {
  const rows = (Array.isArray(input) ? input.map((r) => (r ?? []).map((v) => (v == null ? '' : String(v)))) : parseCSV(input)).filter((r) =>
    r.some((v) => v.trim() !== ''),
  );
  const empty: FileAnalysis = { format: null, formatLabel: '', currencyGuess: null, header: null, rows: [], pending: 0, errors: [], period: null };
  if (!rows.length) return { ...empty, errors: ['빈 파일입니다.'] };
  const found = findHeader(rows) ?? guessHeaderless(rows);
  if (!found) {
    return {
      ...empty,
      errors: ['날짜와 금액 열을 찾지 못했습니다. 열 이름 행에 "Date / Transaction Date / 이용일자"와 "Amount / Debit / 이용금액" 같은 이름이 있어야 합니다.'],
    };
  }
  const { index, col } = found;
  const headerless = index < 0;
  const header = headerless ? [] : rows[index]!;
  const body = rows.slice(index + 1);
  const get = (r: string[], k: keyof Columns) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');

  const english = !headerless && /^[a-z]/i.test(String(header[col.date] ?? '').trim());
  const usDates = body.slice(0, 20).filter((r) => /^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(get(r, 'date'))).length;
  const dollars = body.slice(0, 20).some((r) => /\$/.test(get(r, 'amount') + get(r, 'withdraw') + get(r, 'deposit')));
  const us = english || headerless || usDates > 0 || dollars;

  let format: FileFormat | 'unknown';
  if (col.category >= 0) format = 'ledger';
  else if (us) format = col.balance >= 0 || headerless ? 'bank' : 'card';
  else if (col.withdraw >= 0 || col.deposit >= 0) format = 'bank';
  else if (MERCHANT_HEADERS.test(header[col.memo] ?? '') || /이용|승인|매출/.test((header[col.amount] ?? '') + (header[col.date] ?? ''))) format = 'card';
  else format = col.type >= 0 ? 'ledger' : 'unknown';

  // 금액 열 하나에 부호만 다른 경우: 어느 부호가 "나가는 돈"인지 판별
  const split = col.withdraw >= 0 || col.deposit >= 0;
  let outSign = 1; // 원래 금액 × outSign > 0 이면 나가는 돈
  // 국내 카드 명세서는 항상 이용 금액이 양수 (음수 = 취소·납부) → 부호 판별 생략
  if (!split && col.amount >= 0 && format !== 'ledger' && !(format === 'card' && !us)) {
    let pos = 0, neg = 0, tPos = 0, tNeg = 0;
    for (const r of body) {
      const a = parseAmount(get(r, 'amount'));
      if (!a) continue;
      const ty = get(r, 'type');
      if (ty && CHARGE_TYPE.test(ty) && !PAYMENT.test(ty)) a > 0 ? tPos++ : tNeg++;
      if (PAYMENT.test(get(r, 'memo')) || PAYMENT.test(ty)) continue;
      a > 0 ? pos++ : neg++;
    }
    if (tPos + tNeg > 0) outSign = tNeg > tPos ? -1 : 1;
    else if (format === 'unknown') {
      if (pos && neg) {
        format = 'bank';
        outSign = -1;
      } else format = 'ledger';
    } else if (pos !== neg) outSign = neg > pos ? -1 : 1;
    else outSign = format === 'bank' ? -1 : 1;
  }
  const fmt: FileFormat = format === 'unknown' ? 'ledger' : format;

  const out: ParsedRow[] = [];
  let pending = 0;
  const errors: string[] = [];
  body.forEach((r, i) => {
    const line = index + i + 2;
    const rawDate = get(r, 'date');
    const postedOn = normalizeDate(rawDate);
    if (!postedOn) {
      if (r.some((v) => v.trim()) && !/합계|소계|총|total|balance|beginning|ending|summary/i.test(r.join(' ')))
        errors.push(`${line}행: 날짜를 읽을 수 없습니다 (${rawDate.slice(0, 20) || '빈 칸'})`);
      return;
    }
    if (/pending/i.test(get(r, 'status'))) {
      pending++; // 승인 대기 건은 확정된 뒤 다시 나오므로 건너뜀
      return;
    }
    const description = get(r, 'memo');
    const typeRaw = get(r, 'type');
    const issuerCategory = get(r, 'issuerCategory');
    const base = {
      line,
      postedOn,
      description,
      issuerCategory,
      ledgerCategory: get(r, 'category') || null,
      ledgerEvent: get(r, 'event') || null,
      tags: get(r, 'tags') ? get(r, 'tags').split(/[;|#]/).map((s) => s.trim()).filter(Boolean) : [],
      foreign: col.foreignAmount >= 0 ? parseForeign(get(r, 'foreignAmount'), get(r, 'foreignCurrency')) : null,
    };

    // 이 앱의 CSV: 구분 열로 지출/수입. 지출 칸의 음수 = 취소·환불
    if (fmt === 'ledger') {
      const a = parseAmount(get(r, 'amount'));
      if (!a) {
        if (a == null && get(r, 'amount')) errors.push(`${line}행: 금액을 읽을 수 없습니다`);
        return;
      }
      const income = /수입|입금|income/i.test(typeRaw);
      const amount = income ? Math.abs(a) : -a;
      out.push({ ...base, amount, kind: !income && a < 0 ? 'refund' : 'normal', role: 'tx' });
      return;
    }

    // 나가는 돈 = 양수(flow)로 통일
    let flow: number;
    if (split) {
      const w = Math.abs(parseAmount(get(r, 'withdraw')) ?? 0);
      const dep = Math.abs(parseAmount(get(r, 'deposit')) ?? 0);
      flow = w && !dep ? w : dep && !w ? -dep : w - dep;
      if (!flow && col.amount >= 0) flow = (parseAmount(get(r, 'amount')) ?? 0) * outSign;
    } else {
      const a = parseAmount(get(r, 'amount'));
      if (a == null) {
        if (get(r, 'amount')) errors.push(`${line}행: 금액을 읽을 수 없습니다 (${get(r, 'amount').slice(0, 20)})`);
        return;
      }
      flow = a * outSign;
    }
    flow = Math.round(flow * 100) / 100;
    if (!flow) return;
    const amount = -flow;

    if (fmt === 'card') {
      const koreanCancel = !us && (REFUND.test(get(r, 'cancel')) || REFUND.test(typeRaw));
      if (koreanCancel) {
        out.push({ ...base, amount: Math.abs(flow), kind: 'refund', role: 'tx' });
        return;
      }
      if (flow > 0) {
        out.push({ ...base, amount, kind: 'normal', role: 'tx' });
        return;
      }
      if (DEPOSIT.test(description) || DEPOSIT.test(typeRaw)) {
        out.push({ ...base, amount, kind: 'normal', role: 'tx' }); // 입금 = 수입
        return;
      }
      const isPayment = (PAYMENT.test(typeRaw) || PAYMENT.test(description) || /payment/i.test(issuerCategory)) && !REFUND.test(`${typeRaw} ${description}`);
      out.push({ ...base, amount, kind: isPayment ? 'normal' : 'refund', role: isPayment ? 'card_payment' : 'tx' });
      return;
    }
    // 은행: 카드 대금 출금은 이체 후보
    const cardPay = flow > 0 && CARD_PAYMENT.test(description.trim());
    out.push({ ...base, amount, kind: 'normal', role: cardPay ? 'card_payment' : 'tx' });
  });

  const dates = out.map((t) => t.postedOn).sort();
  return {
    format: fmt,
    formatLabel: FORMAT_LABEL[fmt],
    currencyGuess: us ? 'USD' : fmt === 'ledger' ? null : 'KRW',
    header: {
      row: index + 1,
      headerless,
      columns: headerless
        ? { date: '1열', amount: '2열', memo: `${col.memo + 1}열` }
        : Object.fromEntries(Object.entries(col).filter(([, v]) => v >= 0).map(([k, v]) => [k, header[v] ?? ''])),
    },
    rows: out,
    pending,
    errors,
    period: dates.length ? { start: dates[0]!, end: dates[dates.length - 1]! } : null,
  };
}

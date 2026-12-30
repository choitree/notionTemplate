/** 공용 화면 조각 */
import { useEffect, type ReactNode } from 'react';
import { formatMoney, type CurrencyTotals } from '../domain/money';

export function Modal({ title, wide, onClose, children, footer }: { title: ReactNode; wide?: boolean; onClose(): void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="card-head">
          <h2 style={{ margin: 0 }}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>
        {children}
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** 통화별 금액을 나란히. 합치지 않는다 */
export function Totals({ totals, primary, sign = 'auto', empty = '–' }: { totals: CurrencyTotals; primary?: string; sign?: 'auto' | 'always' | 'never'; empty?: string }) {
  const entries = Object.entries(totals).filter(([, v]) => v !== 0);
  if (!entries.length) return <span className="muted">{empty}</span>;
  entries.sort(([a], [b]) => (a === primary ? -1 : b === primary ? 1 : a.localeCompare(b)));
  return (
    <>
      {entries.map(([c, v], i) => (
        <span key={c} className="num">
          {i > 0 && <span className="sep"> · </span>}
          {formatMoney(v, c, { sign })}
        </span>
      ))}
    </>
  );
}

const ymLabel = (ym: string) => `${ym.slice(0, 4)}년 ${Number(ym.slice(5, 7))}월`;
export const addMonths = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export const thisMonth = () => new Date().toISOString().slice(0, 7);
export const monthRange = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
};

export function MonthNav({ month, onChange }: { month: string; onChange(m: string): void }) {
  return (
    <div className="month-nav">
      <button className="icon-btn" onClick={() => onChange(addMonths(month, -1))} aria-label="이전 달">
        ‹
      </button>
      <div className="label">{ymLabel(month)}</div>
      <button className="icon-btn" onClick={() => onChange(addMonths(month, 1))} aria-label="다음 달">
        ›
      </button>
      <button className="btn small" onClick={() => onChange(thisMonth())}>
        이번 달
      </button>
    </div>
  );
}

export const KIND_LABEL: Record<string, string> = {
  credit_card: '신용카드',
  debit_card: '체크카드',
  checking: '입출금',
  savings: '예적금',
  cash: '현금',
  brokerage: '증권',
  loan: '대출',
};
export const COUNTRY_LABEL: Record<string, string> = { KR: '한국', US: '미국', JP: '일본' };
export const CURRENCIES = ['KRW', 'USD', 'JPY', 'EUR', 'CNY', 'CAD'];
export const TRANSFER_LABEL: Record<string, string> = {
  card_payment: '카드 대금',
  between_accounts: '계좌 이동',
  fx_exchange: '환전',
  owner_contribution: '사업에 넣음',
  owner_draw: '사업에서 뺌',
};

/** 통화별 월 지출 막대 (같은 축에 섞지 않고 통화마다 작은 그래프 하나) */
export function MonthlyBars({ months, series, currency, highlight }: { months: string[]; series: number[]; currency: string; highlight?: string }) {
  const W = 600;
  const H = 150;
  const max = Math.max(1, ...series);
  const bw = W / months.length;
  return (
    <figure className="chart" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H + 22}`} role="img" aria-label={`${currency} 월별 지출`} style={{ width: '100%', height: 'auto' }}>
        <line x1="0" x2={W} y1={H} y2={H} stroke="var(--axis)" />
        {series.map((v, i) => {
          const h = (v / max) * (H - 8);
          const m = months[i]!;
          return (
            <g key={m}>
              <rect x={i * bw + bw * 0.18} y={H - h} width={bw * 0.64} height={Math.max(h, v > 0 ? 1 : 0)} rx="3" fill={m === highlight ? 'var(--series-1)' : 'color-mix(in srgb, var(--series-1) 45%, transparent)'}>
                <title>{`${ymLabel(m)}: ${formatMoney(v, currency)}`}</title>
              </rect>
              {(i % 2 === months.length % 2 || m === highlight) && (
                <text x={i * bw + bw / 2} y={H + 15} textAnchor="middle">
                  {Number(m.slice(5, 7))}월
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

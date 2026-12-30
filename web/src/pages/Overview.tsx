import { go, useApp, useLoad, useRoute } from '../app/state';
import { addMonths, MonthlyBars, MonthNav, thisMonth, Totals } from '../components/ui';
import type { Category, MonthlyRow } from '../data/types';
import { analyzeRecurring, seriesByCategory, STATUS_LABEL, type RecurringResult } from '../domain/analytics';
import { formatMoney, type CurrencyTotals } from '../domain/money';

export function OverviewPage() {
  const { repo, workspace } = useApp();
  const ws = workspace!;
  const { params } = useRoute();
  const month = params.get('month') ?? thisMonth();
  const first = `${addMonths(month, -35)}-01`;
  const [categories] = useLoad(() => repo.listCategories(ws.id), [ws.id], [] as Category[]);
  const [rows, loading] = useLoad(() => repo.monthlyTotals(ws.id, first, `${month}-01`), [ws.id, first, month], [] as MonthlyRow[]);
  const [accounts] = useLoad(() => repo.listAccounts(ws.id), [ws.id], []);
  const cat = new Map(categories.map((c) => [c.id, c]));
  const flowOf = (r: MonthlyRow): 'expense' | 'income' => (r.category_id ? (cat.get(r.category_id)?.flow ?? 'expense') : r.amount_minor < 0 ? 'expense' : 'income');

  // 이번 달: 실제 지출 통화별
  const thisRows = rows.filter((r) => r.month === `${month}-01`);
  const spend: CurrencyTotals = {};
  const income: CurrencyTotals = {};
  for (const r of thisRows) {
    const b = flowOf(r) === 'income' ? income : spend;
    b[r.currency] = (b[r.currency] ?? 0) + r.amount_minor;
  }
  const net: CurrencyTotals = {};
  for (const [c, v] of [...Object.entries(spend), ...Object.entries(income)]) net[c] = (net[c] ?? 0) + v;

  // 카테고리 × 통화 (지출)
  const currencies = [...new Set(thisRows.map((r) => r.currency))].sort((a, b) => (a === ws.base_currency ? -1 : b === ws.base_currency ? 1 : a.localeCompare(b)));
  const byCat = new Map<string, CurrencyTotals>();
  for (const r of thisRows) {
    if (flowOf(r) !== 'expense') continue;
    const k = r.category_id ?? '-';
    const t = byCat.get(k) ?? {};
    t[r.currency] = (t[r.currency] ?? 0) + r.amount_minor;
    byCat.set(k, t);
  }
  const catRows = [...byCat.entries()].sort((a, b) => Object.values(a[1]).reduce((x, y) => x + y, 0) - Object.values(b[1]).reduce((x, y) => x + y, 0));

  // 최근 12개월 지출, 통화마다 따로
  const months = Array.from({ length: 12 }, (_, i) => addMonths(month, i - 11));
  const allCurrencies = [...new Set(rows.map((r) => r.currency))];
  const series = new Map(
    allCurrencies.map((c) => [
      c,
      months.map((m) => -rows.filter((r) => r.currency === c && r.month === `${m}-01` && flowOf(r) === 'expense').reduce((x, r) => x + r.amount_minor, 0)),
    ]),
  );

  // 고정비 판정 (청구서 통화별), 이번 달과 지난달
  const recurring = new Set(categories.filter((c) => c.is_recurring).map((c) => c.id));
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const prev = addMonths(month, -1);
  const checks: (RecurringResult & { name: string; currency: string })[] = [];
  for (const s of seriesByCategory(rows.filter((r) => r.category_id && recurring.has(r.category_id))).values()) {
    for (const [yy, mm] of [
      [y, m],
      [Number(prev.slice(0, 4)), Number(prev.slice(5, 7))],
    ] as const) {
      const r = analyzeRecurring(s.spend, s.trip, yy, mm, ws.settings);
      if (r.status === 'alert' || r.status === 'warn' || r.status === 'event') checks.push({ ...r, name: cat.get(s.categoryId!)?.name ?? '', currency: s.currency });
    }
  }
  const order = { alert: 0, warn: 1, event: 2 } as Record<string, number>;
  checks.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));

  return (
    <>
      <div className="page-head">
        <MonthNav month={month} onChange={(mo) => go('overview', { month: mo })} />
        <div className="sub">{ws.name} · 통화별로 나란히, 환산하지 않음</div>
      </div>
      {!accounts.length && !loading && (
        <div className="card empty">
          처음이신가요? <a href="#/accounts">계좌를 추가</a>하고 카드사·은행 파일을 <a href="#/import">가져오면</a> 여기에 월별 지출이 나타납니다.
        </div>
      )}
      <div className="grid grid-3">
        <div className="card stat">
          <div className="label">지출</div>
          <div className="value">
            <Totals totals={spend} primary={ws.base_currency} empty="0" />
          </div>
          <div className="delta">이체 제외 · 환불 차감</div>
        </div>
        <div className="card stat">
          <div className="label">수입</div>
          <div className="value" style={{ color: 'var(--income)' }}>
            <Totals totals={income} primary={ws.base_currency} empty="0" />
          </div>
        </div>
        <div className="card stat">
          <div className="label">순 변동</div>
          <div className="value">
            <Totals totals={net} primary={ws.base_currency} sign="always" empty="0" />
          </div>
        </div>
      </div>

      <div className="grid grid-2 mt">
        <div className="card">
          <h2>카테고리별 지출</h2>
          <p className="hint">통화마다 따로 합계</p>
          {!catRows.length ? (
            <div className="empty">이 달의 지출이 없습니다.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>카테고리</th>
                    {currencies.map((c) => (
                      <th key={c} className="r">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {catRows.map(([id, t]) => (
                    <tr key={id}>
                      <td>
                        <span className="dot" style={{ background: cat.get(id)?.color ?? 'var(--axis)', marginRight: 6 }} />
                        {cat.get(id)?.name ?? '미분류'}
                      </td>
                      {currencies.map((c) => (
                        <td key={c} className="r">
                          {t[c] ? formatMoney(-t[c], c) : ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="card">
          <h2>고정비 점검</h2>
          <p className="hint">청구서 통화로 예년 같은 달과 비교 (환율 변동 제외)</p>
          {!checks.length ? (
            <div className="empty">{rows.length ? '최근 두 달 고정비는 정상 범위입니다.' : '비교할 데이터가 없습니다.'}</div>
          ) : (
            checks.slice(0, 6).map((r, i) => (
              <div key={i} style={{ padding: '8px 0', borderBottom: '1px solid var(--grid)' }}>
                <span className={`badge ${r.status === 'alert' ? 'alert' : r.status === 'warn' ? 'warn' : 'accent'}`}>{STATUS_LABEL[r.status]}</span>{' '}
                <b>
                  {r.month}월 {r.name}
                </b>{' '}
                <span className="num">{formatMoney(r.actual, r.currency)}</span>{' '}
                <span className="muted small">
                  예상 {formatMoney(Math.round(r.reference ?? 0), r.currency)}
                  {r.diff != null && `, ${r.diff >= 0 ? '+' : ''}${Math.round(r.diff * 100)}%`}
                </span>
                {r.status === 'event' && <div className="small muted">여행 중 지출 {formatMoney(r.tripAmount, r.currency)} 포함, 빼면 정상 범위</div>}
                {r.seasonalIndex != null && r.seasonalIndex <= 0.8 && r.status !== 'event' && <div className="small muted">예년엔 지출이 적던 달 — 상승 시점이 이릅니다</div>}
              </div>
            ))
          )}
        </div>
      </div>

      <div className="card mt">
        <h2>최근 12개월 지출</h2>
        <p className="hint">통화마다 따로 그립니다</p>
        {!allCurrencies.length ? (
          <div className="empty">데이터가 없습니다.</div>
        ) : (
          <div className="grid grid-2">
            {allCurrencies.map((c) => (
              <div key={c}>
                <div className="small ink2" style={{ marginBottom: 4 }}>
                  {c} · 12개월 합계 {formatMoney((series.get(c) ?? []).reduce((x, v) => x + v, 0), c)}
                </div>
                <MonthlyBars months={months} series={series.get(c) ?? []} currency={c} highlight={month} />
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

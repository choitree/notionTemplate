import { useMemo, useState, type FormEvent } from 'react';
import { go, useApp, useLoad, useRoute } from '../app/state';
import { Modal, MonthNav, monthRange, thisMonth, Totals, TRANSFER_LABEL } from '../components/ui';
import type { Account, Activity, Category, Transaction } from '../data/types';
import { merchantKey } from '../domain/importer/categorize';
import { formatMoney, parseMoneyInput, toMajor, type CurrencyTotals } from '../domain/money';

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const weekday = (d: string) => WEEK[new Date(`${d}T00:00:00`).getDay()];

export function TransactionsPage() {
  const { repo, workspace } = useApp();
  const ws = workspace!;
  const { params } = useRoute();
  const month = params.get('month') ?? thisMonth();
  const accountFilter = params.get('account') ?? '';
  const [categoryFilter, setCategoryFilter] = useState('');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<Transaction | 'new' | null>(null);
  const setParam = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    go('transactions', Object.fromEntries(p));
  };

  const { from, to } = monthRange(month);
  const [accounts] = useLoad(() => repo.listAccounts(ws.id), [ws.id], [] as Account[]);
  const [categories] = useLoad(() => repo.listCategories(ws.id), [ws.id], [] as Category[]);
  const [activities] = useLoad(() => repo.listActivities(ws.id), [ws.id], [] as Activity[]);
  const [txs, loading] = useLoad(() => repo.listTransactions(ws.id, { from, to, accountId: accountFilter || undefined }), [ws.id, from, to, accountFilter], [] as Transaction[]);
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const cat = new Map(categories.map((c) => [c.id, c]));
  const act = new Map(activities.map((a) => [a.id, a]));

  const shown = useMemo(() => {
    const q = text.trim().toLowerCase();
    return txs.filter(
      (t) =>
        (!categoryFilter || t.allocations.some((a) => (categoryFilter === '-' ? !a.category_id : a.category_id === categoryFilter))) &&
        (!q || `${t.description} ${t.memo ?? ''} ${t.tags.join(' ')}`.toLowerCase().includes(q)),
    );
  }, [txs, categoryFilter, text]);

  // 통화별 합계 (이체 제외). 지출 = 나간 돈 + 환불, 수입 = 들어온 돈
  const spend: CurrencyTotals = {};
  const income: CurrencyTotals = {};
  let transferCount = 0;
  for (const t of shown) {
    if (t.kind === 'transfer') {
      transferCount++;
      continue;
    }
    for (const a of t.allocations) {
      if (categoryFilter && categoryFilter !== '-' && a.category_id !== categoryFilter) continue;
      const flow = a.category_id ? cat.get(a.category_id)?.flow : t.amount_minor < 0 || t.kind === 'refund' ? 'expense' : 'income';
      const bucket = flow === 'income' ? income : spend;
      bucket[t.currency] = (bucket[t.currency] ?? 0) + a.amount_minor;
    }
  }

  const byDate = new Map<string, Transaction[]>();
  for (const t of shown) byDate.set(t.posted_on, [...(byDate.get(t.posted_on) ?? []), t]);

  return (
    <>
      <div className="page-head">
        <MonthNav month={month} onChange={(m) => setParam('month', m)} />
        <button className="btn primary" onClick={() => setEditing('new')} disabled={!accounts.length}>
          + 거래 추가
        </button>
      </div>
      <div className="grid grid-3">
        <div className="card stat">
          <div className="label">지출</div>
          <div className="value">
            <Totals totals={spend} primary={ws.base_currency} />
          </div>
          <div className="delta">통화별로 따로 더함 · 환불 차감</div>
        </div>
        <div className="card stat">
          <div className="label">수입</div>
          <div className="value" style={{ color: 'var(--income)' }}>
            <Totals totals={income} primary={ws.base_currency} />
          </div>
        </div>
        <div className="card stat">
          <div className="label">거래</div>
          <div className="value">{shown.length}건</div>
          <div className="delta">이체 {transferCount}건은 합계에서 제외</div>
        </div>
      </div>
      <div className="card mt">
        <div className="card-head">
          <h2>
            내역 {loading && <span className="muted small">불러오는 중…</span>}
          </h2>
          <div className="row">
            <select aria-label="계좌" value={accountFilter} onChange={(e) => setParam('account', e.target.value)}>
              <option value="">모든 계좌</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency})
                </option>
              ))}
            </select>
            <select aria-label="카테고리" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="">모든 카테고리</option>
              <option value="-">미분류</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <input type="search" placeholder="내용 검색" value={text} onChange={(e) => setText(e.target.value)} style={{ width: 150 }} />
          </div>
        </div>
        {!shown.length && !loading && (
          <div className="empty">
            {accounts.length ? (
              <>
                이 달의 거래가 없습니다. <a href="#/import">파일 가져오기</a>
              </>
            ) : (
              <>
                먼저 <a href="#/accounts">계좌를 추가</a>하세요.
              </>
            )}
          </div>
        )}
        {[...byDate.entries()].map(([date, list]) => (
          <div key={date} className="tx-day">
            <div className="tx-day-head">
              <span>
                {Number(date.slice(8))}일 ({weekday(date)})
              </span>
            </div>
            {list.map((t) => {
              const a = acc.get(t.account_id);
              const firstCat = t.allocations[0]?.category_id ? cat.get(t.allocations[0].category_id) : undefined;
              const activity = t.allocations.map((x) => (x.activity_id ? act.get(x.activity_id) : undefined)).find(Boolean);
              const isIn = t.amount_minor > 0;
              return (
                <div key={t.id} className="tx" onClick={() => setEditing(t)}>
                  <span className="dot" style={{ background: firstCat?.color ?? 'var(--axis)' }} />
                  <span className="cat">
                    {t.kind === 'transfer' ? TRANSFER_LABEL[t.transfer?.kind ?? ''] ?? '이체' : t.allocations.length > 1 ? `${firstCat?.name ?? '미분류'} 외 ${t.allocations.length - 1}` : (firstCat?.name ?? '미분류')}
                  </span>
                  <span className="memo">
                    <span className="txt">{t.description}</span>
                    {t.kind === 'refund' && <span className="badge">환불</span>}
                    {t.kind === 'transfer' && <span className="badge">{t.transfer?.partner_id ? '이체' : '이체(상대 없음)'}</span>}
                    {activity && <span className="badge accent">{activity.kind === 'trip' ? '✈ ' : ''}{activity.title}</span>}
                    {!accountFilter && <span className="muted small">{a?.name}</span>}
                  </span>
                  <span className={`amt ${t.kind === 'transfer' ? 'xfer' : isIn ? 'in' : ''}`}>
                    {formatMoney(t.amount_minor, t.currency, { sign: 'always' })}
                    {t.original_currency && t.original_amount_minor != null && <span className="orig">청구 {formatMoney(t.original_amount_minor, t.original_currency)}</span>}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {editing && (
        <TxModal
          tx={editing === 'new' ? null : editing}
          accounts={accounts}
          categories={categories}
          activities={activities}
          defaultAccount={accountFilter || accounts[0]?.id || ''}
          defaultDate={month === thisMonth() ? new Date().toISOString().slice(0, 10) : from}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

interface Split {
  amount: string;
  category_id: string;
  activity_id: string;
}

function TxModal({
  tx,
  accounts,
  categories,
  activities,
  defaultAccount,
  defaultDate,
  onClose,
}: {
  tx: Transaction | null;
  accounts: Account[];
  categories: Category[];
  activities: Activity[];
  defaultAccount: string;
  defaultDate: string;
  onClose(): void;
}) {
  const { repo, error, toast, bump } = useApp();
  const [accountId, setAccountId] = useState(tx?.account_id ?? defaultAccount);
  const account = accounts.find((a) => a.id === accountId);
  const cur = account?.currency ?? 'KRW';
  const [direction, setDirection] = useState<'out' | 'in'>(tx && tx.amount_minor > 0 ? 'in' : 'out');
  const [date, setDate] = useState(tx?.posted_on ?? defaultDate);
  const [amount, setAmount] = useState(tx ? String(toMajor(Math.abs(tx.amount_minor), tx.currency)) : '');
  const [description, setDescription] = useState(tx?.description ?? '');
  const [memo, setMemo] = useState(tx?.memo ?? '');
  const [refund, setRefund] = useState(tx?.kind === 'refund');
  const [splits, setSplits] = useState<Split[]>(
    tx?.allocations.length
      ? tx.allocations.map((a) => ({ amount: String(toMajor(Math.abs(a.amount_minor), tx.currency)), category_id: a.category_id ?? '', activity_id: a.activity_id ?? '' }))
      : [{ amount: '', category_id: '', activity_id: '' }],
  );
  const [busy, setBusy] = useState(false);
  const isTransfer = tx?.kind === 'transfer';
  const flow = direction === 'out' || refund ? 'expense' : 'income';
  const sign = direction === 'out' ? -1 : 1;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const total = parseMoneyInput(amount, cur);
    if (!total) return error('금액을 입력하세요.');
    const allocs =
      splits.length > 1
        ? splits.map((s) => ({ amount_minor: sign * (parseMoneyInput(s.amount, cur) ?? 0), category_id: s.category_id || null, activity_id: s.activity_id || null }))
        : undefined;
    if (allocs && allocs.reduce((x, a) => x + a.amount_minor, 0) !== sign * Math.abs(total)) return error('나눈 금액의 합이 거래 금액과 같아야 합니다.');
    setBusy(true);
    try {
      await repo.saveTransaction(
        {
          id: tx?.id,
          account_id: accountId,
          posted_on: date,
          amount_minor: sign * Math.abs(total),
          original_amount_minor: tx?.original_amount_minor ?? null,
          original_currency: tx?.original_currency ?? null,
          description: description.trim() || '(내용 없음)',
          merchant_key: merchantKey(description),
          kind: refund && direction === 'in' ? 'refund' : 'normal',
          tags: tx?.tags ?? [],
          memo: memo.trim() || null,
          category_id: splits[0]?.category_id || null,
          activity_id: splits[0]?.activity_id || null,
        },
        allocs,
      );
      toast(tx ? '저장했습니다.' : '추가했습니다.');
      bump();
      onClose();
    } catch (err) {
      error(err);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!tx || !confirm('이 거래를 지울까요?')) return;
    try {
      await repo.deleteTransaction(tx.id);
      bump();
      onClose();
    } catch (err) {
      error(err);
    }
  };
  const unlink = async () => {
    if (!tx?.transfer) return;
    try {
      await repo.unlinkTransfer(tx.transfer.id);
      toast('이체를 풀었습니다. 이제 지출·수입으로 집계됩니다.');
      bump();
      onClose();
    } catch (err) {
      error(err);
    }
  };

  const markTransfer = async () => {
    if (!tx) return;
    try {
      await repo.linkTransfer(tx.id, null, 'between_accounts');
      toast('이체로 표시했습니다. 지출·수입 합계에서 빠지고, 상대 계좌의 거래를 가져오면 짝을 찾아 줍니다.');
      bump();
      onClose();
    } catch (err) {
      error(err);
    }
  };

  if (isTransfer) {
    return (
      <Modal title="이체" onClose={onClose}>
        <p>
          <b>{tx.description}</b>
          <br />
          {tx.posted_on} · {formatMoney(tx.amount_minor, tx.currency, { sign: 'always' })} · {TRANSFER_LABEL[tx.transfer?.kind ?? ''] ?? '이체'}
        </p>
        <p className="small muted">
          {tx.transfer?.partner_id ? '다른 계좌의 거래와 짝을 이룬 이체입니다.' : '상대 계좌의 거래를 아직 가져오지 않은 이체입니다. 상대 쪽 파일을 가져오면 짝을 찾아 줍니다.'} 이체는 지출·수입 합계에 들어가지
          않습니다.
          {tx.transfer?.fx_rate != null && ` 적용 환율: ${tx.transfer.fx_rate}`}
        </p>
        <div className="modal-foot">
          <button className="btn danger" onClick={remove}>
            삭제
          </button>
          <button className="btn" onClick={unlink}>
            이체 풀기 (지출·수입으로)
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={tx ? '거래 수정' : '거래 추가'} onClose={onClose}>
      <form className="form" onSubmit={submit} id="tx-form">
        <div className="seg">
          <button type="button" className={direction === 'out' ? 'on' : ''} onClick={() => setDirection('out')}>
            나간 돈
          </button>
          <button type="button" className={direction === 'in' ? 'on' : ''} onClick={() => setDirection('in')}>
            들어온 돈
          </button>
        </div>
        <div className="two">
          <label className="field">
            계좌
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            날짜
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        <div className="two">
          <label className="field">
            금액 ({cur})
            <input type="text" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={cur === 'KRW' ? '0' : '0.00'} />
          </label>
          <label className="field">
            내용
            <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="가맹점·사용처" />
          </label>
        </div>
        {direction === 'in' && (
          <label className="row small" style={{ gap: 6 }}>
            <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} /> 환불·취소 (지출에서 차감)
          </label>
        )}
        {tx?.original_currency && tx.original_amount_minor != null && (
          <p className="small muted" style={{ margin: 0 }}>
            청구서 금액: {formatMoney(tx.original_amount_minor, tx.original_currency)} (3개년 판정은 이 금액으로 비교)
          </p>
        )}
        {splits.map((s, i) => (
          <div key={i} className="two" style={{ gridTemplateColumns: splits.length > 1 ? '1fr 1fr 110px' : '1fr 1fr' }}>
            <label className="field">
              {i === 0 ? '카테고리' : `카테고리 ${i + 1}`}
              <select value={s.category_id} onChange={(e) => setSplits(splits.map((x, j) => (j === i ? { ...x, category_id: e.target.value } : x)))}>
                <option value="">미분류</option>
                {categories
                  .filter((c) => c.flow === flow)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              활동 (여행·프로젝트)
              <select value={s.activity_id} onChange={(e) => setSplits(splits.map((x, j) => (j === i ? { ...x, activity_id: e.target.value } : x)))}>
                <option value="">없음</option>
                {activities.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.kind === 'trip' ? '✈ ' : ''}
                    {a.title}
                  </option>
                ))}
              </select>
            </label>
            {splits.length > 1 && (
              <label className="field">
                금액
                <input type="text" inputMode="decimal" value={s.amount} onChange={(e) => setSplits(splits.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
              </label>
            )}
          </div>
        ))}
        <div className="row small">
          <button type="button" className="btn small" onClick={() => setSplits([...splits, { amount: '', category_id: '', activity_id: '' }])}>
            + 나눠서 배분
          </button>
          {splits.length > 1 && (
            <button type="button" className="btn small" onClick={() => setSplits(splits.slice(0, -1))}>
              마지막 줄 빼기
            </button>
          )}
        </div>
        <label className="field">
          메모
          <input type="text" value={memo} onChange={(e) => setMemo(e.target.value)} />
        </label>
      </form>
      <div className="modal-foot">
        <div className="row">
          {tx && (
            <button className="btn danger" onClick={remove}>
              삭제
            </button>
          )}
          {tx && (
            <button className="btn" onClick={markTransfer} title="내 다른 계좌로 옮긴 돈이면 지출·수입 합계에서 뺍니다">
              내 계좌 이체로 표시
            </button>
          )}
        </div>
        <div className="row">
          <button className="btn" onClick={onClose}>
            취소
          </button>
          <button className="btn primary" form="tx-form" disabled={busy}>
            저장
          </button>
        </div>
      </div>
    </Modal>
  );
}

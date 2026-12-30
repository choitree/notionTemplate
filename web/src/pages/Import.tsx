import { useMemo, useState } from 'react';
import { go, useApp, useLoad, useRoute } from '../app/state';
import { Totals, TRANSFER_LABEL } from '../components/ui';
import type { Account, Activity, ImportRecord } from '../data/types';
import { analyzeFile } from '../domain/importer/analyze';
import { looksLikeBanksalad } from '../domain/importer/banksalad';
import { PasswordRequiredError, WrongPasswordError } from '../domain/importer/officeCrypto';
import { readFileBytes } from '../domain/importer/xlsx';
import { formatMoney, type CurrencyTotals } from '../domain/money';
import { executeImport, planImport, rowsToCommit, type ImportChoices, type ImportPlan } from '../services/imports';
import { BanksaladImport } from './ImportBanksalad';

const SOURCE_LABEL: Record<string, string> = { 'rule-user': '내가 고른 분류', 'rule-learned': '전에 쓴 분류', merchant: '가맹점 이름', issuer: '카드사 분류', none: '미분류' };

export function ImportPage() {
  const { repo, workspace, error, toast, bump } = useApp();
  const ws = workspace!;
  const { params } = useRoute();
  const source = params.get('source') === 'banksalad' ? 'banksalad' : 'files';
  const [accounts] = useLoad(() => repo.listAccounts(ws.id), [ws.id], [] as Account[]);
  const [activities] = useLoad(() => repo.listActivities(ws.id), [ws.id], [] as Activity[]);
  const [imports, , reloadImports] = useLoad(() => repo.listImports(ws.id), [ws.id], [] as ImportRecord[]);
  const [accountId, setAccountId] = useState(params.get('account') ?? '');
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [choices, setChoices] = useState<ImportChoices>({ categoryByGroup: {}, acceptMatches: [] });
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [password, setPassword] = useState('');
  const account = accounts.find((a) => a.id === accountId) ?? null;

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    await openFile(file.name, new Uint8Array(await file.arrayBuffer()));
  };

  const openFile = async (name: string, bytes: Uint8Array, pw?: string) => {
    if (!account) return;
    setBusy(true);
    setPlan(null);
    try {
      let read;
      try {
        read = readFileBytes(bytes, { password: pw });
      } catch (e) {
        if (e instanceof PasswordRequiredError) {
          setLocked({ name, bytes });
          return;
        }
        throw e instanceof WrongPasswordError ? new Error('파일 암호가 맞지 않습니다.') : e;
      }
      setLocked(null);
      setPassword('');
      if (read.sheets && looksLikeBanksalad(read.sheets)) {
        throw new Error('뱅크샐러드에서 내보낸 파일입니다. 위의 “뱅크샐러드” 탭에서 올리면 결제수단별로 나눠 가져옵니다.');
      }
      const analysis = analyzeFile(read.rows ?? read.text ?? '');
      const p = await planImport(repo, account, name, analysis);
      setPlan(p);
      setChoices({
        categoryByGroup: {},
        acceptMatches: p.matches.map((m, i) => (m.confidence === 'high' ? i : -1)).filter((i) => i >= 0),
        cardPaymentsAsTransfers: true,
        linkTrips: true,
        activities,
      });
    } catch (e) {
      error(e);
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const r = await executeImport(repo, plan, { ...choices, activities });
      toast(`${r.committed}건을 가져왔습니다${r.linked ? ` · 이체 ${r.linked}건 연결` : ''}${r.learnedRules ? ` · 분류 ${r.learnedRules}개 기억` : ''}.`);
      bump();
      reloadImports();
      const end = plan.analysis.period?.end;
      setPlan(null);
      go('transactions', { account: plan.account.id, ...(end ? { month: end.slice(0, 7) } : {}) });
    } catch (e) {
      error(e);
    } finally {
      setBusy(false);
    }
  };

  const revert = async (imp: ImportRecord) => {
    if (!confirm(`“${imp.file_name}”으로 가져온 거래를 모두 지울까요?`)) return;
    try {
      const n = await repo.revertImport(imp.id);
      toast(`${n}건을 되돌렸습니다.`);
      bump();
      reloadImports();
    } catch (e) {
      error(e);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>거래 내역 가져오기</h1>
          <div className="sub">{source === 'banksalad' ? '뱅크샐러드가 모아 둔 여러 은행·카드 내역을 한 번에 가져옵니다' : '카드사·은행에서 받은 CSV·엑셀(.xlsx) 파일을 계좌별로 가져옵니다'}</div>
        </div>
        <div className="seg" role="tablist" aria-label="가져올 파일 종류">
          <button role="tab" aria-selected={source === 'files'} className={source === 'files' ? 'on' : ''} onClick={() => go('import')}>
            카드사·은행 파일
          </button>
          <button role="tab" aria-selected={source === 'banksalad'} className={source === 'banksalad' ? 'on' : ''} onClick={() => go('import', { source: 'banksalad' })}>
            뱅크샐러드
          </button>
        </div>
      </div>
      {source === 'banksalad' ? (
        <BanksaladImport onDone={reloadImports} />
      ) : (
      <>
      <div className="card">
        <div className="form">
          <div className="two">
            <label className="field">
              어느 계좌의 파일인가요?
              <select
                value={accountId}
                onChange={(e) => {
                  setAccountId(e.target.value);
                  setPlan(null);
                }}
              >
                <option value="">계좌 선택…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency}){a.last4 ? ` ··${a.last4}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              파일
              <input type="file" accept=".csv,.tsv,.txt,.xlsx,.xls" disabled={!account || busy} onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
          </div>
          {locked && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                openFile(locked.name, locked.bytes, password);
              }}
            >
              <label className="field" style={{ flex: 1 }}>
                암호가 걸린 엑셀 파일입니다. 파일 암호
                <input type="password" autoComplete="off" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <button className="btn primary" disabled={!password || busy} style={{ alignSelf: 'flex-end' }}>
                열기
              </button>
            </form>
          )}
          {!accounts.length && (
            <div className="notice">
              먼저 <a href="#/accounts">계좌를 추가</a>하세요.
            </div>
          )}
          <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
            <li>American Express · Chase · Capital One · Citi · Discover · Apple Card · Bank of America · Wells Fargo, 국내 카드사·은행 파일</li>
            <li>카드 대금 납부·카드 대금 출금은 이체로 저장되어 지출·수입 합계에서 빠집니다</li>
            <li>이미 가져온 거래는 중복으로 건너뜁니다. 잘못 가져왔으면 아래 기록에서 통째로 되돌릴 수 있습니다</li>
          </ul>
        </div>
      </div>

      {busy && !plan && <div className="card mt empty">파일을 읽는 중…</div>}
      {plan && <Preview plan={plan} choices={choices} setChoices={setChoices} onCommit={commit} onCancel={() => setPlan(null)} busy={busy} />}
      </>
      )}

      <div className="card mt">
        <h2>가져오기 기록</h2>
        {!imports.length ? (
          <div className="empty">아직 가져온 파일이 없습니다.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>날짜</th>
                  <th>파일</th>
                  <th>계좌</th>
                  <th className="r">거래</th>
                  <th>상태</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {imports.map((i) => (
                  <tr key={i.id}>
                    <td>{i.created_at.slice(0, 10)}</td>
                    <td className="wrap">{i.file_name}</td>
                    <td>{accounts.find((a) => a.id === i.account_id)?.name ?? '–'}</td>
                    <td className="r">{String(i.stats.committed ?? '–')}</td>
                    <td>{i.status === 'reverted' ? <span className="badge">되돌림</span> : <span className="badge good">반영됨</span>}</td>
                    <td className="r">
                      {i.status === 'committed' && (
                        <button className="btn small danger" onClick={() => revert(i)}>
                          되돌리기
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function Preview({
  plan,
  choices,
  setChoices,
  onCommit,
  onCancel,
  busy,
}: {
  plan: ImportPlan;
  choices: ImportChoices;
  setChoices(c: ImportChoices): void;
  onCommit(): void;
  onCancel(): void;
  busy: boolean;
}) {
  const { account, analysis, prepared, matches, categories } = plan;
  const cur = account.currency;
  const { rows } = useMemo(() => rowsToCommit(plan, choices), [plan, choices]);
  const spend: CurrencyTotals = {};
  const income: CurrencyTotals = {};
  let transfers = 0;
  for (const r of rows) {
    if (r.transfer_kind) transfers++;
    else if (r.amount_minor < 0 || r.kind === 'refund') spend[cur] = (spend[cur] ?? 0) + r.amount_minor;
    else income[cur] = (income[cur] ?? 0) + r.amount_minor;
  }
  const dup = prepared.rows.filter((r) => r.duplicate).length;
  const cardPays = prepared.rows.filter((r) => r.transferKind && !r.duplicate).length;
  const catsFor = (flow: 'expense' | 'income') => categories.filter((c) => c.flow === flow);
  const set = (patch: Partial<ImportChoices>) => setChoices({ ...choices, ...patch });

  if (!analysis.format) {
    return (
      <div className="card mt">
        <h2>파일을 읽지 못했습니다</h2>
        {analysis.errors.map((e) => (
          <div key={e} className="notice error">
            {e}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="card mt">
      <div className="card-head">
        <div>
          <h2>미리보기 · {plan.fileName}</h2>
          <p className="hint" style={{ margin: 0 }}>
            {analysis.formatLabel}
            {analysis.period && ` · ${analysis.period.start} ~ ${analysis.period.end}`} · {account.name} ({cur})
          </p>
        </div>
      </div>
      {prepared.warnings.map((w) => (
        <div key={w} className="notice warn" style={{ marginBottom: 8 }}>
          {w}
        </div>
      ))}
      <div className="grid grid-3" style={{ margin: '12px 0' }}>
        <div className="stat">
          <div className="label">가져올 거래</div>
          <div className="value">{rows.length}건</div>
          <div className="delta">이체 {transfers}건 포함</div>
        </div>
        <div className="stat">
          <div className="label">지출</div>
          <div className="value">
            <Totals totals={spend} primary={cur} />
          </div>
        </div>
        <div className="stat">
          <div className="label">수입</div>
          <div className="value">
            <Totals totals={income} primary={cur} />
          </div>
        </div>
      </div>
      <div className="small" style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
        {dup > 0 && (
          <label className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={!!choices.includeDuplicates} onChange={(e) => set({ includeDuplicates: e.target.checked })} /> 이미 있는 거래 {dup}건도 넣기 (기본: 중복이라 건너뜀)
          </label>
        )}
        {cardPays > 0 && (
          <label className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={choices.cardPaymentsAsTransfers !== false} onChange={(e) => set({ cardPaymentsAsTransfers: e.target.checked })} /> 카드 대금 {cardPays}건을 이체로 저장 (지출·수입 합계에서 빠짐)
          </label>
        )}
        {analysis.pending > 0 && <div>승인 대기(Pending) {analysis.pending}건은 확정된 뒤 다시 나오므로 건너뜁니다.</div>}
        {analysis.errors.length > 0 && (
          <details>
            <summary>읽지 못한 행 {analysis.errors.length}개</summary>
            <div className="muted" style={{ maxHeight: 120, overflow: 'auto' }}>
              {analysis.errors.slice(0, 50).map((e) => (
                <div key={e}>{e}</div>
              ))}
            </div>
          </details>
        )}
      </div>

      {matches.length > 0 && (
        <>
          <h2 style={{ fontSize: 14 }}>다른 계좌와 짝이 되는 이체</h2>
          <p className="hint">체크한 쌍은 이체로 묶여 합계에서 빠집니다</p>
          <div className="table-wrap" style={{ marginBottom: 12 }}>
            <table className="small">
              <thead>
                <tr>
                  <th />
                  <th>종류</th>
                  <th>이 파일</th>
                  <th>상대 거래</th>
                  <th className="r">금액</th>
                </tr>
              </thead>
              <tbody>
                {matches.map((m, i) => {
                  const mine = prepared.rows.find((r) => `new:${r.line}` === (m.outRef.startsWith('new:') ? m.outRef : m.inRef))!;
                  return (
                    <tr key={i}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label="이체로 묶기"
                          checked={choices.acceptMatches.includes(i)}
                          onChange={(e) => set({ acceptMatches: e.target.checked ? [...choices.acceptMatches, i] : choices.acceptMatches.filter((x) => x !== i) })}
                        />
                      </td>
                      <td>{TRANSFER_LABEL[m.kind]}</td>
                      <td className="wrap">
                        {mine.postedOn} {mine.description}
                      </td>
                      <td className="wrap">
                        {m.other.postedOn} {m.other.description}
                      </td>
                      <td className="r">
                        {formatMoney(mine.amountMinor, cur)}
                        {m.other.currency !== cur && ` ↔ ${formatMoney(m.other.amountMinor, m.other.currency)}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {prepared.merchants.length > 0 && (
        <>
          <h2 style={{ fontSize: 14 }}>
            가맹점별 카테고리 <span className="muted small">{prepared.merchants.length}곳</span>
          </h2>
          <p className="hint">고친 카테고리는 기억해 두었다가 다음 가져오기에 씁니다</p>
          <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto', border: '1px solid var(--grid)', borderRadius: 8 }}>
            <table className="small">
              <thead>
                <tr>
                  <th>가맹점·내용</th>
                  <th className="r">건수</th>
                  <th className="r">금액</th>
                  <th>카테고리</th>
                </tr>
              </thead>
              <tbody>
                {prepared.merchants.map((g) => (
                  <tr key={g.key}>
                    <td className="wrap" style={{ minWidth: 160 }}>
                      {g.label} {g.flow === 'income' && <span className="badge">수입</span>}
                      {g.issuerCategory && <div className="muted">{g.issuerCategory}</div>}
                    </td>
                    <td className="r">{g.count}</td>
                    <td className="r">{formatMoney(g.totalMinor, cur)}</td>
                    <td>
                      <select
                        aria-label={`${g.label} 카테고리`}
                        value={choices.categoryByGroup[g.key] ?? g.category}
                        onChange={(e) => set({ categoryByGroup: { ...choices.categoryByGroup, [g.key]: e.target.value } })}
                      >
                        {catsFor(g.flow).map((c) => (
                          <option key={c.id}>{c.name}</option>
                        ))}
                      </select>{' '}
                      <span className="muted">{SOURCE_LABEL[g.source]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="modal-foot">
        <button className="btn" onClick={onCancel}>
          취소
        </button>
        <button className="btn primary" onClick={onCommit} disabled={busy || !rows.length}>
          {rows.length}건 가져오기
        </button>
      </div>
    </div>
  );
}

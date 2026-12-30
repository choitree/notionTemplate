import { useMemo, useState } from 'react';
import { go, useApp } from '../app/state';
import { KIND_LABEL, Totals } from '../components/ui';
import type { AccountKind } from '../data/types';
import { parseBanksalad, type BsMethod } from '../domain/importer/banksalad';
import { PasswordRequiredError, WrongPasswordError } from '../domain/importer/officeCrypto';
import { readFileBytes } from '../domain/importer/xlsx';
import { addTo, formatMoney, toMinor, type CurrencyTotals } from '../domain/money';
import { acceptedPairs, executeBanksalad, planBanksalad, type AccountChoice, type BsChoices, type BsPlan } from '../services/banksalad';

const KINDS: AccountKind[] = ['credit_card', 'debit_card', 'checking', 'savings', 'cash', 'brokerage', 'loan'];

const initialChoices = (plan: BsPlan): BsChoices => ({
  accountFor: Object.fromEntries(
    plan.file.methods.map((m): [string, AccountChoice] => {
      const id = plan.suggestedAccount[m.key];
      return [m.key, id ? { accountId: id } : { create: { name: m.method, kind: m.kindGuess, country: m.currency === 'USD' ? 'US' : 'KR', currency: m.currency } }];
    }),
  ),
  categoryFor: {},
  acceptPairs: plan.file.pairs.flatMap((p, i) => (p.hint ? [i] : [])),
});

/** 파일 한 개에 여러 계좌·카드가 섞인 뱅크샐러드 내보내기 가져오기 */
export function BanksaladImport({ onDone }: { onDone(): void }) {
  const { repo, workspace, error, toast, bump } = useApp();
  const ws = workspace!;
  const [pending, setPending] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [password, setPassword] = useState('');
  const [needPassword, setNeedPassword] = useState(false);
  const [plan, setPlan] = useState<BsPlan | null>(null);
  const [choices, setChoices] = useState<BsChoices | null>(null);
  const [busy, setBusy] = useState('');

  const open = async (name: string, bytes: Uint8Array, pw?: string) => {
    setBusy('파일을 여는 중…');
    try {
      const read = readFileBytes(bytes, { password: pw });
      if (!read.sheets) throw new Error('뱅크샐러드에서 받은 엑셀(.xlsx) 파일을 올려 주세요.');
      const p = await planBanksalad(repo, ws, name, parseBanksalad(read.sheets));
      setPlan(p);
      setChoices(initialChoices(p));
      setNeedPassword(false);
      setPending(null);
      setPassword('');
    } catch (e) {
      if (e instanceof PasswordRequiredError) setNeedPassword(true);
      else error(e instanceof WrongPasswordError ? '파일 암호가 맞지 않습니다. 뱅크샐러드에서 내보낼 때 정한 암호를 입력하세요.' : e);
    } finally {
      setBusy('');
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setPlan(null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    setPending({ name: file.name, bytes });
    await open(file.name, bytes);
  };

  const commit = async () => {
    if (!plan || !choices) return;
    setBusy('저장하는 중…');
    try {
      const r = await executeBanksalad(repo, plan, choices, setBusy);
      toast(
        [
          `${r.committed}건을 가져왔습니다`,
          r.createdAccounts && `새 계좌 ${r.createdAccounts}개`,
          r.duplicates && `중복 ${r.duplicates}건 건너뜀`,
          r.linked && `이체 ${r.linked}쌍 연결`,
          r.learnedRules && `분류 ${r.learnedRules}개 기억`,
        ]
          .filter(Boolean)
          .join(' · ') + '.',
      );
      bump();
      onDone();
      const end = plan.file.period?.end;
      setPlan(null);
      go('transactions', end ? { month: end.slice(0, 7) } : {});
    } catch (e) {
      error(e);
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <div className="card">
        <div className="form">
          <label className="field">
            뱅크샐러드에서 받은 엑셀 파일
            <input type="file" accept=".xlsx" disabled={!!busy} onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          {needPassword && pending && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                open(pending.name, pending.bytes, password);
              }}
            >
              <label className="field" style={{ flex: 1 }}>
                파일 암호 (뱅크샐러드에서 내보낼 때 정한 암호)
                <input type="password" autoComplete="off" value={password} autoFocus onChange={(e) => setPassword(e.target.value)} />
              </label>
              <button className="btn primary" disabled={!password || !!busy} style={{ alignSelf: 'flex-end' }}>
                열기
              </button>
            </form>
          )}
          <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
            <li>뱅크샐러드 앱 → 설정 → 데이터 내보내기 → 파일로 받기. 메일로 온 엑셀 파일을 그대로 올리면 됩니다</li>
            <li>암호는 이 브라우저 안에서만 파일을 여는 데 쓰고 저장하거나 보내지 않습니다</li>
            <li>결제수단(카드·계좌)마다 내 계좌로 나눠 저장하고, 계좌 사이 이체는 짝지어 합계에서 뺍니다</li>
            <li>카드사 파일로 이미 넣은 거래는 같은 날·같은 금액이면 중복으로 건너뜁니다</li>
          </ul>
        </div>
      </div>
      {busy && <div className="card mt empty">{busy}</div>}
      {plan && choices && !busy && <Preview plan={plan} choices={choices} setChoices={setChoices} onCommit={commit} onCancel={() => setPlan(null)} />}
    </>
  );
}

function Preview({ plan, choices, setChoices, onCommit, onCancel }: { plan: BsPlan; choices: BsChoices; setChoices(c: BsChoices): void; onCommit(): void; onCancel(): void }) {
  const { file, accounts, categories } = plan;
  const included = (m: BsMethod) => !!choices.accountFor[m.key];
  const { count, spend, income, transfers } = useMemo(() => {
    const spend: CurrencyTotals = {};
    const income: CurrencyTotals = {};
    let count = 0;
    let transfers = 0;
    const keys = new Set(file.methods.filter(included).map((m) => m.key));
    const paired = new Set(acceptedPairs(plan, choices).flatMap((p) => [p.outLine, p.inLine]));
    for (const r of file.rows) {
      if (!keys.has(r.methodKey)) continue;
      count++;
      if (r.type === 'transfer' || paired.has(r.line)) transfers++;
      else addTo(r.type === 'income' ? income : spend, r.currency, toMinor(r.amount, r.currency));
    }
    return { count, spend, income, transfers };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, choices.accountFor, choices.acceptPairs]);
  const byLine = useMemo(() => new Map(file.rows.map((r) => [r.line, r])), [file]);
  const pairOn = (i: number) => (choices.acceptPairs ?? []).includes(i);
  const togglePair = (i: number, on: boolean) => setChoices({ ...choices, acceptPairs: on ? [...(choices.acceptPairs ?? []), i] : (choices.acceptPairs ?? []).filter((x) => x !== i) });

  const setAccount = (key: string, v: AccountChoice) => setChoices({ ...choices, accountFor: { ...choices.accountFor, [key]: v } });
  const primary = file.methods[0]?.currency;

  return (
    <div className="card mt">
      <div className="card-head">
        <div>
          <h2>미리보기 · {plan.fileName}</h2>
          <p className="hint" style={{ margin: 0 }}>
            뱅크샐러드 “{file.sheetName}” 시트{file.period && ` · ${file.period.start} ~ ${file.period.end}`} · {file.rows.length}건
          </p>
        </div>
      </div>
      {file.errors.map((e) => (
        <div key={e} className="notice warn" style={{ marginBottom: 8 }}>
          {e}
        </div>
      ))}
      <div className="grid grid-3" style={{ margin: '12px 0' }}>
        <div className="stat">
          <div className="label">가져올 거래</div>
          <div className="value">{count}건</div>
          <div className="delta">이체 {transfers}건 포함 · 중복은 저장할 때 건너뜀</div>
        </div>
        <div className="stat">
          <div className="label">지출</div>
          <div className="value">
            <Totals totals={spend} primary={primary} />
          </div>
        </div>
        <div className="stat">
          <div className="label">수입</div>
          <div className="value">
            <Totals totals={income} primary={primary} />
          </div>
        </div>
      </div>

      {file.cardPaymentsFixed > 0 && (
        <div className="notice" style={{ marginBottom: 12 }}>
          은행 계좌에서 빠져나간 카드 대금 {file.cardPaymentsFixed}건이 뱅크샐러드에는 지출로 적혀 있어 이체로 바꿨습니다. 카드로 쓴 금액이 이미 지출로 잡혀 있어서, 그대로 두면 두 번 셉니다.
        </div>
      )}
      {file.pairs.length > 0 && (
        <>
          <h2 style={{ fontSize: 14 }}>
            내 계좌 사이 이동으로 보이는 거래 <span className="muted small">{file.pairs.length}쌍</span>
          </h2>
          <p className="hint">
            뱅크샐러드는 출금을 지출, 입금을 수입으로 따로 적었지만 내 계좌끼리 옮긴 돈이라 자산은 그대로입니다. 체크한 쌍은 이체로 묶어 지출·수입 합계에서 뺍니다. “이체·송금·저축” 같은 단서가 있는 쌍은 미리 체크했습니다
          </p>
          <div className="table-wrap" style={{ marginBottom: 16 }}>
            <table className="small">
              <thead>
                <tr>
                  <th />
                  <th>날짜</th>
                  <th>보낸 계좌</th>
                  <th>받은 계좌</th>
                  <th className="r">금액</th>
                </tr>
              </thead>
              <tbody>
                {file.pairs.map((p, i) => {
                  const o = byLine.get(p.outLine)!;
                  const n = byLine.get(p.inLine)!;
                  return (
                    <tr key={`${p.outLine}-${p.inLine}`}>
                      <td>
                        <input type="checkbox" aria-label={`${o.method} → ${n.method} 이체로 처리`} checked={pairOn(i)} onChange={(e) => togglePair(i, e.target.checked)} />
                      </td>
                      <td>{o.postedOn === n.postedOn ? o.postedOn : `${o.postedOn} / ${n.postedOn.slice(5)}`}</td>
                      <td className="wrap">
                        {o.method}
                        <div className="muted">
                          {o.description} · 뱅크샐러드: 지출 {[o.major, o.minor].filter(Boolean).join(' › ')}
                        </div>
                      </td>
                      <td className="wrap">
                        {n.method}
                        <div className="muted">
                          {n.description} · 뱅크샐러드: 수입 {[n.major, n.minor].filter(Boolean).join(' › ')}
                        </div>
                      </td>
                      <td className="r">{formatMoney(toMinor(p.amount, p.currency), p.currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2 style={{ fontSize: 14 }}>결제수단 → 내 계좌</h2>
      <p className="hint">이름이 같은 계좌는 미리 골라 두었습니다. 없으면 새 계좌로 만듭니다</p>
      <div className="table-wrap" style={{ marginBottom: 16 }}>
        <table className="small">
          <thead>
            <tr>
              <th>결제수단</th>
              <th className="r">건수</th>
              <th className="r">지출</th>
              <th className="r">수입</th>
              <th>내 계좌</th>
            </tr>
          </thead>
          <tbody>
            {file.methods.map((m) => {
              const c = choices.accountFor[m.key] ?? null;
              const value = !c ? 'skip' : 'create' in c ? 'new' : c.accountId;
              return (
                <tr key={m.key}>
                  <td className="wrap" style={{ minWidth: 140 }}>
                    {m.method}
                    <div className="muted">
                      {m.start} ~ {m.end}
                    </div>
                  </td>
                  <td className="r">
                    {m.count}
                    {m.transfers > 0 && <div className="muted">이체 {m.transfers}</div>}
                  </td>
                  <td className="r">{m.spend ? formatMoney(toMinor(m.spend, m.currency), m.currency) : '–'}</td>
                  <td className="r">{m.income ? formatMoney(toMinor(m.income, m.currency), m.currency) : '–'}</td>
                  <td>
                    <select
                      aria-label={`${m.method} 계좌`}
                      value={value}
                      onChange={(e) => {
                        const v = e.target.value;
                        setAccount(m.key, v === 'skip' ? null : v === 'new' ? { create: { name: m.method, kind: m.kindGuess, country: m.currency === 'USD' ? 'US' : 'KR', currency: m.currency } } : { accountId: v });
                      }}
                    >
                      {accounts
                        .filter((a) => a.currency === m.currency && !a.closed_on)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      <option value="new">+ 새 계좌로 만들기</option>
                      <option value="skip">가져오지 않기</option>
                    </select>
                    {c && 'create' in c && (
                      <select
                        aria-label={`${m.method} 새 계좌 종류`}
                        value={c.create.kind}
                        onChange={(e) => setAccount(m.key, { create: { ...c.create, kind: e.target.value as AccountKind } })}
                        style={{ marginLeft: 6 }}
                      >
                        {KINDS.map((k) => (
                          <option key={k} value={k}>
                            {KIND_LABEL[k]}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h2 style={{ fontSize: 14 }}>
        뱅크샐러드 분류 → 내 카테고리 <span className="muted small">{file.categories.length}개</span>
      </h2>
      <p className="hint">공과금처럼 여러 요금이 섞인 분류는 내용(도시가스·한전·수도 등)을 보고 가스비·전기비·수도비로 나눕니다. 전에 직접 고른 가맹점 분류가 있으면 그것을 씁니다</p>
      <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto', border: '1px solid var(--grid)', borderRadius: 8 }}>
        <table className="small">
          <thead>
            <tr>
              <th>뱅크샐러드 분류</th>
              <th className="r">건수</th>
              <th className="r">금액</th>
              <th>내 카테고리</th>
            </tr>
          </thead>
          <tbody>
            {file.categories.map((c) => (
              <tr key={c.key}>
                <td className="wrap">
                  {[c.major, c.minor].filter(Boolean).join(' › ') || '(분류 없음)'} {c.flow === 'income' && <span className="badge">수입</span>}
                </td>
                <td className="r">{c.count}</td>
                <td className="r">{formatMoney(toMinor(c.total, primary ?? 'KRW'), primary ?? 'KRW')}</td>
                <td>
                  <select
                    aria-label={`${c.major} ${c.minor} 카테고리`}
                    value={choices.categoryFor[c.key] ?? c.suggested}
                    onChange={(e) => setChoices({ ...choices, categoryFor: { ...choices.categoryFor, [c.key]: e.target.value } })}
                  >
                    {categories
                      .filter((x) => x.flow === c.flow)
                      .map((x) => (
                        <option key={x.id}>{x.name}</option>
                      ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onCancel}>
          취소
        </button>
        <button className="btn primary" onClick={onCommit} disabled={!count}>
          {count}건 가져오기
        </button>
      </div>
    </div>
  );
}

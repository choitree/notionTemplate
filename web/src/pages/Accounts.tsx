import { useState, type FormEvent } from 'react';
import { go, useApp, useLoad } from '../app/state';
import { COUNTRY_LABEL, CURRENCIES, KIND_LABEL, Modal } from '../components/ui';
import type { Account, AccountKind } from '../data/types';
import { formatMoney } from '../domain/money';

export function AccountsPage() {
  const { repo, workspace } = useApp();
  const ws = workspace!;
  const [accounts, , reload] = useLoad(() => repo.listAccounts(ws.id), [ws.id], [] as Account[]);
  const [balances] = useLoad(() => repo.accountBalances(ws.id), [ws.id], []);
  const [editing, setEditing] = useState<Partial<Account> | null>(null);
  const bal = new Map(balances.map((b) => [b.account_id, b]));
  const byCountry = new Map<string, Account[]>();
  for (const a of accounts) byCountry.set(a.country, [...(byCountry.get(a.country) ?? []), a]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>계좌·카드</h1>
          <div className="sub">거래는 계좌의 통화 그대로 저장합니다. 카드·은행마다 계좌를 하나씩 만드세요.</div>
        </div>
        <button className="btn primary" onClick={() => setEditing({ country: ws.country ?? 'KR', currency: ws.base_currency, kind: 'credit_card' })}>
          + 계좌 추가
        </button>
      </div>
      {!accounts.length && (
        <div className="card empty">
          아직 계좌가 없습니다. 쓰고 있는 카드와 은행 계좌를 추가한 뒤, 각 계좌의 거래 내역 파일을 가져오세요.
        </div>
      )}
      {[...byCountry.entries()].map(([country, list]) => (
        <div key={country} className="card mt">
          <h2>{COUNTRY_LABEL[country] ?? country}</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>이름</th>
                  <th>종류</th>
                  <th>통화</th>
                  <th className="r">거래</th>
                  <th className="r">순 변동</th>
                  <th>마지막 거래</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((a) => {
                  const b = bal.get(a.id);
                  return (
                    <tr key={a.id} className="click" onClick={() => go('transactions', { account: a.id })}>
                      <td>
                        <b>{a.name}</b> {a.last4 && <span className="muted small">··{a.last4}</span>}
                        {a.institution && <div className="small muted">{a.institution}</div>}
                      </td>
                      <td>{KIND_LABEL[a.kind]}</td>
                      <td>{a.currency}</td>
                      <td className="r">{b?.transaction_count ?? 0}</td>
                      <td className="r">{b ? formatMoney(b.net_minor, a.currency, { sign: 'always' }) : '–'}</td>
                      <td>{b?.last_posted_on ?? '–'}</td>
                      <td className="r">
                        <button
                          className="btn small"
                          onClick={(e) => {
                            e.stopPropagation();
                            go('import', { account: a.id });
                          }}
                        >
                          가져오기
                        </button>{' '}
                        <button
                          className="btn small"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditing(a);
                          }}
                        >
                          수정
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {editing && (
        <AccountModal
          initial={editing}
          hasTransactions={!!(editing.id && bal.get(editing.id)?.transaction_count)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </>
  );
}

export function AccountModal({ initial, hasTransactions, onClose, onSaved }: { initial: Partial<Account>; hasTransactions: boolean; onClose(): void; onSaved(a: Account): void }) {
  const { repo, workspace, error, toast, bump } = useApp();
  const [name, setName] = useState(initial.name ?? '');
  const [kind, setKind] = useState<AccountKind>(initial.kind ?? 'credit_card');
  const [institution, setInstitution] = useState(initial.institution ?? '');
  const [country, setCountry] = useState(initial.country ?? 'KR');
  const [currency, setCurrency] = useState(initial.currency ?? (country === 'US' ? 'USD' : 'KRW'));
  const [last4, setLast4] = useState(initial.last4 ?? '');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const a = await repo.saveAccount({
        id: initial.id,
        workspace_id: workspace!.id,
        name: name.trim(),
        kind,
        institution: institution.trim() || null,
        country,
        currency,
        last4: last4.replace(/\D/g, '').slice(-4) || null,
      });
      toast(initial.id ? '저장했습니다.' : `“${a.name}” 계좌를 추가했습니다.`);
      bump();
      onSaved(a);
    } catch (err) {
      error(err);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!initial.id || !confirm('이 계좌를 지울까요?')) return;
    try {
      await repo.deleteAccount(initial.id);
      bump();
      onClose();
    } catch (err) {
      error(err);
    }
  };

  return (
    <Modal title={initial.id ? '계좌 수정' : '계좌 추가'} onClose={onClose}>
      <form className="form" onSubmit={submit} id="account-form">
        <label className="field">
          이름
          <input type="text" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Amex Gold, 신한카드, Chase Checking…" />
        </label>
        <div className="two">
          <label className="field">
            종류
            <select value={kind} onChange={(e) => setKind(e.target.value as AccountKind)}>
              {Object.entries(KIND_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            카드사·은행
            <input type="text" value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="amex, chase, 신한…" />
          </label>
        </div>
        <div className="two">
          <label className="field">
            나라
            <select
              value={country}
              onChange={(e) => {
                setCountry(e.target.value);
                if (!initial.id) setCurrency(e.target.value === 'US' ? 'USD' : e.target.value === 'JP' ? 'JPY' : 'KRW');
              }}
            >
              <option value="KR">한국</option>
              <option value="US">미국</option>
              <option value="JP">일본</option>
            </select>
          </label>
          <label className="field">
            통화
            <select value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={hasTransactions}>
              {CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          카드·계좌 끝 4자리 (선택)
          <input type="text" inputMode="numeric" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value)} />
        </label>
        {hasTransactions && <p className="small muted" style={{ margin: 0 }}>거래가 있는 계좌는 통화를 바꿀 수 없습니다.</p>}
      </form>
      <div className="modal-foot">
        <div>{initial.id && <button className="btn danger" onClick={remove}>삭제</button>}</div>
        <div className="row">
          <button className="btn" onClick={onClose}>
            취소
          </button>
          <button className="btn primary" form="account-form" disabled={busy}>
            저장
          </button>
        </div>
      </div>
    </Modal>
  );
}

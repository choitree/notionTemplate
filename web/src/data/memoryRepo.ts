/**
 * 메모리(+선택적으로 localStorage) 구현. 데모 모드와 테스트용.
 * 데이터베이스의 규칙(배분 합계, 통화 일치, 이체, 되돌리기, 집계 뷰)을 그대로 흉내 낸다.
 */
import { DEFAULT_CATEGORIES } from './defaults';
import type { AuthApi, Repo, TxQuery } from './repo';
import { RepoError } from './supabaseRepo';
import type {
  Account,
  AccountBalance,
  Activity,
  Allocation,
  Category,
  CommitRow,
  ImportRecord,
  LearnedRule,
  MonthlyRow,
  SaveTransactionInput,
  Transaction,
  TransferKind,
  User,
  Workspace,
} from './types';

interface TransferRow {
  id: string;
  out_transaction_id: string;
  in_transaction_id: string | null;
  kind: TransferKind;
  fx_rate: number | null;
}
type TxStored = Omit<Transaction, 'allocations' | 'transfer'> & { deleted_at: string | null; created_at: string };
type AllocStored = Allocation & { id: string; transaction_id: string; workspace_id: string };

interface State {
  workspaces: Workspace[];
  accounts: Account[];
  categories: Category[];
  activities: Activity[];
  transactions: TxStored[];
  allocations: AllocStored[];
  transfers: TransferRow[];
  imports: ImportRecord[];
  rules: (LearnedRule & { workspace_id: string })[];
}

const empty = (): State => ({ workspaces: [], accounts: [], categories: [], activities: [], transactions: [], allocations: [], transfers: [], imports: [], rules: [] });
const uuid = () => crypto.randomUUID();
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export const DEMO_USER: User = { id: '00000000-0000-0000-0000-00000000demo', email: 'demo@local' };

export class MemoryRepo implements Repo {
  readonly kind = 'memory' as const;
  private s: State;
  readonly auth: AuthApi;
  private user: User | null;

  constructor(opts: { storageKey?: string; user?: User | null } = {}) {
    this.storageKey = opts.storageKey ?? null;
    this.s = this.load();
    this.user = opts.user === undefined ? DEMO_USER : opts.user;
    const listeners = new Set<(u: User | null) => void>();
    this.auth = {
      user: async () => this.user,
      onChange: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      signIn: async () => {
        this.user = DEMO_USER;
        listeners.forEach((l) => l(this.user));
      },
      signUp: async () => {
        this.user = DEMO_USER;
        listeners.forEach((l) => l(this.user));
        return { needsConfirm: false };
      },
      sendMagicLink: async () => undefined,
      signOut: async () => {
        this.user = null;
        listeners.forEach((l) => l(null));
      },
    };
  }
  private readonly storageKey: string | null;

  private load(): State {
    if (!this.storageKey || typeof localStorage === 'undefined') return empty();
    try {
      const raw = localStorage.getItem(this.storageKey);
      return raw ? { ...empty(), ...(JSON.parse(raw) as State) } : empty();
    } catch {
      return empty();
    }
  }
  private save() {
    if (!this.storageKey || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.s));
    } catch {
      /* 저장 공간 부족 등 — 메모리에는 남아 있음 */
    }
  }
  /** 여러 단계를 한 트랜잭션처럼: 실패하면 되돌림 */
  private tx<T>(fn: () => T): T {
    const before = clone(this.s);
    try {
      const r = fn();
      this.verify();
      this.save();
      return r;
    } catch (e) {
      this.s = before;
      throw e;
    }
  }
  /** 데이터베이스의 지연 제약(배분 합계)과 같은 검사 */
  private verify() {
    for (const t of this.s.transactions) {
      const allocs = this.s.allocations.filter((a) => a.transaction_id === t.id);
      if (t.kind === 'transfer') {
        if (allocs.length) throw new RepoError('이체 거래에는 배분이 없어야 합니다.');
      } else if (!t.deleted_at) {
        const sum = allocs.reduce((x, a) => x + a.amount_minor, 0);
        if (sum !== t.amount_minor) throw new RepoError('배분 금액의 합이 거래 금액과 맞지 않습니다.');
      }
    }
  }
  private ws(id: string): Workspace {
    const w = this.s.workspaces.find((x) => x.id === id);
    if (!w) throw new RepoError('워크스페이스를 찾을 수 없습니다.');
    return w;
  }
  private account(id: string): Account {
    const a = this.s.accounts.find((x) => x.id === id);
    if (!a) throw new RepoError('계좌를 찾을 수 없습니다.');
    return a;
  }
  private requireUser() {
    if (!this.user) throw new RepoError('로그인이 필요합니다.');
  }
  private checkAllocTargets(wsId: string, a: { category_id: string | null; activity_id: string | null }) {
    if (a.category_id && !this.s.categories.some((c) => c.id === a.category_id && c.workspace_id === wsId)) throw new RepoError('다른 워크스페이스의 카테고리입니다.');
    if (a.activity_id && !this.s.activities.some((c) => c.id === a.activity_id && c.workspace_id === wsId)) throw new RepoError('다른 워크스페이스의 활동입니다.');
  }

  async listWorkspaces(): Promise<Workspace[]> {
    this.requireUser();
    return clone(this.s.workspaces);
  }
  async createWorkspace(input: Pick<Workspace, 'name' | 'kind' | 'base_currency' | 'country' | 'time_zone'>): Promise<Workspace> {
    this.requireUser();
    if (!input.name.trim()) throw new RepoError('이름을 입력하세요.');
    return this.tx(() => {
      const w: Workspace = { id: uuid(), settings: { warn: 0.15, alert: 0.3, lookback: 2 }, role: 'owner', ...input };
      this.s.workspaces.push(w);
      for (const c of DEFAULT_CATEGORIES) this.s.categories.push({ id: uuid(), workspace_id: w.id, ...c });
      return clone(w);
    });
  }
  async updateWorkspace(id: string, patch: Partial<Workspace>): Promise<void> {
    this.tx(() => Object.assign(this.ws(id), patch));
  }

  async listAccounts(workspaceId: string): Promise<Account[]> {
    return clone(this.s.accounts.filter((a) => a.workspace_id === workspaceId));
  }
  async saveAccount(input: Omit<Account, 'id' | 'import_profile' | 'closed_on'> & { id?: string; closed_on?: string | null }): Promise<Account> {
    return this.tx(() => {
      this.ws(input.workspace_id);
      const existing = input.id ? this.s.accounts.find((a) => a.id === input.id) : undefined;
      if (existing) {
        if (existing.currency !== input.currency && this.s.transactions.some((t) => t.account_id === existing.id && !t.deleted_at))
          throw new RepoError('거래 통화가 계좌 통화와 다릅니다.');
        Object.assign(existing, input);
        return clone(existing);
      }
      const a: Account = { import_profile: null, closed_on: null, ...input, id: input.id ?? uuid() };
      this.s.accounts.push(a);
      return clone(a);
    });
  }
  async deleteAccount(id: string): Promise<void> {
    this.tx(() => {
      if (this.s.transactions.some((t) => t.account_id === id)) throw new RepoError('거래가 있는 계좌는 지울 수 없습니다.');
      this.s.accounts = this.s.accounts.filter((a) => a.id !== id);
    });
  }
  async accountBalances(workspaceId: string): Promise<AccountBalance[]> {
    return this.s.accounts
      .filter((a) => a.workspace_id === workspaceId)
      .map((a) => {
        const txs = this.s.transactions.filter((t) => t.account_id === a.id && !t.deleted_at);
        return {
          account_id: a.id,
          workspace_id: a.workspace_id,
          currency: a.currency,
          net_minor: txs.filter((t) => t.status === 'posted').reduce((x, t) => x + t.amount_minor, 0),
          transaction_count: txs.length,
          last_posted_on: txs.map((t) => t.posted_on).sort().at(-1) ?? null,
        };
      });
  }

  async listCategories(workspaceId: string): Promise<Category[]> {
    return clone(this.s.categories.filter((c) => c.workspace_id === workspaceId).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)));
  }
  async saveCategory(input: Omit<Category, 'id' | 'sort' | 'color'> & { id?: string; color?: string | null; sort?: number }): Promise<Category> {
    return this.tx(() => {
      const existing = input.id ? this.s.categories.find((c) => c.id === input.id) : undefined;
      if (existing) return clone(Object.assign(existing, input));
      if (this.s.categories.some((c) => c.workspace_id === input.workspace_id && c.name === input.name)) throw new RepoError('이미 있는 카테고리 이름입니다.');
      const c: Category = { color: null, sort: 50, ...input, id: input.id ?? uuid() };
      this.s.categories.push(c);
      return clone(c);
    });
  }

  async listActivities(workspaceId: string): Promise<Activity[]> {
    return clone(this.s.activities.filter((a) => a.workspace_id === workspaceId).sort((a, b) => (b.starts_on ?? '').localeCompare(a.starts_on ?? '')));
  }
  async saveActivity(input: Omit<Activity, 'id'> & { id?: string }): Promise<Activity> {
    return this.tx(() => {
      const existing = input.id ? this.s.activities.find((a) => a.id === input.id) : undefined;
      if (existing) return clone(Object.assign(existing, input));
      const a: Activity = { ...input, id: input.id ?? uuid() };
      this.s.activities.push(a);
      return clone(a);
    });
  }

  private view(t: TxStored): Transaction {
    const out = this.s.transfers.find((x) => x.out_transaction_id === t.id);
    const inc = this.s.transfers.find((x) => x.in_transaction_id === t.id);
    const { deleted_at: _d, created_at: _c, ...rest } = t;
    void _d;
    void _c;
    return clone({
      ...rest,
      allocations: this.s.allocations
        .filter((a) => a.transaction_id === t.id)
        .map(({ id, amount_minor, category_id, activity_id, note }) => ({ id, amount_minor, category_id, activity_id, note: note ?? null })),
      transfer: out
        ? { id: out.id, kind: out.kind, role: 'out' as const, partner_id: out.in_transaction_id, fx_rate: out.fx_rate }
        : inc
          ? { id: inc.id, kind: inc.kind, role: 'in' as const, partner_id: inc.out_transaction_id, fx_rate: inc.fx_rate }
          : null,
    });
  }

  async listTransactions(workspaceId: string, q: TxQuery = {}): Promise<Transaction[]> {
    return this.s.transactions
      .filter(
        (t) =>
          t.workspace_id === workspaceId &&
          !t.deleted_at &&
          (!q.from || t.posted_on >= q.from) &&
          (!q.to || t.posted_on <= q.to) &&
          (!q.accountId || t.account_id === q.accountId) &&
          (!q.importId || t.import_id === q.importId),
      )
      .sort((a, b) => b.posted_on.localeCompare(a.posted_on) || b.created_at.localeCompare(a.created_at))
      .map((t) => this.view(t));
  }

  private insertTx(acc: Account, p: Partial<TxStored> & Pick<TxStored, 'posted_on' | 'amount_minor' | 'description' | 'dedupe_key'>): TxStored {
    if (!p.amount_minor) throw new RepoError('금액을 입력하세요.');
    const t: TxStored = {
      id: uuid(),
      workspace_id: acc.workspace_id,
      account_id: acc.id,
      currency: acc.currency,
      original_amount_minor: null,
      original_currency: null,
      merchant_key: null,
      kind: 'normal',
      status: 'posted',
      tags: [],
      memo: null,
      import_id: null,
      import_row: null,
      deleted_at: null,
      created_at: new Date().toISOString() + String(this.s.transactions.length).padStart(8, '0'),
      ...p,
    };
    this.s.transactions.push(t);
    return t;
  }

  async saveTransaction(input: SaveTransactionInput, allocations?: { amount_minor: number; category_id: string | null; activity_id: string | null }[]): Promise<string> {
    return this.tx(() => {
      const acc = this.account(input.account_id);
      let t: TxStored;
      const fields = {
        account_id: acc.id,
        workspace_id: acc.workspace_id,
        currency: acc.currency,
        posted_on: input.posted_on,
        amount_minor: input.amount_minor,
        original_amount_minor: input.original_amount_minor ?? null,
        original_currency: input.original_currency ?? null,
        description: input.description,
        merchant_key: input.merchant_key ?? null,
        tags: input.tags ?? [],
        memo: input.memo ?? null,
      };
      if (input.id) {
        const existing = this.s.transactions.find((x) => x.id === input.id);
        if (!existing) throw new RepoError('거래를 찾을 수 없습니다.');
        t = Object.assign(existing, fields, input.kind ? { kind: input.kind } : {});
      } else {
        t = this.insertTx(acc, { ...fields, kind: input.kind ?? 'normal', dedupe_key: `manual:${uuid()}` });
      }
      if (t.kind !== 'transfer') {
        this.s.allocations = this.s.allocations.filter((a) => a.transaction_id !== t.id);
        const list = allocations?.length ? allocations : [{ amount_minor: t.amount_minor, category_id: input.category_id ?? null, activity_id: input.activity_id ?? null }];
        for (const a of list) {
          this.checkAllocTargets(acc.workspace_id, a);
          this.s.allocations.push({ id: uuid(), transaction_id: t.id, workspace_id: acc.workspace_id, note: null, ...a });
        }
      }
      return t.id;
    });
  }

  async deleteTransaction(id: string): Promise<void> {
    this.tx(() => {
      this.s.transfers = this.s.transfers.filter((x) => x.out_transaction_id !== id && x.in_transaction_id !== id);
      this.s.allocations = this.s.allocations.filter((a) => a.transaction_id !== id);
      const t = this.s.transactions.find((x) => x.id === id);
      if (t) t.deleted_at = new Date().toISOString();
    });
  }

  async dedupeKeys(accountId: string, from: string, to: string): Promise<string[]> {
    return this.s.transactions.filter((t) => t.account_id === accountId && !t.deleted_at && t.posted_on >= from && t.posted_on <= to).map((t) => t.dedupe_key);
  }

  async commitImport(accountId: string, fileName: string, profile: string | null, rows: CommitRow[], stats: Record<string, unknown>): Promise<string> {
    return this.tx(() => {
      const acc = this.account(accountId);
      const imp: ImportRecord = { id: uuid(), workspace_id: acc.workspace_id, account_id: acc.id, file_name: fileName, profile, status: 'committed', stats: { ...stats, committed: rows.length }, created_at: new Date().toISOString() };
      this.s.imports.push(imp);
      rows.forEach((r) => {
        const t = this.insertTx(acc, {
          posted_on: r.posted_on,
          amount_minor: r.amount_minor,
          original_amount_minor: r.original_amount_minor ?? null,
          original_currency: r.original_currency ?? null,
          description: r.description,
          merchant_key: r.merchant_key ?? null,
          kind: r.transfer_kind ? 'transfer' : (r.kind ?? 'normal'),
          tags: r.tags ?? [],
          import_id: imp.id,
          import_row: r.import_row ?? null,
          dedupe_key: r.dedupe_key,
        });
        if (r.transfer_kind) this.s.transfers.push({ id: uuid(), out_transaction_id: t.id, in_transaction_id: null, kind: r.transfer_kind, fx_rate: null });
        else {
          const a = { category_id: r.category_id ?? null, activity_id: r.activity_id ?? null };
          this.checkAllocTargets(acc.workspace_id, a);
          this.s.allocations.push({ id: uuid(), transaction_id: t.id, workspace_id: acc.workspace_id, amount_minor: r.amount_minor, note: null, ...a });
        }
      });
      if (profile) acc.import_profile = profile;
      return imp.id;
    });
  }

  async listImports(workspaceId: string): Promise<ImportRecord[]> {
    return clone(this.s.imports.filter((i) => i.workspace_id === workspaceId).sort((a, b) => b.created_at.localeCompare(a.created_at)));
  }

  async revertImport(importId: string): Promise<number> {
    return this.tx(() => {
      const gone = new Set(this.s.transactions.filter((t) => t.import_id === importId && !t.deleted_at).map((t) => t.id));
      // 짝이 남는 이체는 남는 쪽만의 한쪽 이체로, 아니면 지움
      this.s.transfers = this.s.transfers.flatMap((tr) => {
        const outGone = gone.has(tr.out_transaction_id);
        const inGone = !!tr.in_transaction_id && gone.has(tr.in_transaction_id);
        if (!outGone && !inGone) return [tr];
        if (tr.in_transaction_id && outGone !== inGone) {
          return [{ ...tr, out_transaction_id: outGone ? tr.in_transaction_id : tr.out_transaction_id, in_transaction_id: null }];
        }
        return [];
      });
      this.s.allocations = this.s.allocations.filter((a) => !gone.has(a.transaction_id));
      const now = new Date().toISOString();
      for (const t of this.s.transactions) if (gone.has(t.id)) t.deleted_at = now;
      const imp = this.s.imports.find((i) => i.id === importId);
      if (imp) imp.status = 'reverted';
      return gone.size;
    });
  }

  async linkTransfer(outId: string, inId: string | null, kind: TransferKind, fxRate?: number | null): Promise<string> {
    return this.tx(() => {
      const ids = [outId, inId].filter(Boolean) as string[];
      const txs = ids.map((id) => {
        const t = this.s.transactions.find((x) => x.id === id && !x.deleted_at);
        if (!t) throw new RepoError('거래를 찾을 수 없습니다.');
        return t;
      });
      this.s.allocations = this.s.allocations.filter((a) => !ids.includes(a.transaction_id));
      txs.forEach((t) => (t.kind = 'transfer'));
      // 양쪽 중 이미 한쪽 이체로 저장된 것은 지우고 한 쌍으로 다시 만든다
      this.s.transfers = this.s.transfers.filter((x) => !(x.in_transaction_id == null && ids.includes(x.out_transaction_id)));
      if (this.s.transfers.some((x) => ids.includes(x.out_transaction_id) || (x.in_transaction_id != null && ids.includes(x.in_transaction_id))))
        throw new RepoError('이미 다른 이체에 묶인 거래입니다.');
      const tr: TransferRow = { id: uuid(), out_transaction_id: outId, in_transaction_id: inId, kind, fx_rate: fxRate ?? null };
      this.s.transfers.push(tr);
      return tr.id;
    });
  }

  async unlinkTransfer(transferId: string): Promise<void> {
    this.tx(() => {
      const tr = this.s.transfers.find((x) => x.id === transferId);
      if (!tr) return;
      this.s.transfers = this.s.transfers.filter((x) => x.id !== transferId);
      for (const id of [tr.out_transaction_id, tr.in_transaction_id]) {
        const t = id ? this.s.transactions.find((x) => x.id === id) : undefined;
        if (!t) continue;
        t.kind = 'normal';
        this.s.allocations.push({ id: uuid(), transaction_id: t.id, workspace_id: t.workspace_id, amount_minor: t.amount_minor, category_id: null, activity_id: null, note: null });
      }
    });
  }

  async monthlyTotals(workspaceId: string, fromMonth: string, toMonth: string): Promise<MonthlyRow[]> {
    const groups = new Map<string, MonthlyRow>();
    for (const a of this.s.allocations) {
      const t = this.s.transactions.find((x) => x.id === a.transaction_id);
      if (!t || t.workspace_id !== workspaceId || t.deleted_at || t.kind === 'transfer' || t.status !== 'posted') continue;
      const month = `${t.posted_on.slice(0, 7)}-01`;
      if (month < fromMonth || month > toMonth) continue;
      const bill = t.original_currency ?? t.currency;
      const key = [a.category_id, t.currency, bill, month].join('|');
      const g = groups.get(key) ?? { workspace_id: workspaceId, category_id: a.category_id, currency: t.currency, bill_currency: bill, month, amount_minor: 0, bill_amount_minor: 0, trip_amount_minor: 0 };
      g.amount_minor += a.amount_minor;
      g.bill_amount_minor += t.original_amount_minor == null ? a.amount_minor : Math.round((a.amount_minor * t.original_amount_minor) / t.amount_minor);
      const act = a.activity_id ? this.s.activities.find((x) => x.id === a.activity_id) : undefined;
      if (act?.kind === 'trip') g.trip_amount_minor += a.amount_minor;
      groups.set(key, g);
    }
    return [...groups.values()].sort((a, b) => a.month.localeCompare(b.month));
  }

  async learnedRules(workspaceId: string): Promise<LearnedRule[]> {
    return clone(this.s.rules.filter((r) => r.workspace_id === workspaceId).map(({ workspace_id: _w, ...r }) => (void _w, r)));
  }
  async saveRules(workspaceId: string, rules: LearnedRule[]): Promise<void> {
    this.tx(() => {
      for (const r of rules) {
        const existing = this.s.rules.find((x) => x.workspace_id === workspaceId && x.flow === r.flow && x.match_merchant_key === r.match_merchant_key);
        if (existing) Object.assign(existing, r);
        else this.s.rules.push({ ...r, workspace_id: workspaceId });
      }
    });
  }

  /** 데모 데이터 전부 지우기 */
  reset() {
    this.s = empty();
    this.save();
  }
}

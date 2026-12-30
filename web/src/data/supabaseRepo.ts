/**
 * Supabase(PostgREST) 구현. 권한은 데이터베이스의 행 수준 보안이 강제하므로,
 * 여기서는 워크스페이스 필터를 걸고 RPC를 부르기만 한다.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthApi, Repo, TxQuery } from './repo';
import type {
  Account,
  AccountBalance,
  Activity,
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

/** from/rpc 만 쓰므로 supabase 클라이언트나 PostgrestClient 모두 받는다 */
export type Db = Pick<SupabaseClient, 'from' | 'rpc'>;

const PAGE = 1000;

/** PostgREST 오류를 사람이 읽을 메시지로 */
export class RepoError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
function check<T>(res: { data: T | null; error: { message: string; code?: string } | null }): T {
  if (res.error) throw new RepoError(friendly(res.error.message, res.error.code), res.error.code);
  return res.data as T;
}
function friendly(msg: string, code?: string): string {
  if (code === '42501' || /row-level security/i.test(msg)) return '이 작업을 할 권한이 없습니다.';
  if (/allocations of transaction/i.test(msg)) return '배분 금액의 합이 거래 금액과 맞지 않습니다.';
  if (/currency .* must match account currency/i.test(msg)) return '거래 통화가 계좌 통화와 다릅니다.';
  if (/account not found/i.test(msg)) return '계좌를 찾을 수 없습니다.';
  if (/violates foreign key constraint .*accounts/i.test(msg)) return '거래가 있는 계좌는 지울 수 없습니다.';
  if (/failed to fetch|network/i.test(msg)) return '서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요.';
  return msg;
}

const TX_SELECT =
  '*, allocations(id, amount_minor, category_id, activity_id, note), out_tr:transfers!transfers_out_transaction_id_fkey(id, kind, in_transaction_id, fx_rate), in_tr:transfers!transfers_in_transaction_id_fkey(id, kind, out_transaction_id, fx_rate)';

type TxRow = Omit<Transaction, 'transfer'> & {
  out_tr: { id: string; kind: TransferKind; in_transaction_id: string | null; fx_rate: number | null }[] | { id: string; kind: TransferKind; in_transaction_id: string | null; fx_rate: number | null } | null;
  in_tr: { id: string; kind: TransferKind; out_transaction_id: string; fx_rate: number | null }[] | { id: string; kind: TransferKind; out_transaction_id: string; fx_rate: number | null } | null;
};
const one = <T>(v: T[] | T | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

function toTransaction(r: TxRow): Transaction {
  const out = one(r.out_tr);
  const inc = one(r.in_tr);
  const { out_tr: _o, in_tr: _i, ...rest } = r;
  void _o;
  void _i;
  return {
    ...rest,
    amount_minor: Number(r.amount_minor),
    original_amount_minor: r.original_amount_minor == null ? null : Number(r.original_amount_minor),
    allocations: (r.allocations ?? []).map((a) => ({ ...a, amount_minor: Number(a.amount_minor) })),
    transfer: out
      ? { id: out.id, kind: out.kind, role: 'out', partner_id: out.in_transaction_id, fx_rate: out.fx_rate == null ? null : Number(out.fx_rate) }
      : inc
        ? { id: inc.id, kind: inc.kind, role: 'in', partner_id: inc.out_transaction_id, fx_rate: inc.fx_rate == null ? null : Number(inc.fx_rate) }
        : null,
  };
}

export class SupabaseRepo implements Repo {
  readonly kind = 'supabase' as const;
  constructor(
    private readonly db: Db,
    readonly auth: AuthApi,
  ) {}

  /** 1000행 넘는 결과를 나눠 받기 */
  private async all<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const page = check(await build(from, from + PAGE - 1)) ?? [];
      out.push(...page);
      if (page.length < PAGE) return out;
    }
  }

  async listWorkspaces(): Promise<Workspace[]> {
    const user = await this.auth.user();
    const rows = check(await this.db.from('workspaces').select('*, workspace_members(role, user_id)').order('created_at'));
    return (rows as (Workspace & { workspace_members: { role: Workspace['role']; user_id: string }[] })[]).map(({ workspace_members, ...w }) => ({
      ...w,
      role: workspace_members.find((m) => m.user_id === user?.id)?.role,
    }));
  }

  async createWorkspace(input: Pick<Workspace, 'name' | 'kind' | 'base_currency' | 'country' | 'time_zone'>): Promise<Workspace> {
    const id = crypto.randomUUID();
    // insert 후 바로 select 하면 멤버 행이 트리거로 막 생긴 상태라 RLS 통과. 그래도 반환은 따로 읽는다
    check(await this.db.from('workspaces').insert({ id, ...input }));
    const ws = (await this.listWorkspaces()).find((w) => w.id === id);
    if (!ws) throw new RepoError('워크스페이스를 만들었지만 읽지 못했습니다.');
    return ws;
  }

  async updateWorkspace(id: string, patch: Partial<Workspace>): Promise<void> {
    const { role: _r, ...rest } = patch;
    void _r;
    check(await this.db.from('workspaces').update(rest).eq('id', id));
  }

  async listAccounts(workspaceId: string): Promise<Account[]> {
    return check(await this.db.from('accounts').select('*').eq('workspace_id', workspaceId).order('created_at')) as Account[];
  }

  async saveAccount(input: Omit<Account, 'id' | 'import_profile' | 'closed_on'> & { id?: string; closed_on?: string | null }): Promise<Account> {
    const row = { ...input, id: input.id ?? crypto.randomUUID() };
    return check(await this.db.from('accounts').upsert(row).select('*').single()) as Account;
  }

  async deleteAccount(id: string): Promise<void> {
    check(await this.db.from('accounts').delete().eq('id', id));
  }

  async accountBalances(workspaceId: string): Promise<AccountBalance[]> {
    const rows = check(await this.db.from('v_account_balances').select('*').eq('workspace_id', workspaceId)) as AccountBalance[];
    return rows.map((r) => ({ ...r, net_minor: Number(r.net_minor), transaction_count: Number(r.transaction_count) }));
  }

  async listCategories(workspaceId: string): Promise<Category[]> {
    return check(await this.db.from('categories').select('*').eq('workspace_id', workspaceId).order('sort').order('name')) as Category[];
  }

  async saveCategory(input: Omit<Category, 'id' | 'sort' | 'color'> & { id?: string; color?: string | null; sort?: number }): Promise<Category> {
    const row = { sort: 50, ...input, id: input.id ?? crypto.randomUUID() };
    return check(await this.db.from('categories').upsert(row).select('*').single()) as Category;
  }

  async listActivities(workspaceId: string): Promise<Activity[]> {
    return check(await this.db.from('activities').select('*').eq('workspace_id', workspaceId).order('starts_on', { ascending: false })) as Activity[];
  }

  async saveActivity(input: Omit<Activity, 'id'> & { id?: string }): Promise<Activity> {
    const row = { ...input, id: input.id ?? crypto.randomUUID() };
    return check(await this.db.from('activities').upsert(row).select('*').single()) as Activity;
  }

  async listTransactions(workspaceId: string, q: TxQuery = {}): Promise<Transaction[]> {
    const rows = await this.all<TxRow>((a, b) => {
      let query = this.db.from('transactions').select(TX_SELECT).eq('workspace_id', workspaceId).is('deleted_at', null);
      if (q.from) query = query.gte('posted_on', q.from);
      if (q.to) query = query.lte('posted_on', q.to);
      if (q.accountId) query = query.eq('account_id', q.accountId);
      if (q.importId) query = query.eq('import_id', q.importId);
      return query.order('posted_on', { ascending: false }).order('created_at', { ascending: false }).order('id').range(a, b) as unknown as PromiseLike<{
        data: TxRow[] | null;
        error: { message: string; code?: string } | null;
      }>;
    });
    return rows.map(toTransaction);
  }

  async saveTransaction(input: SaveTransactionInput, allocations?: { amount_minor: number; category_id: string | null; activity_id: string | null }[]): Promise<string> {
    return check(await this.db.rpc('save_transaction', { p_tx: input, p_allocations: allocations ?? null })) as string;
  }

  async deleteTransaction(id: string): Promise<void> {
    check(await this.db.rpc('delete_transaction', { p_tx: id }));
  }

  async dedupeKeys(accountId: string, from: string, to: string): Promise<string[]> {
    const rows = await this.all<{ dedupe_key: string }>(
      (a, b) =>
        this.db
          .from('transactions')
          .select('dedupe_key')
          .eq('account_id', accountId)
          .is('deleted_at', null)
          .gte('posted_on', from)
          .lte('posted_on', to)
          .order('id')
          .range(a, b) as unknown as PromiseLike<{ data: { dedupe_key: string }[] | null; error: { message: string } | null }>,
    );
    return rows.map((r) => r.dedupe_key);
  }

  async commitImport(accountId: string, fileName: string, profile: string | null, rows: CommitRow[], stats: Record<string, unknown>): Promise<string> {
    return check(
      await this.db.rpc('commit_import', { p_account: accountId, p_file_name: fileName, p_profile: profile, p_rows: rows, p_stats: stats }),
    ) as string;
  }

  async listImports(workspaceId: string): Promise<ImportRecord[]> {
    return check(await this.db.from('imports').select('*').eq('workspace_id', workspaceId).order('created_at', { ascending: false })) as ImportRecord[];
  }

  async revertImport(importId: string): Promise<number> {
    return Number(check(await this.db.rpc('revert_import', { p_import: importId })));
  }

  async linkTransfer(outId: string, inId: string | null, kind: TransferKind, fxRate?: number | null): Promise<string> {
    return check(await this.db.rpc('link_transfer', { p_out: outId, p_in: inId, p_kind: kind, p_fx_rate: fxRate ?? null })) as string;
  }

  async unlinkTransfer(transferId: string): Promise<void> {
    check(await this.db.rpc('unlink_transfer', { p_transfer: transferId }));
  }

  async monthlyTotals(workspaceId: string, fromMonth: string, toMonth: string): Promise<MonthlyRow[]> {
    const rows = await this.all<MonthlyRow>(
      (a, b) =>
        this.db
          .from('v_monthly_totals')
          .select('*')
          .eq('workspace_id', workspaceId)
          .gte('month', fromMonth)
          .lte('month', toMonth)
          .order('month')
          .range(a, b) as unknown as PromiseLike<{ data: MonthlyRow[] | null; error: { message: string } | null }>,
    );
    return rows.map((r) => ({
      ...r,
      amount_minor: Number(r.amount_minor),
      bill_amount_minor: Number(r.bill_amount_minor),
      trip_amount_minor: Number(r.trip_amount_minor),
    }));
  }

  async learnedRules(workspaceId: string): Promise<LearnedRule[]> {
    return check(
      await this.db.from('rules').select('flow, match_merchant_key, category_id, source').eq('workspace_id', workspaceId).not('match_merchant_key', 'is', null),
    ) as LearnedRule[];
  }

  async saveRules(workspaceId: string, rules: LearnedRule[]): Promise<void> {
    if (!rules.length) return;
    const rows = rules.map((r) => ({ ...r, workspace_id: workspaceId, updated_at: new Date().toISOString() }));
    check(await this.db.from('rules').upsert(rows, { onConflict: 'workspace_id,flow,match_merchant_key' }));
  }
}

/** supabase-js 로그인 → AuthApi */
export function supabaseAuth(client: SupabaseClient): AuthApi {
  const toUser = (u: { id: string; email?: string | null } | null | undefined): User | null => (u ? { id: u.id, email: u.email ?? null } : null);
  const redirectTo = () => (typeof location !== 'undefined' ? location.origin + location.pathname : undefined);
  const fail = (e: { message: string }) => {
    const m = e.message;
    if (/invalid login credentials/i.test(m)) throw new RepoError('이메일 또는 비밀번호가 올바르지 않습니다.');
    if (/email not confirmed/i.test(m)) throw new RepoError('이메일 인증을 먼저 완료해 주세요.');
    if (/already registered/i.test(m)) throw new RepoError('이미 가입된 이메일입니다. 로그인해 주세요.');
    if (/password should be at least|weak password/i.test(m)) throw new RepoError('비밀번호는 6자 이상이어야 합니다.');
    if (/rate limit|too many/i.test(m)) throw new RepoError('요청이 너무 많습니다. 잠시 후 다시 시도하세요.');
    throw new RepoError(friendly(m));
  };
  return {
    async user() {
      const { data } = await client.auth.getSession();
      return toUser(data.session?.user);
    },
    onChange(cb) {
      const { data } = client.auth.onAuthStateChange((_e, session) => setTimeout(() => cb(toUser(session?.user)), 0));
      return () => data.subscription.unsubscribe();
    },
    async signIn(email, password) {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) fail(error);
    },
    async signUp(email, password) {
      const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo() } });
      if (error) fail(error);
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw new RepoError('이미 가입된 이메일입니다. 로그인해 주세요.');
      return { needsConfirm: !data.session };
    },
    async sendMagicLink(email) {
      const { error } = await client.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo() } });
      if (error) fail(error);
    },
    async signOut() {
      await client.auth.signOut();
    },
  };
}

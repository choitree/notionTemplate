/**
 * 저장소 인터페이스. 구현: SupabaseRepo(실제 서비스), MemoryRepo(데모·테스트)
 * 두 구현은 같은 계약 테스트(contract.test.ts)를 통과해야 한다.
 */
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

export interface AuthApi {
  user(): Promise<User | null>;
  onChange(cb: (user: User | null) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  /** needsConfirm = 이메일 인증을 기다림 */
  signUp(email: string, password: string): Promise<{ needsConfirm: boolean }>;
  sendMagicLink(email: string): Promise<void>;
  signOut(): Promise<void>;
}

export interface TxQuery {
  from?: string;
  to?: string;
  accountId?: string;
  importId?: string;
}

export interface Repo {
  readonly kind: 'supabase' | 'memory';
  auth: AuthApi;

  listWorkspaces(): Promise<Workspace[]>;
  createWorkspace(input: Pick<Workspace, 'name' | 'kind' | 'base_currency' | 'country' | 'time_zone'>): Promise<Workspace>;
  updateWorkspace(id: string, patch: Partial<Pick<Workspace, 'name' | 'kind' | 'base_currency' | 'country' | 'time_zone' | 'settings'>>): Promise<void>;

  listAccounts(workspaceId: string): Promise<Account[]>;
  saveAccount(input: Omit<Account, 'id' | 'import_profile' | 'closed_on'> & { id?: string; closed_on?: string | null }): Promise<Account>;
  deleteAccount(id: string): Promise<void>;
  accountBalances(workspaceId: string): Promise<AccountBalance[]>;

  listCategories(workspaceId: string): Promise<Category[]>;
  saveCategory(input: Omit<Category, 'id' | 'sort' | 'color'> & { id?: string; color?: string | null; sort?: number }): Promise<Category>;

  listActivities(workspaceId: string): Promise<Activity[]>;
  saveActivity(input: Omit<Activity, 'id'> & { id?: string }): Promise<Activity>;

  listTransactions(workspaceId: string, q?: TxQuery): Promise<Transaction[]>;
  saveTransaction(input: SaveTransactionInput, allocations?: { amount_minor: number; category_id: string | null; activity_id: string | null }[]): Promise<string>;
  deleteTransaction(id: string): Promise<void>;
  /** 계좌의 기존 거래 dedupe 키 (기간 안) */
  dedupeKeys(accountId: string, from: string, to: string): Promise<string[]>;

  commitImport(accountId: string, fileName: string, profile: string | null, rows: CommitRow[], stats: Record<string, unknown>): Promise<string>;
  listImports(workspaceId: string): Promise<ImportRecord[]>;
  revertImport(importId: string): Promise<number>;

  linkTransfer(outId: string, inId: string | null, kind: TransferKind, fxRate?: number | null): Promise<string>;
  unlinkTransfer(transferId: string): Promise<void>;

  monthlyTotals(workspaceId: string, fromMonth: string, toMonth: string): Promise<MonthlyRow[]>;

  learnedRules(workspaceId: string): Promise<LearnedRule[]>;
  saveRules(workspaceId: string, rules: LearnedRule[]): Promise<void>;
}

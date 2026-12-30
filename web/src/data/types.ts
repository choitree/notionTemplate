/** 데이터베이스 행과 같은 모양 (snake_case 유지: API 응답을 그대로 씀) */
import type { MonthlyRow } from '../domain/analytics';

export type { MonthlyRow };

export type WorkspaceKind = 'personal' | 'family' | 'business' | 'assets';
export type Role = 'owner' | 'editor' | 'viewer' | 'advisor';

export interface WorkspaceSettings {
  warn: number;
  alert: number;
  lookback: number;
}

export interface Workspace {
  id: string;
  name: string;
  kind: WorkspaceKind;
  base_currency: string;
  country: string | null;
  time_zone: string;
  settings: WorkspaceSettings;
  role?: Role;
}

export type AccountKind = 'credit_card' | 'debit_card' | 'checking' | 'savings' | 'cash' | 'brokerage' | 'loan';

export interface Account {
  id: string;
  workspace_id: string;
  name: string;
  kind: AccountKind;
  institution: string | null;
  country: string;
  currency: string;
  last4: string | null;
  import_profile: string | null;
  closed_on: string | null;
}

export interface AccountBalance {
  account_id: string;
  workspace_id: string;
  currency: string;
  net_minor: number;
  transaction_count: number;
  last_posted_on: string | null;
}

export interface Category {
  id: string;
  workspace_id: string | null;
  name: string;
  flow: 'expense' | 'income';
  is_recurring: boolean;
  color: string | null;
  sort: number;
}

export type ActivityKind = 'trip' | 'project' | 'event' | 'vehicle' | 'property' | 'contract' | 'subscription' | 'other';

export interface Activity {
  id: string;
  workspace_id: string;
  kind: ActivityKind;
  title: string;
  starts_on: string | null;
  ends_on: string | null;
  country: string | null;
  place: string | null;
  tags: string[];
}

export interface Allocation {
  id?: string;
  amount_minor: number;
  category_id: string | null;
  activity_id: string | null;
  note?: string | null;
}

export type TransferKind = 'card_payment' | 'between_accounts' | 'fx_exchange' | 'owner_contribution' | 'owner_draw';

export interface TransferLink {
  id: string;
  kind: TransferKind;
  role: 'out' | 'in';
  partner_id: string | null;
  fx_rate: number | null;
}

export interface Transaction {
  id: string;
  workspace_id: string;
  account_id: string;
  posted_on: string;
  amount_minor: number;
  currency: string;
  original_amount_minor: number | null;
  original_currency: string | null;
  description: string;
  merchant_key: string | null;
  kind: 'normal' | 'refund' | 'fee' | 'interest' | 'transfer';
  status: 'pending' | 'posted';
  tags: string[];
  memo: string | null;
  import_id: string | null;
  import_row: number | null;
  dedupe_key: string;
  allocations: Allocation[];
  transfer: TransferLink | null;
}

export interface ImportRecord {
  id: string;
  workspace_id: string;
  account_id: string;
  file_name: string;
  profile: string | null;
  status: 'parsed' | 'committed' | 'reverted';
  stats: Record<string, unknown>;
  created_at: string;
}

/** commit_import 에 넘기는 행 */
export interface CommitRow {
  posted_on: string;
  amount_minor: number;
  original_amount_minor?: number | null;
  original_currency?: string | null;
  description: string;
  merchant_key?: string | null;
  kind?: 'normal' | 'refund';
  tags?: string[];
  import_row?: number;
  dedupe_key: string;
  category_id?: string | null;
  activity_id?: string | null;
  transfer_kind?: 'card_payment' | 'between_accounts' | 'fx_exchange';
}

export interface SaveTransactionInput {
  id?: string;
  account_id: string;
  posted_on: string;
  amount_minor: number;
  original_amount_minor?: number | null;
  original_currency?: string | null;
  description: string;
  merchant_key?: string | null;
  kind?: 'normal' | 'refund' | 'fee' | 'interest';
  tags?: string[];
  memo?: string | null;
  category_id?: string | null;
  activity_id?: string | null;
}

export interface LearnedRule {
  flow: 'expense' | 'income';
  match_merchant_key: string;
  category_id: string;
  source: 'user' | 'learned';
}

export interface User {
  id: string;
  email: string | null;
}

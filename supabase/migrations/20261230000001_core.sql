-- =====================================================================
-- 1단계 핵심 스키마: 워크스페이스 · 계좌 · 거래 · 배분 · 이체 · 활동 · 일정 · 가져오기
-- 설계: "가계부 캘린더 서비스 설계: 한국·미국 통합과 데이터 모델"
--
-- 원칙
--  - 모든 데이터는 워크스페이스에 속하고, 권한은 워크스페이스 멤버십으로만 정한다 (RLS)
--  - 금액은 ISO 4217 최소 단위 정수(bigint). 나간 돈은 음수, 들어온 돈은 양수
--  - 거래는 실제로 빠져나간 계좌의 통화로 저장. 해외 결제의 청구서 금액은 original_* 에
--  - 여러 테이블을 함께 바꾸는 쓰기는 함수(RPC)로만 한다 (배분 합계 제약 때문)
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- ---------------------------------------------------------------------
-- 사용자 설정
-- ---------------------------------------------------------------------
create table public.profiles (
  id               uuid primary key references auth.users (id) on delete cascade,
  display_currency char(3) not null default 'KRW', -- 환산 합계(보조)에 쓰는 통화
  locale           text not null default 'ko-KR',
  time_zone        text not null default 'Asia/Seoul',
  created_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 워크스페이스와 멤버
-- ---------------------------------------------------------------------
create table public.workspaces (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (length(trim(name)) > 0),
  kind          text not null default 'personal' check (kind in ('personal', 'family', 'business', 'assets')),
  base_currency char(3) not null default 'KRW',
  country       char(2),
  time_zone     text not null default 'Asia/Seoul',
  settings      jsonb not null default '{"warn": 0.15, "alert": 0.3, "lookback": 2}',
  created_by    uuid not null default auth.uid() references auth.users (id),
  created_at    timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  role         text not null check (role in ('owner', 'editor', 'viewer', 'advisor')),
  scope        jsonb, -- advisor: 볼 수 있는 계좌·카테고리·기간 제한 (3단계에서 적용)
  created_at   timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index on public.workspace_members (user_id);

-- 멤버 여부 (RLS에서 사용). security definer: 정책 안에서 members 테이블을 다시 RLS로 읽지 않게
create function public.is_member(ws uuid, roles text[] default null)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = ws
      and m.user_id = auth.uid()
      and (roles is null or m.role = any (roles))
  );
$$;

create function public.can_edit(ws uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$ select public.is_member(ws, array['owner', 'editor']); $$;

-- ---------------------------------------------------------------------
-- 분류
-- ---------------------------------------------------------------------
create table public.categories (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces (id) on delete cascade, -- null = 기본 제공 견본
  parent_id    uuid references public.categories (id) on delete set null,
  name         text not null,
  flow         text not null check (flow in ('expense', 'income')),
  is_recurring boolean not null default false,
  color        text,
  sort         int not null default 0,
  unique (workspace_id, name)
);

-- ---------------------------------------------------------------------
-- 활동 · 일정
-- ---------------------------------------------------------------------
create table public.activities (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  parent_id    uuid references public.activities (id) on delete set null,
  kind         text not null check (kind in ('trip', 'project', 'event', 'vehicle', 'property', 'contract', 'subscription', 'other')),
  title        text not null,
  starts_on    date,
  ends_on      date,
  country      char(2),
  place        text,
  attributes   jsonb not null default '{}',
  tags         text[] not null default '{}',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);
create index on public.activities (workspace_id, starts_on);

create table public.events (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  activity_id  uuid references public.activities (id) on delete cascade,
  title        text not null,
  start_date   date not null,
  end_date     date,
  starts_at    timestamptz,
  time_zone    text,
  rrule        text, -- RFC 5545
  kind         text not null default 'event' check (kind in ('event', 'deadline', 'reminder')),
  template_key text,
  created_at   timestamptz not null default now()
);
create index on public.events (workspace_id, start_date);

-- ---------------------------------------------------------------------
-- 계좌 · 문서 · 가져오기
-- ---------------------------------------------------------------------
create table public.accounts (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  name           text not null,
  kind           text not null check (kind in ('credit_card', 'debit_card', 'checking', 'savings', 'cash', 'brokerage', 'loan')),
  institution    text,
  country        char(2) not null,
  currency       char(3) not null,
  last4          text check (last4 is null or last4 ~ '^[0-9]{2,4}$'), -- 끝자리만 저장
  import_profile text, -- 마지막으로 판별된 파일 형식
  closed_on      date,
  created_at     timestamptz not null default now()
);
create index on public.accounts (workspace_id);

create table public.documents (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  storage_path text not null,
  file_name    text not null,
  mime_type    text,
  size_bytes   bigint,
  sha256       text not null,
  created_at   timestamptz not null default now()
);

create table public.imports (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  account_id   uuid not null references public.accounts (id) on delete cascade,
  document_id  uuid references public.documents (id) on delete set null, -- 원본 파일 (저장소 설정 후)
  file_name    text not null,
  profile      text,
  status       text not null default 'parsed' check (status in ('parsed', 'committed', 'reverted')),
  stats        jsonb not null default '{}',
  created_by   uuid not null default auth.uid() references auth.users (id),
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 거래 · 배분 · 이체
-- ---------------------------------------------------------------------
create table public.transactions (
  id                    uuid primary key default gen_random_uuid(),
  workspace_id          uuid not null references public.workspaces (id) on delete cascade,
  account_id            uuid not null references public.accounts (id) on delete restrict,
  posted_on             date not null,
  occurred_at           timestamptz,
  amount_minor          bigint not null check (amount_minor <> 0),
  currency              char(3) not null,
  original_amount_minor bigint,
  original_currency     char(3),
  description           text not null,
  merchant_key          text,
  kind                  text not null default 'normal' check (kind in ('normal', 'refund', 'fee', 'interest', 'transfer')),
  status                text not null default 'posted' check (status in ('pending', 'posted')),
  tags                  text[] not null default '{}',
  memo                  text,
  import_id             uuid references public.imports (id) on delete set null,
  import_row            int,
  dedupe_key            text not null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  deleted_at            timestamptz,
  check ((original_amount_minor is null) = (original_currency is null)),
  check (original_currency is null or original_currency <> currency)
);
create index on public.transactions (workspace_id, posted_on) where deleted_at is null;
create index on public.transactions (account_id, dedupe_key) where deleted_at is null;
create index on public.transactions (import_id);
create index on public.transactions using gin (description gin_trgm_ops);

create table public.allocations (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces (id) on delete cascade, -- = 거래의 워크스페이스 (RLS용)
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  amount_minor   bigint not null,
  category_id    uuid references public.categories (id) on delete set null,
  activity_id    uuid references public.activities (id) on delete set null,
  note           text
);
create index on public.allocations (transaction_id);
create index on public.allocations (activity_id) where activity_id is not null;
create index on public.allocations (workspace_id, category_id);

create table public.transfers (
  id                 uuid primary key default gen_random_uuid(),
  out_transaction_id uuid not null unique references public.transactions (id) on delete cascade,
  in_transaction_id  uuid unique references public.transactions (id) on delete cascade,
  out_workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  in_workspace_id    uuid references public.workspaces (id) on delete cascade,
  kind               text not null check (kind in ('card_payment', 'between_accounts', 'fx_exchange', 'owner_contribution', 'owner_draw')),
  fx_rate            numeric(18, 8),
  created_at         timestamptz not null default now(),
  check (in_transaction_id is null or in_transaction_id <> out_transaction_id)
);

create table public.document_links (
  document_id    uuid not null references public.documents (id) on delete cascade,
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  transaction_id uuid references public.transactions (id) on delete cascade,
  activity_id    uuid references public.activities (id) on delete cascade,
  event_id       uuid references public.events (id) on delete cascade,
  check (num_nonnulls(transaction_id, activity_id, event_id) = 1)
);

create table public.rules (
  id                    uuid primary key default gen_random_uuid(),
  workspace_id          uuid not null references public.workspaces (id) on delete cascade,
  flow                  text not null check (flow in ('expense', 'income')),
  match_merchant_key    text,
  match_issuer_category text,
  category_id           uuid references public.categories (id) on delete cascade,
  activity_id           uuid references public.activities (id) on delete cascade,
  source                text not null check (source in ('user', 'learned')),
  updated_at            timestamptz not null default now(),
  check (num_nonnulls(match_merchant_key, match_issuer_category) >= 1),
  -- 가맹점 규칙은 워크스페이스·방향별로 하나 (API의 upsert on_conflict 대상)
  constraint rules_merchant_unique unique (workspace_id, flow, match_merchant_key)
);

create table public.fx_rates (
  rate_date date not null,
  base      char(3) not null,
  quote     char(3) not null,
  rate      numeric(18, 8) not null check (rate > 0),
  source    text not null,
  primary key (rate_date, base, quote, source)
);

-- =====================================================================
-- 무결성 트리거
-- =====================================================================

-- 새 워크스페이스: 만든 사람을 소유자로, 기본 카테고리를 복사
create function public.on_workspace_created()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.workspace_members (workspace_id, user_id, role) values (new.id, new.created_by, 'owner');
  insert into public.categories (workspace_id, name, flow, is_recurring, color, sort)
  select new.id, c.name, c.flow, c.is_recurring, c.color, c.sort
  from public.categories c where c.workspace_id is null;
  return new;
end $$;
create trigger workspace_created after insert on public.workspaces
  for each row execute function public.on_workspace_created();

-- 거래: 계좌와 같은 워크스페이스·통화여야 함
create function public.check_transaction()
returns trigger language plpgsql set search_path = ''
as $$
declare a record;
begin
  select workspace_id, currency into a from public.accounts where id = new.account_id;
  if a.workspace_id is distinct from new.workspace_id then
    raise exception 'transaction workspace must match its account' using errcode = '23514';
  end if;
  if new.currency is null then new.currency := a.currency; end if;
  if new.currency <> a.currency then
    raise exception 'transaction currency % must match account currency %', new.currency, a.currency using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger transaction_check before insert or update on public.transactions
  for each row execute function public.check_transaction();

-- 배분: 거래와 같은 워크스페이스, 카테고리·활동도 같은 워크스페이스
create function public.check_allocation()
returns trigger language plpgsql set search_path = ''
as $$
declare ws uuid;
begin
  select workspace_id into ws from public.transactions where id = new.transaction_id;
  new.workspace_id := ws;
  if new.category_id is not null and not exists (
    select 1 from public.categories where id = new.category_id and workspace_id = ws) then
    raise exception 'category belongs to another workspace' using errcode = '23514';
  end if;
  if new.activity_id is not null and not exists (
    select 1 from public.activities where id = new.activity_id and workspace_id = ws) then
    raise exception 'activity belongs to another workspace' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger allocation_check before insert or update on public.allocations
  for each row execute function public.check_allocation();

-- 배분 합계 = 거래 금액 (이체·삭제된 거래는 배분 없음). 트랜잭션 끝에 검사
create function public.check_allocation_sum()
returns trigger language plpgsql set search_path = ''
as $$
declare
  tx_id uuid;
  t record;
  s bigint;
  n int;
begin
  -- 분기마다 따로 써야 함: 한 식 안에 쓰면 다른 테이블의 필드도 해석하려다 오류
  if tg_table_name = 'transactions' then
    tx_id := new.id;
  elsif tg_op = 'DELETE' then
    tx_id := old.transaction_id;
  else
    tx_id := new.transaction_id;
  end if;
  select amount_minor, kind, deleted_at into t from public.transactions where id = tx_id;
  if not found then return null; end if; -- 거래 자체가 지워짐
  select coalesce(sum(amount_minor), 0), count(*) into s, n from public.allocations where transaction_id = tx_id;
  if t.kind = 'transfer' or t.deleted_at is not null then
    if n > 0 and t.kind = 'transfer' then
      raise exception 'transfer transaction % must not have allocations', tx_id using errcode = '23514';
    end if;
  elsif s <> t.amount_minor then
    raise exception 'allocations of transaction % sum to %, expected %', tx_id, s, t.amount_minor using errcode = '23514';
  end if;
  return null;
end $$;
create constraint trigger allocation_sum_on_allocations
  after insert or update or delete on public.allocations
  deferrable initially deferred for each row execute function public.check_allocation_sum();
create constraint trigger allocation_sum_on_transactions
  after insert or update of amount_minor, kind, deleted_at on public.transactions
  deferrable initially deferred for each row execute function public.check_allocation_sum();

-- 이체: 워크스페이스를 거래에서 채움
create function public.fill_transfer()
returns trigger language plpgsql set search_path = ''
as $$
begin
  select workspace_id into new.out_workspace_id from public.transactions where id = new.out_transaction_id;
  if new.in_transaction_id is not null then
    select workspace_id into new.in_workspace_id from public.transactions where id = new.in_transaction_id;
  else
    new.in_workspace_id := null;
  end if;
  return new;
end $$;
create trigger transfer_fill before insert or update on public.transfers
  for each row execute function public.fill_transfer();

-- =====================================================================
-- 행 수준 보안
-- =====================================================================
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.categories enable row level security;
alter table public.activities enable row level security;
alter table public.events enable row level security;
alter table public.accounts enable row level security;
alter table public.documents enable row level security;
alter table public.imports enable row level security;
alter table public.transactions enable row level security;
alter table public.allocations enable row level security;
alter table public.transfers enable row level security;
alter table public.document_links enable row level security;
alter table public.rules enable row level security;
alter table public.fx_rates enable row level security;

create policy profiles_own on public.profiles for all to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy ws_select on public.workspaces for select to authenticated using (public.is_member(id));
create policy ws_insert on public.workspaces for insert to authenticated with check (created_by = (select auth.uid()));
create policy ws_update on public.workspaces for update to authenticated using (public.is_member(id, array['owner'])) with check (public.is_member(id, array['owner']));
create policy ws_delete on public.workspaces for delete to authenticated using (public.is_member(id, array['owner']));

create policy members_select on public.workspace_members for select to authenticated using (public.is_member(workspace_id));
create policy members_write on public.workspace_members for all to authenticated
  using (public.is_member(workspace_id, array['owner'])) with check (public.is_member(workspace_id, array['owner']));

-- 기본 카테고리 견본은 누구나 읽기, 워크스페이스 카테고리는 멤버만
create policy categories_select on public.categories for select to authenticated
  using (workspace_id is null or public.is_member(workspace_id));
create policy categories_write on public.categories for all to authenticated
  using (workspace_id is not null and public.can_edit(workspace_id))
  with check (workspace_id is not null and public.can_edit(workspace_id));

-- 워크스페이스에 속한 일반 테이블: 읽기 = 멤버, 쓰기 = 소유자·편집자
do $$
declare t text;
begin
  foreach t in array array['activities', 'events', 'accounts', 'documents', 'imports', 'transactions', 'allocations', 'document_links', 'rules'] loop
    execute format('create policy %1$s_select on public.%1$s for select to authenticated using (public.is_member(workspace_id))', t);
    execute format('create policy %1$s_insert on public.%1$s for insert to authenticated with check (public.can_edit(workspace_id))', t);
    execute format('create policy %1$s_update on public.%1$s for update to authenticated using (public.can_edit(workspace_id)) with check (public.can_edit(workspace_id))', t);
    execute format('create policy %1$s_delete on public.%1$s for delete to authenticated using (public.can_edit(workspace_id))', t);
  end loop;
end $$;

-- 이체: 양쪽 워크스페이스 중 하나의 멤버면 읽기, 양쪽 모두 편집 권한이 있어야 쓰기
create policy transfers_select on public.transfers for select to authenticated
  using (public.is_member(out_workspace_id) or (in_workspace_id is not null and public.is_member(in_workspace_id)));
create policy transfers_write on public.transfers for all to authenticated
  using (public.can_edit(out_workspace_id) and (in_workspace_id is null or public.can_edit(in_workspace_id)))
  with check (public.can_edit(out_workspace_id) and (in_workspace_id is null or public.can_edit(in_workspace_id)));

create policy fx_select on public.fx_rates for select to authenticated using (true);

revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke insert, update, delete on public.fx_rates from authenticated;

-- =====================================================================
-- 집계 뷰 (호출한 사람의 권한으로 실행 → RLS 적용)
-- =====================================================================
create view public.v_monthly_totals with (security_invoker = true) as
select t.workspace_id,
       a.category_id,
       t.currency,                                               -- 실제 지출 통화 (계좌)
       coalesce(t.original_currency, t.currency)  as bill_currency, -- 청구서 통화
       date_trunc('month', t.posted_on)::date     as month,
       sum(a.amount_minor)                        as amount_minor,  -- 실제 지출 (나간 돈 음수)
       sum(case when t.original_amount_minor is null then a.amount_minor
                else round(a.amount_minor::numeric * t.original_amount_minor / t.amount_minor)::bigint
           end)                                   as bill_amount_minor,
       coalesce(sum(a.amount_minor) filter (where act.kind = 'trip'), 0) as trip_amount_minor,
       count(*)                                   as allocation_count
from public.allocations a
join public.transactions t    on t.id = a.transaction_id
left join public.activities act on act.id = a.activity_id
where t.deleted_at is null
  and t.kind <> 'transfer'
  and t.status = 'posted'
group by 1, 2, 3, 4, 5;

create view public.v_account_balances with (security_invoker = true) as
select acc.id as account_id, acc.workspace_id, acc.currency,
       coalesce(sum(t.amount_minor) filter (where t.deleted_at is null and t.status = 'posted'), 0) as net_minor,
       count(t.id) filter (where t.deleted_at is null) as transaction_count,
       max(t.posted_on) filter (where t.deleted_at is null) as last_posted_on
from public.accounts acc
left join public.transactions t on t.account_id = acc.id
group by acc.id;

grant select on public.v_monthly_totals, public.v_account_balances to authenticated;

-- =====================================================================
-- 쓰기 함수 (RPC). security invoker: 호출한 사람의 RLS가 그대로 적용됨
-- =====================================================================

-- 가져오기 확정: 미리보기에서 고른 행을 한 번에 거래 + 배분으로 저장
-- p_rows: [{posted_on, amount_minor, original_amount_minor?, original_currency?, description, merchant_key?,
--           kind?, tags?, import_row?, dedupe_key, category_id?, activity_id?, transfer_kind?}]
-- transfer_kind 가 있는 행은 배분 없이 이체(상대 거래 미정)로 저장
create function public.commit_import(p_account uuid, p_file_name text, p_profile text, p_rows jsonb, p_stats jsonb default '{}')
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  acc record;
  imp uuid;
  r jsonb;
  tx uuid;
  n int := 0;
begin
  select id, workspace_id, currency into acc from public.accounts where id = p_account;
  if not found then raise exception 'account not found' using errcode = '42704'; end if;

  insert into public.imports (workspace_id, account_id, file_name, profile, status, stats)
  values (acc.workspace_id, acc.id, p_file_name, p_profile, 'committed', p_stats)
  returning id into imp;

  for r in select * from jsonb_array_elements(p_rows) loop
    insert into public.transactions (workspace_id, account_id, posted_on, amount_minor, currency,
      original_amount_minor, original_currency, description, merchant_key, kind, tags, import_id, import_row, dedupe_key)
    values (acc.workspace_id, acc.id, (r->>'posted_on')::date, (r->>'amount_minor')::bigint, acc.currency,
      (r->>'original_amount_minor')::bigint, nullif(r->>'original_currency', ''), r->>'description', r->>'merchant_key',
      case when r ? 'transfer_kind' then 'transfer' else coalesce(r->>'kind', 'normal') end,
      coalesce(array(select jsonb_array_elements_text(r->'tags')), '{}'), imp, (r->>'import_row')::int, r->>'dedupe_key')
    returning id into tx;

    if r ? 'transfer_kind' then
      insert into public.transfers (out_transaction_id, kind) values (tx, r->>'transfer_kind');
    else
      insert into public.allocations (workspace_id, transaction_id, amount_minor, category_id, activity_id)
      values (acc.workspace_id, tx, (r->>'amount_minor')::bigint, (r->>'category_id')::uuid, (r->>'activity_id')::uuid);
    end if;
    n := n + 1;
  end loop;

  update public.imports set stats = stats || jsonb_build_object('committed', n) where id = imp;
  update public.accounts set import_profile = coalesce(p_profile, import_profile) where id = acc.id;
  return imp;
end $$;

-- 가져오기 되돌리기: 그때 들어온 거래를 모두 지움(표시).
-- 그 거래와 이체로 묶여 있던 다른 거래는 "상대가 없는 한쪽 이체"로 남긴다 (계속 합계에서 빠짐)
create function public.revert_import(p_import uuid)
returns int
language plpgsql security invoker set search_path = ''
as $$
declare n int;
begin
  -- 짝이 남는 이체: 남는 쪽을 out 으로, in 은 비움
  update public.transfers tr
  set out_transaction_id = case when g_out.id is not null then tr.in_transaction_id else tr.out_transaction_id end,
      in_transaction_id  = null
  from public.transfers t2
  left join public.transactions g_out on g_out.id = t2.out_transaction_id and g_out.import_id = p_import
  left join public.transactions g_in  on g_in.id  = t2.in_transaction_id  and g_in.import_id  = p_import
  where tr.id = t2.id
    and t2.in_transaction_id is not null
    and (g_out.id is null) <> (g_in.id is null);
  -- 남는 짝이 없는 이체는 지움
  delete from public.transfers tr
  using public.transactions t
  where t.import_id = p_import and (tr.out_transaction_id = t.id or tr.in_transaction_id = t.id);

  delete from public.allocations a using public.transactions t where a.transaction_id = t.id and t.import_id = p_import;
  update public.transactions set deleted_at = now() where import_id = p_import and deleted_at is null;
  get diagnostics n = row_count;
  update public.imports set status = 'reverted' where id = p_import;
  return n;
end $$;

-- 두 거래를 이체로 묶기 (한쪽만 있으면 p_in = null). 배분은 지운다
create function public.link_transfer(p_out uuid, p_in uuid, p_kind text, p_fx_rate numeric default null)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare v_id uuid;
begin
  delete from public.allocations a where a.transaction_id in (p_out, p_in);
  update public.transactions t set kind = 'transfer' where t.id in (p_out, p_in);
  -- 양쪽 중 이미 한쪽 이체로 저장된 것(카드 명세서의 납부 행 등)은 지우고 한 쌍으로 다시 만든다
  delete from public.transfers tr
  where tr.in_transaction_id is null and tr.out_transaction_id in (p_out, p_in);
  insert into public.transfers (out_transaction_id, in_transaction_id, kind, fx_rate)
  values (p_out, p_in, p_kind, p_fx_rate) returning transfers.id into v_id;
  return v_id;
end $$;

-- 이체 해제: 두 거래를 일반 거래로 되돌리고 미분류 배분을 만든다
create function public.unlink_transfer(p_transfer uuid)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare tr record;
begin
  select * into tr from public.transfers where id = p_transfer;
  if not found then return; end if;
  delete from public.transfers where id = p_transfer;
  update public.transactions set kind = 'normal' where id in (tr.out_transaction_id, tr.in_transaction_id);
  insert into public.allocations (workspace_id, transaction_id, amount_minor)
  select workspace_id, id, amount_minor from public.transactions where id in (tr.out_transaction_id, tr.in_transaction_id);
end $$;

-- 거래 하나 저장(추가·수정) + 배분 교체. p_allocations: [{amount_minor, category_id?, activity_id?, note?}]
-- 배분을 생략하면 거래 금액 전체를 미분류(또는 p_category)로
create function public.save_transaction(p_tx jsonb, p_allocations jsonb default null)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  tx uuid := nullif(p_tx->>'id', '')::uuid;
  acc record;
  -- 컬럼 이름과 겹치는 변수 없음 (tx, acc)
begin
  select id, workspace_id, currency into acc from public.accounts where id = (p_tx->>'account_id')::uuid;
  if not found then raise exception 'account not found' using errcode = '42704'; end if;
  if tx is null then
    insert into public.transactions (workspace_id, account_id, posted_on, amount_minor, currency, original_amount_minor,
      original_currency, description, merchant_key, kind, tags, memo, dedupe_key)
    values (acc.workspace_id, acc.id, (p_tx->>'posted_on')::date, (p_tx->>'amount_minor')::bigint, acc.currency,
      (p_tx->>'original_amount_minor')::bigint, nullif(p_tx->>'original_currency', ''), p_tx->>'description',
      p_tx->>'merchant_key', coalesce(p_tx->>'kind', 'normal'), coalesce(array(select jsonb_array_elements_text(p_tx->'tags')), '{}'),
      p_tx->>'memo', coalesce(p_tx->>'dedupe_key', 'manual:' || gen_random_uuid()))
    returning id into tx;
  else
    update public.transactions set
      account_id = acc.id, workspace_id = acc.workspace_id, currency = acc.currency,
      posted_on = (p_tx->>'posted_on')::date, amount_minor = (p_tx->>'amount_minor')::bigint,
      original_amount_minor = (p_tx->>'original_amount_minor')::bigint, original_currency = nullif(p_tx->>'original_currency', ''),
      description = p_tx->>'description', merchant_key = p_tx->>'merchant_key', kind = coalesce(p_tx->>'kind', kind),
      tags = coalesce(array(select jsonb_array_elements_text(p_tx->'tags')), tags), memo = p_tx->>'memo'
    where id = tx;
    if not found then raise exception 'transaction not found' using errcode = '42704'; end if;
  end if;

  if coalesce(p_tx->>'kind', '') <> 'transfer' then
    delete from public.allocations where transaction_id = tx;
    if p_allocations is null or jsonb_array_length(p_allocations) = 0 then
      insert into public.allocations (workspace_id, transaction_id, amount_minor, category_id, activity_id)
      values (acc.workspace_id, tx, (p_tx->>'amount_minor')::bigint, (p_tx->>'category_id')::uuid, (p_tx->>'activity_id')::uuid);
    else
      insert into public.allocations (workspace_id, transaction_id, amount_minor, category_id, activity_id, note)
      select acc.workspace_id, tx, (x->>'amount_minor')::bigint, (x->>'category_id')::uuid, (x->>'activity_id')::uuid, x->>'note'
      from jsonb_array_elements(p_allocations) x;
    end if;
  end if;
  return tx;
end $$;

create function public.delete_transaction(p_tx uuid)
returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  delete from public.transfers where out_transaction_id = p_tx or in_transaction_id = p_tx;
  delete from public.allocations where transaction_id = p_tx;
  update public.transactions set deleted_at = now() where id = p_tx;
end $$;

grant execute on function public.commit_import, public.revert_import, public.link_transfer, public.unlink_transfer,
  public.save_transaction, public.delete_transaction, public.is_member, public.can_edit to authenticated;
revoke execute on function public.commit_import, public.revert_import, public.link_transfer, public.unlink_transfer,
  public.save_transaction, public.delete_transaction from anon, public;

-- =====================================================================
-- 기본 카테고리 견본 (새 워크스페이스에 복사됨)
-- =====================================================================
insert into public.categories (workspace_id, name, flow, is_recurring, color, sort) values
  (null, '가스비', 'expense', true, '#e8590c', 10),
  (null, '전기비', 'expense', true, '#f59f00', 11),
  (null, '수도비', 'expense', true, '#1c7ed6', 12),
  (null, '관리비', 'expense', true, '#5c7cfa', 13),
  (null, '렌트', 'expense', true, '#3b5bdb', 14),
  (null, '통신비', 'expense', true, '#7048e8', 15),
  (null, '주유비', 'expense', true, '#c2255c', 16),
  (null, '보험료', 'expense', true, '#495057', 17),
  (null, '식비', 'expense', false, '#2f9e44', 20),
  (null, '외식/카페', 'expense', false, '#66a80f', 21),
  (null, '생활용품', 'expense', false, '#0ca678', 22),
  (null, '교통', 'expense', false, '#1098ad', 23),
  (null, '쇼핑', 'expense', false, '#d6336c', 24),
  (null, '의료', 'expense', false, '#f03e3e', 25),
  (null, '문화/여가', 'expense', false, '#ae3ec9', 26),
  (null, '교육', 'expense', false, '#5f3dc4', 27),
  (null, '경조사', 'expense', false, '#868e96', 28),
  (null, '항공', 'expense', false, '#339af0', 29),
  (null, '숙박', 'expense', false, '#9775fa', 30),
  (null, '수수료', 'expense', false, '#adb5bd', 31),
  (null, '기타', 'expense', false, '#ced4da', 99),
  (null, '급여', 'income', false, '#1971c2', 40),
  (null, '부수입', 'income', false, '#4dabf7', 41),
  (null, '이자·배당', 'income', false, '#74c0fc', 42),
  (null, '기타수입', 'income', false, '#a5d8ff', 49);

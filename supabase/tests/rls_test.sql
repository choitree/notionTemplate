-- 마이그레이션 검증: 행 수준 보안, 배분 합계, 통화 일치, 가져오기·이체·되돌리기, 집계 뷰
-- 사용자 u1(소유자), u2(다른 사람). 실패해야 하는 것은 DO 블록 안에서 예외를 확인한다.
\set u1 '''{"sub":"11111111-1111-1111-1111-111111111111"}'''
\set u2 '''{"sub":"22222222-2222-2222-2222-222222222222"}'''

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'u1@example.com'),
  ('22222222-2222-2222-2222-222222222222', 'u2@example.com');

-- 1. 워크스페이스 만들기 → 소유자 멤버 + 기본 카테고리 복사 ---------------------------------
begin;
set local role authenticated;
set local "request.jwt.claims" = :u1;
insert into workspaces (id, name, kind, base_currency, country, time_zone)
values ('aaaaaaaa-0000-0000-0000-000000000001', '개인 생활', 'personal', 'KRW', 'KR', 'Asia/Seoul');
insert into accounts (id, workspace_id, name, kind, institution, country, currency, last4) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '신한카드', 'credit_card', 'shinhan', 'KR', 'KRW', '1234'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'Chase Checking', 'checking', 'chase', 'US', 'USD', '9876'),
  ('bbbbbbbb-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', '신한 입출금', 'checking', 'shinhan', 'KR', 'KRW', null),
  ('bbbbbbbb-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000001', 'Amex Gold', 'credit_card', 'amex', 'US', 'USD', '1005');
do $$ begin
  assert (select count(*) from workspace_members where workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001' and role = 'owner') = 1, 'owner member created';
  assert (select count(*) from categories where workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 25, 'categories copied';
end $$;
commit;

-- 2. 거래 저장(RPC) · 배분 합계 · 통화 일치 ----------------------------------------------------
begin;
set local role authenticated;
set local "request.jwt.claims" = :u1;
select save_transaction(jsonb_build_object(
  'account_id', 'bbbbbbbb-0000-0000-0000-000000000001', 'posted_on', '2026-11-03', 'amount_minor', -50000,
  'description', '이마트 성수점', 'category_id', (select id from categories where workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001' and name = '식비'))) is not null as saved;
-- 나눠 배분: 코스트코 -201.33 달러 = 식비 150 + 생활용품 51.33
select save_transaction(
  jsonb_build_object('account_id', 'bbbbbbbb-0000-0000-0000-000000000004', 'posted_on', '2026-11-04', 'amount_minor', -20133, 'description', 'COSTCO WHSE #0423'),
  jsonb_build_array(
    jsonb_build_object('amount_minor', -15000, 'category_id', (select id from categories where workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001' and name = '식비')),
    jsonb_build_object('amount_minor', -5133, 'category_id', (select id from categories where workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001' and name = '생활용품'))
  )) is not null as split_saved;
commit;

do $$ begin
  -- 배분 없이 거래만 넣으면 커밋 시점에 거부
  begin
    insert into transactions (workspace_id, account_id, posted_on, amount_minor, currency, description, dedupe_key)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-11-05', -1000, 'KRW', 'x', 'x');
    set constraints all immediate;
    raise exception 'FAIL: allocation sum not enforced';
  exception when check_violation then null;
  end;
  -- 배분 합계가 틀려도 거부
  begin
    perform save_transaction(
      jsonb_build_object('account_id', 'bbbbbbbb-0000-0000-0000-000000000001', 'posted_on', '2026-11-05', 'amount_minor', -1000, 'description', 'y'),
      jsonb_build_array(jsonb_build_object('amount_minor', -900)));
    set constraints all immediate;
    raise exception 'FAIL: wrong allocation sum accepted';
  exception when check_violation then null;
  end;
  -- 원화 계좌에 달러 거래는 거부
  begin
    insert into transactions (workspace_id, account_id, posted_on, amount_minor, currency, description, dedupe_key)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-11-05', -1000, 'USD', 'x', 'x');
    raise exception 'FAIL: currency mismatch accepted';
  exception when check_violation then null;
  end;
end $$;

-- 3. 다른 사용자는 보이지도, 쓸 수도 없다 -------------------------------------------------------
begin;
set local role authenticated;
set local "request.jwt.claims" = :u2;
do $$ begin
  assert (select count(*) from workspaces) = 0, 'u2 sees no workspace';
  assert (select count(*) from transactions) = 0, 'u2 sees no transaction';
  assert (select count(*) from accounts) = 0, 'u2 sees no account';
  assert (select count(*) from v_monthly_totals) = 0, 'u2 sees no totals';
  assert (select count(*) from categories where workspace_id is null) = 25, 'templates readable';
  begin
    insert into accounts (workspace_id, name, kind, country, currency)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'hack', 'cash', 'KR', 'KRW');
    raise exception 'FAIL: u2 inserted into u1 workspace';
  exception when insufficient_privilege then null;
  end;
  begin
    perform save_transaction(jsonb_build_object('account_id', 'bbbbbbbb-0000-0000-0000-000000000001', 'posted_on', '2026-11-05', 'amount_minor', -1, 'description', 'hack'));
    raise exception 'FAIL: u2 used RPC on u1 account';
  exception when undefined_object then null; -- 계좌가 안 보이므로 'account not found'
  end;
  -- 남의 워크스페이스에 자기를 멤버로 넣기
  begin
    insert into workspace_members (workspace_id, user_id, role)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'owner');
    raise exception 'FAIL: u2 joined by itself';
  exception when insufficient_privilege then null;
  end;
end $$;
-- u2 자신의 워크스페이스
insert into workspaces (id, name, base_currency, country, time_zone)
values ('aaaaaaaa-0000-0000-0000-000000000002', 'u2 생활', 'USD', 'US', 'America/Los_Angeles');
commit;

-- 4. 열람자: 읽기만 가능 ----------------------------------------------------------------------
begin;
set local role authenticated;
set local "request.jwt.claims" = :u1;
insert into workspace_members (workspace_id, user_id, role)
values ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'viewer');
commit;
begin;
set local role authenticated;
set local "request.jwt.claims" = :u2;
do $$ begin
  assert (select count(*) from workspaces) = 2, 'viewer sees shared + own workspace';
  assert (select count(*) from transactions) = 2, 'viewer reads transactions';
  begin
    update accounts set name = 'renamed' where id = 'bbbbbbbb-0000-0000-0000-000000000001';
    assert not found, 'FAIL: viewer updated an account';
  end;
  -- 다른 워크스페이스의 카테고리를 내 거래 배분에 쓰기
  begin
    insert into accounts (id, workspace_id, name, kind, country, currency)
    values ('bbbbbbbb-0000-0000-0000-0000000000f2', 'aaaaaaaa-0000-0000-0000-000000000002', 'u2 cash', 'cash', 'US', 'USD');
    perform save_transaction(jsonb_build_object('account_id', 'bbbbbbbb-0000-0000-0000-0000000000f2', 'posted_on', '2026-11-05', 'amount_minor', -100,
      'description', 'cross', 'category_id', (select id from categories where workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001' and name = '식비')));
    raise exception 'FAIL: cross-workspace category accepted';
  exception when check_violation then null;
  end;
end $$;
commit;

-- 5. 가져오기 확정 · 해외 결제(청구서 통화) · 카드 대금 이체 · 되돌리기 ---------------------------
begin;
set local role authenticated;
set local "request.jwt.claims" = :u1;
-- 신한카드 명세서: 국내 결제 2건, 도쿄 결제 1건(¥3,000 → 27,450원), 카드 대금 납부 1건
select commit_import('bbbbbbbb-0000-0000-0000-000000000001', 'shinhan-2026-11.csv', 'kr_card_generic', jsonb_build_array(
  jsonb_build_object('posted_on', '2026-11-10', 'amount_minor', -6500, 'description', '스타벅스 강남점', 'dedupe_key', 'k1', 'import_row', 2,
                     'category_id', (select id from categories where workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001' and name = '외식/카페')),
  jsonb_build_object('posted_on', '2026-11-12', 'amount_minor', 39900, 'kind', 'refund', 'description', '쿠팡 취소', 'dedupe_key', 'k2', 'import_row', 3),
  jsonb_build_object('posted_on', '2026-11-15', 'amount_minor', -27450, 'original_amount_minor', -3000, 'original_currency', 'JPY',
                     'description', 'FAMILYMART TOKYO', 'dedupe_key', 'k3', 'import_row', 4),
  jsonb_build_object('posted_on', '2026-11-25', 'amount_minor', 1203400, 'description', '카드대금 결제', 'dedupe_key', 'k4', 'import_row', 5,
                     'transfer_kind', 'card_payment')
), '{"duplicates": 0}') as import_id \gset
-- 은행 계좌의 카드대금 출금을 같은 이체로 묶기
select save_transaction(jsonb_build_object('account_id', 'bbbbbbbb-0000-0000-0000-000000000003', 'posted_on', '2026-11-25',
  'amount_minor', -1203400, 'description', '신한카드 대금')) as bank_tx \gset
-- 은행 출금도 먼저 한쪽 이체로 저장돼 있던 경우 (양쪽 모두 한쪽 이체 → 한 쌍으로 합쳐져야 함)
select link_transfer(:'bank_tx', null, 'card_payment') is not null as bank_one_sided;
select link_transfer(:'bank_tx', (select id from transactions where dedupe_key = 'k4'), 'card_payment') is not null as linked;
commit;

begin;
set local role authenticated;
set local "request.jwt.claims" = :u1;
do $$
declare s record;
begin
  assert (select count(*) from transfers) = 1, 'one-sided transfer became a pair';
  assert (select count(*) from transfers where in_transaction_id is not null and out_transaction_id is not null) = 1, 'pair linked';
  assert (select count(*) from allocations a join transactions t on t.id = a.transaction_id where t.kind = 'transfer') = 0, 'transfers have no allocations';
  -- 11월 원화 지출 합계: -50000 -6500 +39900 -27450 = -44050 (카드대금 이체 1,203,400은 빠짐)
  select sum(amount_minor) as krw into s from v_monthly_totals where currency = 'KRW' and month = '2026-11-01';
  assert s.krw = -44050, format('KRW total %s', s.krw);
  -- 달러 지출은 따로: -201.33
  assert (select sum(amount_minor) from v_monthly_totals where currency = 'USD' and month = '2026-11-01') = -20133, 'USD total';
  -- 도쿄 결제: 실제 지출은 원화, 청구서 통화는 엔화
  assert (select bill_amount_minor from v_monthly_totals where bill_currency = 'JPY') = -3000, 'bill amount in JPY';
  assert (select amount_minor from v_monthly_totals where bill_currency = 'JPY') = -27450, 'paid amount in KRW';
  -- 계좌 잔액: 카드 = 지출 + 납부
  assert (select net_minor from v_account_balances where account_id = 'bbbbbbbb-0000-0000-0000-000000000001') = -50000 - 6500 + 39900 - 27450 + 1203400, 'card balance';
end $$;
-- 되돌리기
select revert_import(:'import_id') as reverted_rows;
do $$ begin
  assert (select count(*) from transactions where deleted_at is null and dedupe_key in ('k1', 'k2', 'k3', 'k4')) = 0, 'imported rows removed';
  -- 은행 쪽 카드대금 출금은 상대 없는 한쪽 이체로 남음 (계속 합계에서 빠짐)
  assert (select count(*) from transfers) = 1, 'partner keeps a one-sided transfer';
  assert (select in_transaction_id is null from transfers), 'one-sided';
  assert (select kind from transactions where description = '신한카드 대금') = 'transfer', 'partner still a transfer';
  assert (select count(*) from allocations a join transactions t on t.id = a.transaction_id where t.description = '신한카드 대금') = 0, 'partner has no allocation';
  assert (select status from imports) = 'reverted', 'import marked reverted';
  assert (select sum(amount_minor) from v_monthly_totals where currency = 'KRW' and month = '2026-11-01') = -50000, 'totals after revert';
end $$;
commit;

-- 6. 멤버에서 빠지면 다시 안 보임 --------------------------------------------------------------
begin;
set local role authenticated;
set local "request.jwt.claims" = :u1;
delete from workspace_members where user_id = '22222222-2222-2222-2222-222222222222' and workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001';
commit;
begin;
set local role authenticated;
set local "request.jwt.claims" = :u2;
do $$ begin
  assert (select count(*) from workspaces) = 1, 'removed viewer sees only own workspace';
  assert (select count(*) from transactions where workspace_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0, 'no rows after removal';
end $$;
commit;

-- 7. 로그인 안 한 요청(anon)은 아무것도 못 읽는다 --------------------------------------------------
begin;
set local role anon;
do $$ begin
  begin
    perform 1 from public.transactions limit 1;
    raise exception 'FAIL: anon read transactions';
  exception when insufficient_privilege then null;
  end;
end $$;
commit;

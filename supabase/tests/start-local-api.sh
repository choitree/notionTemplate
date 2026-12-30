#!/usr/bin/env bash
# 로컬 PostgreSQL + PostgREST 로 Supabase 데이터 API를 흉내 내고, 주어진 명령(계약 테스트)을 실행한다.
#   bash supabase/tests/start-local-api.sh -- npx vitest run src/data
# 필요: postgres 사용자로 psql·createdb 실행 가능, PostgREST 바이너리 (POSTGREST_BIN 또는 PATH 의 postgrest)
# 실제 Supabase 와 같은 점: 역할(anon/authenticated), JWT 의 sub → request.jwt.claims → auth.uid(), RLS
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
[ "${1:-}" = "--" ] && shift
BIN="${POSTGREST_BIN:-$(command -v postgrest || true)}"
if [ -z "$BIN" ]; then echo "PostgREST 바이너리가 없습니다 (POSTGREST_BIN)"; exit 1; fi

DB=gagyebu_api_$$
PORT="${API_PORT:-3911}"
PASS="local_$(openssl rand -hex 8)"
SECRET="$(openssl rand -hex 32)"
as_pg() { if [ "$(id -un)" = postgres ]; then "$@"; else su postgres -c "$(printf '%q ' "$@")"; fi; }
PSQL=(psql -v ON_ERROR_STOP=1 -q -X)

as_pg createdb "$DB"
cleanup() {
  [ -n "${PID:-}" ] && kill "$PID" 2>/dev/null || true
  as_pg dropdb --if-exists "$DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT
as_pg "${PSQL[@]}" -d "$DB" < "$DIR/auth_stub.sql"
# SQL은 표준 입력으로 넘김: postgres 사용자가 저장소 폴더를 읽을 수 없어도 됨 (CI 러너의 홈 폴더 등)
for f in "$DIR"/../migrations/*.sql; do as_pg "${PSQL[@]}" -d "$DB" < "$f"; done
as_pg "${PSQL[@]}" -d "$DB" <<SQL
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator login noinherit;
  end if;
end \$\$;
alter role authenticator password '$PASS';
grant anon, authenticated to authenticator;
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'u1@example.com'),
  ('22222222-2222-2222-2222-222222222222', 'u2@example.com')
on conflict do nothing;
SQL

CONF="$(mktemp)"
cat > "$CONF" <<CONF
db-uri = "postgres://authenticator:$PASS@127.0.0.1:5432/$DB"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$SECRET"
server-port = $PORT
server-host = "127.0.0.1"
CONF
"$BIN" "$CONF" >/tmp/postgrest-$$.log 2>&1 &
PID=$!
for _ in $(seq 1 50); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
  sleep 0.2
done
LOCAL_API_URL="http://127.0.0.1:$PORT" LOCAL_JWT_SECRET="$SECRET" "$@"

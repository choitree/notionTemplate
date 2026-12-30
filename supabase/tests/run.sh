#!/usr/bin/env bash
# 로컬 PostgreSQL 16에 새 데이터베이스를 만들고 마이그레이션 + RLS 테스트를 실행
# 사용: bash supabase/tests/run.sh   (postgres 사용자로 psql 실행 가능해야 함)
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
DB=gagyebu_test_$$
PSQL=(psql -v ON_ERROR_STOP=1 -q -X)
as_pg() { if [ "$(id -un)" = postgres ]; then "$@"; else su postgres -c "$(printf '%q ' "$@")"; fi; }
as_pg createdb "$DB"
trap 'as_pg dropdb --if-exists "$DB"' EXIT
as_pg "${PSQL[@]}" -d "$DB" < "$DIR/auth_stub.sql"
# SQL은 표준 입력으로 넘김: postgres 사용자가 저장소 폴더를 읽을 수 없어도 됨 (CI 러너의 홈 폴더 등)
for f in "$DIR"/../migrations/*.sql; do as_pg "${PSQL[@]}" -d "$DB" < "$f"; done
as_pg "${PSQL[@]}" -d "$DB" < "$DIR/rls_test.sql"
echo "supabase tests passed"

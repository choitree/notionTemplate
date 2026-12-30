# 가계부 캘린더

돈·시간·활동을 한곳에서 관리하고, 과거 같은 시기와 비교해 지금이 정상인지 알려주는 서비스입니다. 한국과 미국을 오가며 생활하는 사용자를 기준으로 두 나라의 카드·계좌·통화를 함께 다룹니다.

이 저장소에는 두 버전이 있습니다.

| 버전 | 위치 | 상태 |
|---|---|---|
| **새 버전 (1단계)** | [`web/`](web/) · 배포: `/app/` | 워크스페이스·계좌·통화별 저장, 카드사·은행 파일 가져오기, 이체 매칭. React + TypeScript + Supabase |
| 프로토타입 | 저장소 루트 (`index.html`, `js/`) · 배포: `/` | 대시보드·캘린더·여행 검색 등 전체 기능 시연. 새 버전이 기능을 따라잡으면 정리 |

설계 문서: 「가계부 캘린더 서비스 설계: 한국·미국 통합과 데이터 모델」

## 새 버전 (web/, 1단계)

**들어간 것**

- **워크스페이스:** 개인 생활·가족·사업체를 나눠 관리. 데이터와 권한은 워크스페이스 단위 (행 수준 보안)
- **계좌·카드:** 나라·통화가 고정된 계좌. 거래는 실제로 빠져나간 계좌의 통화와 금액 그대로 저장 (최소 단위 정수)
- **통화별 표시:** 합계를 `₩3,240,000 · $2,180.50`처럼 나란히 보여주고 하나로 환산하지 않음
- **가져오기:** 계좌를 고르고 CSV·엑셀 파일을 올리면 미리보기 → 확정. American Express·Chase·Capital One·Citi·Discover·Apple Card·Bank of America·Wells Fargo·국내 카드사·은행 형식. 중복 건너뜀, 가맹점별 카테고리 학습, 가져오기 단위 되돌리기
- **해외 결제:** 국내 카드의 해외이용금액은 청구서 통화(예: ¥3,000)로 함께 보관 → 3개년 판정은 청구서 통화로 비교해 환율 변동이 경고로 잡히지 않음
- **이체:** 카드 대금 납부·카드 대금 출금·계좌 간 이동·환전을 이체로 묶어 지출·수입에서 뺌. 상대 계좌 파일을 나중에 가져오면 짝을 찾아 제안
- **배분:** 거래 하나를 여러 카테고리·활동으로 나눔 (예: 코스트코 = 식비 + 생활용품)
- **개요:** 이번 달 통화별 지출·수입, 카테고리 × 통화 표, 통화별 12개월 그래프, 고정비 3개년 점검
- **예전 데이터 이전:** 프로토타입의 JSON 백업을 그대로 가져옴 (여행·일정 → 활동)

**아직 없는 것 (2단계 이후):** 캘린더 화면, 활동(여행·자동차·부동산) 관리 화면, 반복 일정·납부 기한, 세무 일정 템플릿, 문서 첨부, 세무사 공유

### 설정 (Supabase)

1. Supabase 대시보드 → **SQL Editor**에 [`supabase/migrations/20261230000001_core.sql`](supabase/migrations/20261230000001_core.sql)을 붙여넣고 실행합니다. (프로토타입용 [`supabase/schema.sql`](supabase/schema.sql)과 함께 있어도 됩니다.)
2. **Authentication → URL Configuration**의 Redirect URLs에 `https://choitree.github.io/notionTemplate/app/`을 추가합니다.
3. Project URL과 publishable(anon) 키를 [`web/public/config.js`](web/public/config.js)에 넣습니다 (지금 설정됨). 공개되는 키이고, service_role 키·데이터베이스 비밀번호는 절대 넣지 마세요. 프로토타입의 `js/config.js`는 비워 두어 프로토타입은 브라우저 저장 방식으로 동작합니다.

설정이 없으면 새 앱은 **데모 모드**(이 브라우저에만 저장)로 열립니다.

### 개발

```bash
cd web
npm install
npm run dev        # http://localhost:5173 (설정이 없으면 데모 모드)
npm test           # 도메인·가져오기·저장소 계약 테스트 (메모리 저장소)
npm run build      # 타입 검사 + 빌드 → web/dist
```

데이터베이스 테스트 (PostgreSQL 16 필요):

```bash
bash supabase/tests/run.sh                      # 마이그레이션 + 행 수준 보안·제약 테스트
cd web && npm run test:db                       # PostgREST(Supabase와 같은 API)로 저장소 계약 테스트
                                                # PostgREST 바이너리 필요: POSTGREST_BIN=/path/to/postgrest
```

**구조**

```
supabase/migrations/      스키마·RLS·RPC (commit_import, link_transfer, revert_import, save_transaction …)
supabase/tests/           로컬 PostgreSQL·PostgREST 테스트 도구
web/src/domain/           금액(최소 단위), 가져오기(형식 판별·정규화·분류), 이체 매칭, 3개년 판정 — 순수 함수
web/src/data/             저장소 인터페이스, Supabase 구현, 메모리 구현(데모·테스트), 계약 테스트
web/src/services/         가져오기 흐름, 예전 데이터 이전
web/src/pages/            화면
```

---

# 프로토타입

가계부와 캘린더를 합친 개인용 웹앱입니다. 설치 없이 `index.html`을 브라우저로 열면 바로 쓸 수 있습니다.

- **로그인 없이**: 데이터는 그 브라우저(localStorage)에만 저장되며, CSV·JSON으로 백업할 수 있습니다.
- **로그인하면**: 계정별로 서버(Supabase)에 저장되어 휴대폰·PC 어디서나 같은 데이터를 씁니다. 사용자끼리는 서로의 데이터를 볼 수 없습니다.

## 기능

| 화면 | 내용 |
|---|---|
| **대시보드** | 누적 지출·수입·저축률(전년 같은 기간 대비), 월별 지출 3년 비교 그래프, 연도별 수입·지출, 카테고리별 3년 비교, 최근 고정비 이상 알림 |
| **가계부** | 월별 내역, 카테고리별 합계, 카테고리·메모 필터, 거래 추가·수정·삭제 |
| **캘린더** | 날짜별 지출·수입 금액과 여행·일정 표시. 날짜를 누르면 그날 내역을 보고 바로 거래·일정 추가 |
| **고정비 분석** | 가스비·수도비·전기비·주유비 등의 **카테고리 × 월 히트맵**, 3년치 월별 그래프(예년 범위 띠), 월별 판정표 |
| **여행·일정** | 일정마다 연결된 지출을 모아 **기간(박/일)·총지출·1일 평균·항목별 지출** 계산, 연도별 여행 지출 |
| **검색** | `여행` → 모든 여행을 연도·목적지·기간·지출 표로. `2025 여행`, `오사카`, `가스비`, `결혼식`처럼 연도·단어 조합도 가능 |
| **데이터** | CSV 가져오기/내보내기, JSON 백업/복원, 샘플 데이터, 카테고리 관리(고정비 지정), 이상 감지 기준 설정 |

### 고정비 이상 감지 방식

각 고정비 카테고리의 이번 달 금액을 다음 기준과 비교합니다.

1. **예년 같은 달 평균**: 최근 2년(설정에서 1~3년)의 같은 달 금액 평균
2. **올해 추세 보정**: 올해 1월~지난달 합계가 예년 같은 기간보다 n% 높으면 예상치도 n% 올림 (요금 인상 등 반영, 3개월 이상 데이터가 있을 때만 적용)
3. **계절 지수**: 예년에 이 달이 그 해 월평균의 몇 배였는지 확인
   - 겨울 난방비처럼 원래 오르는 달이면 "계절적 상승 시기"로 안내
   - 예년엔 적었던 달에 급등하면 "상승 시점이 평소보다 이르다"고 안내
4. **일정 영향 분리**: 여행 중 주유처럼 일정에 연결된 지출 때문에 늘어난 경우는 `일정 영향`으로 따로 표시

판정: 예상 대비 **+15% 초과 = 주의**, **+30% 초과 = 경고** (설정에서 변경 가능)

## 사용법

```bash
# 그냥 파일을 열어도 됩니다
open index.html            # macOS
start index.html           # Windows

# 또는 로컬 서버로
python3 -m http.server 8000   # → http://localhost:8000
```

처음 열면 **샘플 데이터로 체험하기**를 눌러 최근 3년치 예시 데이터(여행 6건, 의도적으로 넣은 고정비 이상 2건)를 볼 수 있습니다.
실제로 사용하려면 **데이터 → 모든 데이터 삭제** 후 입력하거나 CSV를 가져오세요.

main 브랜치에 푸시하면 `.github/workflows/pages.yml`이 테스트를 돌린 뒤 GitHub Pages로 배포합니다(저장소 Settings → Pages → Source를 **GitHub Actions**로 설정 필요). 휴대폰에서도 열 수 있지만 데이터는 기기·브라우저마다 따로 저장됩니다.

### 거래 내역 가져오기 (미국 카드사 · 은행 · 엑셀 · CSV)

**데이터 → 거래 내역 가져오기 → 파일 선택**에서 파일을 고르면 미리보기가 열립니다. 여러 파일을 한 번에 골라도 됩니다.

1. 카드사·은행 웹사이트의 **Activity / Statements → Download**에서 **CSV** 또는 **Excel(.xlsx)** 로 내려받습니다.
2. 미리보기에서 형식(카드 이용내역 / 은행 거래내역), 기간, 건수, 지출·수입 합계, 제외되는 항목을 확인합니다.
3. **가맹점별 카테고리**를 확인하고 필요하면 고친 뒤 가져옵니다.

지원하도록 맞춘 형식 (공개 안내·도구 문서에 나오는 열 구성 기준):

| 카드사·은행 | 특징 |
|---|---|
| **American Express** | CSV·Excel. `Date, Description, Amount, … Category`. 구매 +, 납부·환불 − |
| **Chase** 카드 | `Transaction Date, Post Date, Description, Category, Type, Amount, Memo`. 구매 − |
| **Capital One** | `Transaction Date, Posted Date, Card No., Description, Category, Debit, Credit` |
| **Citi** | `Status, Date, Description, Debit, Credit` (Pending 건은 건너뜀) |
| **Discover** | `Trans. Date, Post Date, Description, Amount, Category` |
| **Apple Card** | `Transaction Date, …, Merchant, Category, Type, Amount (USD)` |
| **Bank of America** 계좌 | 위쪽 요약 행 + `Date, Description, Amount, Running Bal.` |
| **Wells Fargo** 계좌 | 헤더 없는 5열 파일 |
| 국내 카드사·은행 | `이용일자/이용금액/가맹점명`, `출금액/입금액` 등, EUC-KR |

카드사가 형식을 바꾸는 일이 잦아서, 회사별로 고정하지 않고 **열 이름과 내용으로 판별**합니다:

| 항목 | 동작 |
|---|---|
| 파일 | CSV(쉼표·탭·세미콜론, UTF-8·EUC-KR), 엑셀 `.xlsx`, HTML 표로 된 `.xls`. 옛 바이너리 `.xls`(Excel 97-2003)는 `.xlsx`나 CSV로 저장해 달라고 안내 |
| 헤더 | 위쪽의 계정·기간 안내 행을 건너뛰고 열 이름 행을 찾음. 헤더가 없는 파일도 날짜·금액 열을 추측 |
| 날짜 | `11/03/2026`, `1/5/26`, `Nov 3, 2026`, `2026-11-03`, `2026.11.03`, 엑셀 날짜 셀 |
| 금액 부호 | 카드사마다 구매가 + 또는 −로 다름 → `Type` 열(Sale/Purchase/Debit)이나 다수 부호로 판별 |
| 카드 대금 납부 | `Payment`, `AUTOPAY PAYMENT - THANK YOU` 등은 지출이 아니므로 제외 |
| 환불·반품 | 지출에서 차감 (음수 지출, `취소` 태그) |
| 은행 계좌 | 출금 = 지출, 입금 = 수입(급여 자동 분류). **카드 대금 출금**(AMEX ACH PMT, CHASE CREDIT CRD AUTOPAY …)은 카드 내역과 이중 계산되지 않게 기본 제외 |
| 승인 대기 | `Status: Pending` 건은 확정 뒤 다시 나오므로 건너뜀 |
| 중복 | 이미 있는 거래와 날짜·구분·금액·내용이 같으면 건너뜀 → 겹치는 기간을 다시 가져와도 안전 |
| 카테고리 | ① 이전에 직접 고른 가맹점 → ② 가맹점 이름 규칙(Shell→주유비, Whole Foods→식비, PG&E→전기비, Verizon→통신비 …) → ③ 카드사 분류(`Restaurant`, `Groceries`, `Travel-Airline` …) → ④ 기타. 매장 번호가 달라도(`STARBUCKS STORE 05812`, `#11234`) 같은 가맹점으로 묶어 기억 |
| 여행 | 여행 기간에 쓴 지출은 그 여행에 자동 연결 (고정비 제외, 주유비 포함) |
| 통화 | 미국 파일이면 달러로 표시하고, 가계부 통화가 원이면 달러로 바꿀지 물음 |

### 통화

**데이터 → 통화**에서 원(KRW) / 달러(USD)를 고릅니다. 금액 표시($1,234.56)·입력(소수 둘째 자리)이 바뀌며, 금액을 환산하지는 않습니다. 한 가계부에는 한 통화만 쓰는 것을 권장합니다.

이 앱의 CSV 형식(내보내기와 같음):

```csv
날짜,구분,금액,카테고리,메모,태그,일정
2025-01-20,지출,182000,가스비,도시가스 요금,,
2025-07-21,지출,96000,교통,간사이 스루패스,해외,오사카 여행
2025-01-25,수입,4350000,급여,월급,,
```

가져오기가 안 되는 파일이 있으면 **열 이름이 있는 첫 줄**만 알려 주세요 (거래 내용은 필요 없습니다).

### 여행 지출 연결

- 여행을 추가할 때 **기간 중 지출 자동 연결**을 켜면 그 기간의 지출(고정비 제외, 주유비 포함)이 여행에 연결됩니다.
- 항공권·숙소처럼 미리 결제한 지출은 거래 입력 시 **여행·일정 연결**에서 직접 선택하세요.

## 로그인·동기화 설정 (Supabase)

`js/config.js`가 비어 있으면 로그인 버튼이 숨겨지고 브라우저 저장 모드로만 동작합니다. 로그인을 켜려면:

1. [supabase.com](https://supabase.com)에서 무료 프로젝트를 만듭니다.
2. **SQL Editor**에 [`supabase/schema.sql`](supabase/schema.sql) 내용을 붙여넣고 **Run** — `ledgers` 테이블과 “본인 행만 읽기·쓰기” 보안 규칙(RLS)이 만들어집니다.
3. **Authentication → URL Configuration**
   - Site URL: `https://choitree.github.io/notionTemplate/`
   - Redirect URLs: 위 주소 (로컬에서 테스트하려면 `http://localhost:8000/`도 추가)
4. **Project Settings → API**에서 *Project URL*과 *anon(publishable) key*를 복사해 `js/config.js`에 넣고 main에 푸시합니다.
   - anon 키는 브라우저에 공개되는 키라 커밋해도 됩니다. 데이터 보호는 2번의 RLS 규칙이 담당합니다.
   - **service_role 키는 절대 넣지 마세요.**

로그인 방식은 이메일+비밀번호와 이메일 링크(비밀번호 없이 로그인, 비밀번호를 잊었을 때도 사용) 두 가지입니다. Supabase 기본 설정에서는 가입 시 인증 메일을 눌러야 가입이 끝납니다. 기본 메일 발송은 시간당 횟수 제한이 있으니, 사용자가 많아지면 Authentication → SMTP에 자체 메일 서버를 연결하세요.

### 동기화 방식

- 사용자마다 `ledgers` 테이블에 행 하나(가계부 전체 JSON)를 저장하고, 고칠 때마다 1~2초 뒤 자동 저장합니다.
- 두 기기에서 동시에 고치면 거래·일정·카테고리마다 더 최근에 바뀐 쪽을 골라 합칩니다. 삭제도 기록해 두어 지운 항목이 되살아나지 않습니다.
- 창으로 돌아오거나 인터넷이 다시 연결되면 다른 기기의 변경을 가져옵니다. 오프라인에서 입력한 내용은 연결되면 올라갑니다.
- 로그인 전에 이 브라우저에 입력한 데이터가 있으면, 로그인할 때 계정에 합칠지 묻습니다.
- 로그아웃하면 이 브라우저에 남은 계정 데이터 사본을 지웁니다 (서버에는 그대로 남음). 공용 PC에서 쓰기 좋습니다.

## 구조

```
index.html
css/style.css
js/analytics.js   분석 로직 (월·연 합계, 고정비 판정, 일정 요약, 검색) — 순수 함수
js/importer.js    거래 내역 가져오기 (미국·국내 카드사·은행 형식 판별, 금액 부호, 중복, 카테고리 추측)
js/xlsx.js        엑셀(.xlsx)·HTML 표 읽기
js/store.js       저장소 (localStorage, 사용자별 캐시, JSON 백업)
js/sync.js        로그인·클라우드 동기화 (Supabase, 기기 간 변경 합치기)
js/config.js      Supabase 주소·공개 키 (비우면 로그인 꺼짐)
supabase/         데이터베이스 스키마·보안 규칙
js/sample.js      샘플 데이터 생성기
js/app.js         화면 (대시보드·가계부·캘린더·고정비·여행·검색·데이터)
js/vendor/        Chart.js 4.4.1 (MIT), supabase-js 2.118.0 (MIT), fflate 0.8.2 (MIT, zip 해제)
tests/            node --test tests/*.test.js
```

빌드 도구 없이 동작하며, 분석 로직은 Node에서도 실행되어 테스트할 수 있습니다.

```bash
node --test tests/*.test.js
```

## Claude Code 설정

`.claude/settings.json`에 [ECC](https://github.com/affaan-m/ECC) 플러그인(`ecc@ecc`)이 등록되어 있어, 이 저장소로 여는 Claude Code 세션에서 ECC의 에이전트·스킬·명령·훅이 자동으로 로드됩니다.

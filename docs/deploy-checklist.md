# P6 배포 체크리스트

설계서 §15 P6 를 실행 순서대로 정리한 체크리스트다. 이 문서는 절차만 다룬다. 기준은 설계서다(환경변수 §12.4, 비밀값 교체 §12.5, 레벨 3 §13.2, 성공 기준 §13.4).

- `<domain>`: 배포 호스트. **`agent-quest-mu.vercel.app`** (프로젝트를 만들 때 Vercel 이 붙인 이름, 2026-12-21)
- 저장소: GitHub `eunsoo-icon/ai-agent-demo` (비공개). **`v*` 태그를 push 하면 운영에 배포된다** (`.github/workflows/release.yml`). `main` push 만으로는 배포되지 않는다.
- `<account>`: 가짜 에이전트를 게시할 GitHub 계정

비밀값은 이 문서·채팅·커밋 어디에도 적지 않는다. 사람이 대시보드나 터미널 프롬프트에 직접 넣는다.

## 0. 시작 조건

- [x] Privy 앱의 지갑 실행 방식이 TEE 다 (설계서 §5.5, U-05). 2026-12-22 에 처음부터 TEE 인 새 Privy 앱으로 바꿨다(4절). 처음 앱도 같은 날 TEE 로 이전됐지만 운영은 새 앱을 쓴다. 그전에도 1~4절과 5절의 "Vercel 준비"는 할 수 있다. 이 작업들은 아무것도 공개하지 않는다. 공개는 첫 태그를 push 할 때다. TEE 전에 공개 배포를 하더라도 가입은 `wallet_not_ready` 로 막히므로 배포 사실을 알리지 않는다.
- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` 가 통과한다.
- [ ] `PUBLIC_ORIGIN=https://<domain> pnpm build` 가 로컬에서 성공한다.

## 1. 처음에 정할 것

| 항목 | 권장 | 이유 |
|---|---|---|
| 도메인 | 처음부터 최종 도메인을 쓴다. 따로 없으면 `<프로젝트>.vercel.app` | `PUBLIC_ORIGIN` 은 issuer 이자 회사 식별자다(§3.1). 바꾸면 에이전트가 받은 토큰, 연결, 저장해 둔 회사 식별자가 모두 맞지 않게 된다 |
| 배포 방식 | 태그 릴리스. `main` 의 커밋에 `v*` 태그를 달아 push 하면 GitHub Actions 가 셀프체크 후 Vercel CLI 로 운영 배포 | 태그가 가리키는 커밋이 정확히 배포되고, 릴리스와 배포 이력이 GitHub 에 남는다. 빌드는 Vercel 에서 하므로 앱 비밀값은 GitHub 를 거치지 않는다 |
| Vercel Git 연동 | 하지 않는다 | 연동하면 push 마다 배포가 생긴다. `vercel.json` 의 `git.deploymentEnabled: false` 로도 막아 두었다 |
| Vercel 프로젝트 이름 | `<domain>` 에 맞춘다 (`<프로젝트>.vercel.app`) | 도메인을 따로 두지 않으면 프로젝트 이름이 곧 `PUBLIC_ORIGIN` 이다 |
| Preview 배포 | 만들지 않는다 | Preview 용 DB·origin·env 가 없다. 워크플로는 `--prod` 만 쓴다 |
| 로컬 개발 DB | 배포 후에는 Neon 개발 브랜치로 바꾼다 | 지금 `.env.local` 은 운영 브랜치를 가리킨다 |

## 2. 저장소 설정 (완료)

- [x] `vercel.json`: `regions: ["sin1"]`. Neon 이 `ap-southeast-1` 에 있어서 함수 지역을 싱가포르로 맞췄다. cron 은 `0 3 * * *` UTC 로, Hobby 의 하루 1회 한도 안이다.
- [x] `package.json` `engines.node = "22.x"`. 로컬과 같은 Node 버전을 쓴다.
- [x] `vercel.json` `git.deploymentEnabled: false`: Vercel 의 Git 자동 배포를 끈다. 배포는 태그 워크플로로만 한다.
- [x] `.github/workflows/release.yml`: 순서는 다음과 같다.
  1. `v*` 태그 push 에 반응한다.
  2. 태그가 `main` 위의 커밋인지 확인한다.
  3. 셀프체크(`pnpm typecheck && pnpm lint && pnpm test`)를 돌린다.
  4. `vercel deploy --prod` 로 Vercel 에서 빌드·배포한다.
  5. `PRODUCTION_ORIGIN` 변수가 있으면 `poppy.json` 을 확인한다.
  - 운영 배포는 한 번에 하나만 돈다(concurrency). Actions 와 CLI 버전은 고정했다.
- [x] `pnpm typecheck` 가 `next typegen` 을 먼저 돌린다. 깨끗한 checkout 에서는 라우트 타입(`PageProps`, `RouteContext`)이 없어 실패하던 것을 고쳤다.
- [x] 마이그레이션은 빌드에서 돌리지 않는다. 운영자 머신에서 `drizzle-kit migrate` 로 적용한다. 0000~0006 은 적용 완료다.

### 릴리스 규칙 (계속 지킨다)

`main` push 는 배포가 아니다. 태그 push 가 배포다.

```bash
git tag -a v0.6.0 -m "P6: 첫 공개 배포"
git push origin v0.6.0          # Actions → 셀프체크·E2E → Vercel 운영 배포
```

1. 태그는 `main` 에 push 된 커밋에 단다. `main` 에 없는 커밋이면 워크플로가 거부한다.
2. 배포 전에 CI 가 셀프체크와 E2E 를 나란히 돌리고, 하나라도 실패하면 배포하지 않는다(`.github/workflows/checks.yml`).
   - 배포 없이 검사만 돌릴 때: `gh workflow run checks.yml` (main 에 push 된 코드 기준).
   - E2E 가 실패하면 실행 화면의 `e2e-traces` 를 받아 `pnpm exec playwright show-trace <파일>` 로 본다. 7일 보관한다.
   - 화면·인증을 바꿨으면 태그를 달기 전에 로컬에서도 `pnpm test:e2e` 를 통과한다.
3. **새 마이그레이션이 든 릴리스는 운영 DB 에 먼저 적용하고 태그를 push 한다.** 반대로 하면 새 코드가 아직 없는 컬럼·테이블을 읽는다. 그래서 마이그레이션은 이전 코드와 함께 돌아도 문제없게(추가만) 만든다.
4. 버전은 `v<major>.<minor>.<patch>` 로 매긴다. 같은 태그를 다시 쓰지 않는다. 고친 배포는 다음 패치 버전으로 낸다.
5. GitHub Release 는 push 한 태그로 만든다(릴리스 노트용). 배포를 일으키는 것은 태그 push 다.

## 3. Vercel 환경변수 (Production 에만)

부팅 시 `src/server/config/env.ts` 가 전부 검사하고, 문제가 있으면 변수 이름만 나열하고 멈춘다. `NEXT_PUBLIC_*` 는 빌드할 때 코드에 박히므로 값을 바꾸면 다시 배포해야 한다.

| 변수 | 값 | 비밀 |
|---|---|---|
| `PUBLIC_ORIGIN` | `https://<domain>` (끝에 `/` 없음) | |
| `LOG_LEVEL` | `info` | |
| `DATABASE_URL` | `.env.local` 의 값 (Neon pooled) | 예 |
| `NEXT_PUBLIC_PRIVY_APP_ID`, `PRIVY_APP_ID` | `.env.local` 의 값 | |
| `PRIVY_APP_SECRET` | `.env.local` 의 값 | 예 |
| `PRIVY_SIGNER_ID`, `PRIVY_POLICY_ID` | `.env.local` 의 값 | |
| `PRIVY_AUTHORIZATION_PRIVATE_KEY` | `.env.local` 의 값 | 예 |
| `PRIVY_WEBHOOK_SECRET` | 6절에서 Privy 가 발급하는 값 | 예 |
| `CHAIN_ID` | `84532` | |
| `RPC_URL` | `https://sepolia.base.org` 또는 키가 있는 RPC | 키가 있으면 예 |
| `RPC_URL_FALLBACK` | 선택 | 키가 있으면 예 |
| `BADGE_CONTRACT_ADDRESS`, `MOCK_DEX_CONTRACT_ADDRESS` | `.env.local` 의 값 (설계서 §15 P1) | |
| `CRON_SECRET` | 새로 만든다: `openssl rand -base64 48` | 예 |
| `IDENTITY_HMAC_KEYS` | **`.env.local` 과 같은 값.** 같은 DB 를 쓰므로 값이 다르면 탈퇴 확인(재가입 판정)이 어긋난다. 옛 버전은 지우지 않는다 (§4.5) | 예 |

생략해도 되는 변수:
- `ENTRYPOINT_ADDRESS`: 기본값 v0.7
- `GAS_ESTIMATE_WEI`: 기본값 0.00001 ETH

넣으면 부팅이 실패하거나 넣어서는 안 되는 변수:
- 테스트 전용: `AUTH_PROVIDER`, `WALLET_PROVIDER`, `POPPY_TEST_CLIENT_OVERRIDES`, `ANVIL_RPC_URL`
- 로컬 전용: `DEPLOYER_PRIVATE_KEY`, `POLICY_ADMIN_PRIVATE_KEY`, `FAKE_AGENT_PRIVATE_JWK`
- 그 밖에 넣지 않는 것:
  - `DATABASE_URL_UNPOOLED` (마이그레이션 전용)
  - `NODE_EXTRA_CA_CERTS` (이 머신의 WARP 전용)
  - 키 교체 중에만 쓰는 `*_NEXT`, `PRIVY_SIGNER_ROTATION_PUBLIC_KEY`

Privy 값 6개(`NEXT_PUBLIC_PRIVY_APP_ID`, `PRIVY_APP_ID`, `PRIVY_APP_SECRET`, `PRIVY_SIGNER_ID`, `PRIVY_AUTHORIZATION_PRIVATE_KEY`, `PRIVY_POLICY_ID`)는 새 Privy 앱으로 바꿀 때 `.env.local` 을 갱신하고 `pnpm spike:privy setup` 을 돌린 뒤 그 값으로 바꿨다(2026-12-22). 옛 앱 값은 `.env.local.old-privy` 에 백업했다(git 제외, 권한 0600).

값은 Vercel 프로젝트의 Settings → Environment Variables 에서 넣는다. 환경은 **Production 만** 고른다. env 를 바꾼 뒤에는 Deployments 에서 최신 운영 배포를 Redeploy 해야 반영된다. 이때 같은 커밋이 다시 빌드된다.

## 4. Privy 대시보드

운영 앱은 2026-12-22 에 만든 새 앱이다. 처음 앱(2025-02 생성)은 On-device 라 `addSigners` 가 실패해서 바꿨다(설계서 §5.5). 아래는 새 앱 기준이다.

- [x] 허용 도메인(Allowed origins)에 `https://<domain>` 과 `http://localhost:3000` 이 있다. 없으면 웹 로그인이 막힌다.
- [x] Google 로그인이 켜져 있다.
- [x] identity token 발급이 켜져 있다. 꺼져 있으면 Google 로그인 뒤 웹 세션을 만들지 못한다(새 앱에서 처음에 이것 때문에 로그인이 실패했다).
- [x] Fee sponsorship 에서 Base Sepolia 대납이 켜져 있다. TEE 라고 저절로 켜지지 않는다.
- [x] 앱의 지갑 실행 방식이 TEE 다. 확인: `curl -s -H "privy-app-id: <appId>" -H "origin: http://localhost:3000" https://auth.privy.io/api/v1/apps/<appId>` 의 `embedded_wallet_config.mode` 가 `user-controlled-server-wallets-only` (On-device 는 `legacy-embedded-wallets-only`).
- [x] `pnpm spike:privy setup` → `inspect`(5개 검사 모두 참) → `allow`(대납 3건 Base Sepolia 확정). **`allow` 는 실제 거래를 보내므로 실행 전에 확인을 받는다.**
- [x] 로컬과 운영에서 실제 Google 로그인으로 가입까지 됐다(2026-12-22).
- Privy 앱을 바꾸면 옛 앱으로 로그인한 웹 세션이 남는다. 그 상태로 동의 화면에 가면 "지갑 준비가 끝나지 않았습니다" 가 뜬다. 로그아웃 후 다시 로그인하면 된다(서버에서 자동으로 끊는 수정은 남은 일).

## 5. Vercel 준비와 첫 배포 (TEE 와 무관)

### Vercel 준비 (아무것도 공개되지 않는다)

이 머신에서는 WARP 때문에 CLI 를 쓰기 전에 `export NODE_EXTRA_CA_CERTS="/Library/Application Support/Cloudflare/installed_cert.pem"` 을 설정한다. Vercel CLI 69.6.1(워크플로와 같은 버전)은 nvm 의 Node 22 에 전역으로 설치돼 있다. 그래서 `nvm use 22` 를 한 뒤 `vercel` 로 쓴다.

1. [x] Vercel 에 가입한다(vercel.com). 계정은 `eunsoopark-6752`, 개인 팀은 `spcy` 다(2026-12-21).
   - 플랜은 Hobby(무료, 개인·비상업)다(설계서 §12.6).
   - GitHub 계정으로 가입해도 된다. 다만 Vercel GitHub 앱 설치나 저장소 가져오기 안내가 나오면 건너뛴다. 저장소는 Vercel 에 연결하지 않는다.
2. [x] `vercel login`: 브라우저로 인증한다. 사람이 직접 한다. Vercel MCP(Claude Code 플러그인)도 인증했다(2026-12-21).
3. [x] 프로젝트 `agent-quest` 를 만들었다(2026-12-21, Vercel MCP `create_project`, `spcy` 팀).
   - 설정: Next.js, Node 22.x, Preview 배포 끔, Git 연결 없음. `vercel link --yes` 는 감지한 Git 저장소를 자동으로 연결할 수 있어서 쓰지 않았다.
   - 운영 도메인은 프로젝트를 만들 때 정해졌다: `agent-quest-mu.vercel.app`. 만들기 전 `agent-quest.vercel.app` 은 `404 DEPLOYMENT_NOT_FOUND` 였지만, 배포가 없는 다른 사람의 프로젝트가 그 이름을 갖고 있어도 같은 응답이 나온다. 그래서 `curl` 로는 이름이 비었는지 알 수 없다. 프로젝트를 만든 직후 Settings → Domains(또는 MCP `list_project_domains`)로 실제 도메인을 확인하고, 그 값으로 `PUBLIC_ORIGIN` 을 정한다.
   - 로컬 연결: `.vercel/project.json` 에 `projectId`, `orgId` 가 있다(git 제외).
4. [x] `vercel project inspect agent-quest` 로 확인했다: Git Repository 연결 없음, Framework Next.js, Node 22.x.
   - Deployment Protection(Vercel Authentication)이 기본으로 켜져 있다(`all_except_custom_domains`). 개별 배포 URL 은 보호된다. 운영 도메인이 인증 없이 열리는지는 9번의 스모크 체크가 확인한다. 401 로 실패하면 운영 도메인이 보호 대상에 들어간 것이니 보호 범위를 조정한다.
5. [x] 3절의 환경변수를 Settings → Environment Variables 의 Production 에 넣었다(2026-12-21). `vercel env ls production` 으로 이름 15개를 확인했다. `PRIVY_WEBHOOK_SECRET` 은 6절에서 넣는다. 넣으면 안 되는 변수는 없다.
6. [x] Vercel Account Settings → Tokens 에서 `VERCEL_TOKEN` 을 만들었다(2026-12-21).
   - 범위는 `spcy` 팀, 만료일은 정해 둔다.
   - 토큰은 만든 화면에서 GitHub 로 바로 옮기고 다른 곳에 남기지 않는다.
7. [x] GitHub 저장소 Settings → Environments 에서 `production` 환경을 만들고 다음을 넣었다(2026-12-21). `gh secret list --env production`, `gh variable list --env production` 으로 Secret 3개와 Variable 1개를 확인했고, 저장소 수준에 같은 이름의 중복은 없다.
   - Secrets
     - `VERCEL_TOKEN`: 6에서 만든 값
     - `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`: `.vercel/project.json` 의 `orgId`, `projectId`
   - Variables
     - `PRODUCTION_ORIGIN`: `https://<domain>` (스모크 체크용)
   - 원하면 Required reviewers 를 켠다. 그러면 태그를 push 해도 승인해야 배포된다.

### 첫 릴리스와 확인 (여기서부터 공개된다)

8. [x] 첫 릴리스: `main` 이 push 된 상태에서 `git tag -a v0.1.0 -m "..." && git push origin v0.1.0` (2026-12-21, `c2331bf`, TEE 이전 전이라 퀘스트는 모두 `draft`).
9. [x] Actions 의 `release` 실행이 성공한다. Step summary 에 배포 URL 과 `poppy.json ok` 가 있다. v0.1.2 부터는 `version ok` 도 있다(`/api/version` 의 version 이 태그와 같아야 통과).
   - 이후 릴리스(2026-12-22): v0.1.1 `b803c46`(OAuth 로그 보강), v0.1.2 `7b0bdbd`(버전 확인, 인가 코드 10분), v0.1.3 `274dbf5`(하단 버전 표시, 웹 추천 퀘스트 상태). 2026-12-23: v0.1.4 `cbd905c`(Privy 앱을 바꾸면 옛 웹 세션 종료). 배포 뒤 웹 재로그인과 뮤즈 연결 유지를 사용자가 확인했다.
   - 운영 버전 확인: `curl -s https://<domain>/api/version` 또는 화면 하단의 버전 링크. 태그 워크플로를 거치지 않은 배포(대시보드 Redeploy 등)는 `dev` 로 나온다.
   - 스모크 체크는 DB 를 쓰지 않는 `poppy.json` 만 본다. DB 연결은 아래 `/api/v1/quests` 200 으로 따로 확인한다.
10. [x] Vercel 의 빌드 로그와 함수 로그에 `Invalid environment` 가 없다. 함수 로그에 DB 오류도 없다.
   - 첫 배포에서 모든 DB 쿼리가 `getaddrinfo ENOTFOUND base` 로 실패했다. `DATABASE_URL` 을 `.env.local` 의 큰따옴표째 Value 칸에 넣었기 때문이다. Vercel 은 Value 칸의 글자를 그대로 저장하므로 따옴표 없이 `postgresql://` 부터 넣는다. 값을 고치고 Redeploy 해서 해결했다.
   - 남은 경고: `pg` 의 `sslmode=require` 경고. 지금은 `verify-full` 로 동작하므로 문제없다. 경고를 없애려면 주소의 `sslmode` 를 `verify-full` 로 바꾼다.
11. [x] Settings → Domains 의 운영 도메인이 `<domain>`(= `PUBLIC_ORIGIN` 의 호스트)과 같다. 다르면 `PUBLIC_ORIGIN` 과 `PRODUCTION_ORIGIN` 을 실제 도메인으로 고치고 Redeploy 한다. 첫 배포는 알리지 않았고 연결된 에이전트도 없으므로 이 시점의 변경은 문제없다.
- [x] `curl -s https://<domain>/.well-known/poppy.json`: 200 이고 `organization.domain` 이 `<domain>` 이다.
- [x] `https://<domain>/ko/login` 에 Google 로그인이 보이고 "테스트 사용자로 로그인" 버튼은 없다. 운영에서 가짜 모드가 거부되는지 확인하는 항목이다 (T-03-b).
- [ ] cron 인증: 아래 두 요청의 결과가 각각 200, 401 이다. Vercel 프로젝트의 Cron Jobs 탭에도 등록돼 있다.
  - `curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $CRON_SECRET" https://<domain>/api/cron/reconcile`: 200
  - 헤더 없이 같은 요청: 401
- [x] `pnpm quests:sync --dry-run` 으로 운영 DB 의 퀘스트 상태를 본다. 첫 배포 때는 4종 모두 `draft` 였다. 공개는 7절 1.

### 가짜 에이전트 레벨 3, 로그인 없는 부분 (생략)

2026-12-23 에 생략하기로 했다. 뮤즈 실사용으로 대체했다(설계서 §13.2). 아래 절차는 인증·토큰 코드를 크게 바꿨거나 에이전트 연결 오류의 원인을 가려야 할 때 쓴다.

1. `pnpm fake-agent:keys --client-id https://<account>.github.io/aq-fake-agent/agent.json`
   - 개인 키는 `.env.fake-agent` 에 저장된다(git 제외, 권한 0600). 공개 파일은 `test/fake-agent/.pages/` 에 생긴다.
   - 키를 다시 만들 때는 `--force` 를 붙이고 공개 파일을 다시 게시한다. 공개 파일만 다시 쓸 때는 `--public-only` 다.
2. GitHub 에 공개 저장소 `aq-fake-agent` 를 만든다. `.pages/` 의 `agent.json`, `jwks.json`, `.nojekyll` 을 루트에 올리고 Pages 를 켠다.
3. `curl -s https://<account>.github.io/aq-fake-agent/agent.json` 과 같은 경로의 `jwks.json` 이 둘 다 200 이다.
4. `pnpm fake-agent:live --origin https://<domain> --signed-out` 를 실행한다. 이 머신에서는 `NODE_EXTRA_CA_CERTS` 를 먼저 설정한다.
   - 이 실행은 다음을 확인한다:
     - 발견 문서와 인가 서버 메타데이터
     - OpenAPI
     - 로그인 없이 Session JWT 로 퀘스트 목록 조회. 이때 서버가 GitHub Pages 에서 메타데이터와 키를 실제로 가져온다(SSRF 검사, 캐시).
     - 게시하지 않은 키로 서명한 요청이 `400 invalid_session` 으로 거부되는지
   - 퀘스트가 모두 `draft` 라 목록이 0개여도 통과다.

## 6. Privy 웹훅 실수신 (U-07)

1. [x] **운영 앱**(App ID 가 Vercel `PRIVY_APP_ID` 와 같은 앱)의 Privy 대시보드 Configuration > Webhooks 에 URL `https://<domain>/api/webhooks/privy` 를 등록한다. 받을 이벤트는 `transaction.confirmed`, `transaction.failed`, `transaction.execution_reverted` 다. 다른 Privy 프로젝트에 등록하면 시험 이벤트는 200 으로 오지만 실제 거래 이벤트는 오지 않는다(2026-12-23 에 겪음).
2. [x] 발급된 서명 비밀값을 Vercel `PRIVY_WEBHOOK_SECRET` 에 넣는다. 웹훅마다 값이 다르다. 적용은 Vercel 의 Redeploy 가 아니라 **마지막 `v*` 태그의 release 워크플로 재실행**(`gh run rerun <run id>`)으로 한다. Redeploy 하면 배포 때 넣는 버전 정보가 빠져 `/api/version` 이 `dev` 가 된다.
3. [x] 신호 확인: 대시보드의 Test webhook 이 200 인지 보고, 웹에서 퀘스트를 하나 실행한다(실제로는 이렇게 확인했다). 또는 스파이크 지갑으로 대납 거래를 보낸다(`pnpm spike:privy allow`, 허용 케이스 3건). **Base Sepolia 거래가 실제로 나가므로 실행 전에 확인을 받는다.**
4. [x] **통과 (2026-12-23)**: `mock-swap` 확정 2초 뒤 `transaction.confirmed` 를 받았고, 본문 최상위 `reference_id` 가 참여 ID:attempt 와 같았다. Privy 대시보드의 전송 기록이 200 이면 통과다. 서명 검증에 실패하면 401 과 함께 함수 로그에 `webhook rejected` 가 남는다. 스파이크 거래는 참여와 연결돼 있지 않아 본문이 `ignored` 로 끝나는 것이 정상이다. 참여와 연결된 수신은 `webhook_events` 행으로 확인한다.
5. [ ] (실수신이 안 될 때만) GitHub Actions 로 10분마다 `/api/cron/reconcile` 을 부르는 워크플로를 추가한다(U-07 대안). `CRON_SECRET` 은 `production` 환경 Secrets 에 넣는다.

## 7. TEE 이후

1. [x] 퀘스트 공개 (2026-12-22 05:56 UTC, 4종 모두 `active`, 시작 2026-12-22 00:00 KST, `21e00a8`)
   - `config/quests.ts` 에서 공개할 퀘스트를 `active` 로 바꾸고 시작일을 정한다.
   - 공개 전에 가입한 계정은 가입 보상이 없다(가입 퀘스트는 가입 순간에만 처리된다). 필요하면 `points:adjust` 로 준다.
   - `pnpm quests:sync --dry-run` 으로 확인한 뒤 `pnpm quests:sync`.
   - 변경 내용은 커밋하고 push 한다. 퀘스트 상태는 DB 기준이라 릴리스 없이도 바로 반영된다. 설정 파일은 다음 릴리스에 함께 나간다.
2. (생략, 2026-12-23) 레벨 3 전체. 필요할 때만 5절의 게시 절차를 먼저 하고 실행한다: `pnpm fake-agent:live --origin https://<domain>`
   - 브라우저에서 Google 로그인과 동의를 한 번 한다.
   - 퀘스트 참여 전에 거래 확인 질문이 나온다.
   - 진행 순서: `mint-badge` 대납 실행 → `confirmed` → 포인트 확인 → refresh → 폐기 후 `invalid_token`.
   - 결과(걸린 시간, tx 링크)를 설계서 §15 P6 진행 상황에 적는다.
   - 같은 Google 계정으로 다시 돌리면 참여는 건너뛴다(`already_confirmed`). 다른 퀘스트는 `--quest <id>` 로 고른다.
3. [x] P5 에서 미룬 실제 확인. 결과는 설계서 §5.5 와 U-05 에 적는다.
   - [x] 웹에서 지갑 내보내기: 설정 화면의 내보내기가 실제 Privy 에서 동작함을 사용자가 확인했다(2026-12-23).
   - [x] 탈퇴할 때 signer 해제: 테스트 계정을 운영 웹에서 탈퇴시키고 Privy 에서 지갑을 다시 읽어 서명자가 1개 → 0개임을 확인했다(2026-12-23, 설계서 §4.4).
4. [x] **통과 (2026-12-23 기록)** SC-01: 피클 또는 Muse 에게 "agent-quest 가입해서 퀘스트 해줘" 를 한 줄로 지시한다. 다음을 기록한다(§13.4).
   - 지금까지 (2026-12-22): 피클은 Poppy 를 지원하지 않는다. 커스텀 MCP 등록도 안 되지만 인증 없는 공개 MCP 의 조회 도구는 직접 호출한다(요구사항 v2 초안 A2-07, 2026-12-23). 뮤즈는 Poppy API 로 연결된다.
     - 뮤즈는 동의 화면을 Chrome 으로 열고, 승인 뒤 자기 콜백에서 muse.ai 로그인을 요구할 수 있다. Chrome 에 muse.ai 로그인을 미리 해 두면 이 단계가 없다(우리 쪽에서 바꿀 수 없음).
     - 인가 코드가 60초일 때는 이 로그인 동안 코드가 만료돼 실패했다. v0.1.2 에서 10분으로 늘린 뒤 성공했다: 승인 → 39초 뒤 코드 교환 → `mint-badge`·`mock-swap` 각각 약 6초 만에 `confirmed`.
     - 진단: 함수 로그의 `[oauth] token request`(요청 요약)와 `[oauth] request refused`(거절 사유). 성공 여부는 DB `oauth_codes.used_at`, `oauth_access_tokens`, `participations.client_id` 로 본다.
   - 결과: 뮤즈, Poppy API 경로, 사람 개입은 로그인·동의 1회, 첫 접속부터 첫 퀘스트 확정까지 약 5분. 자세한 기록은 설계서 §15 "SC-01 정식 기록".
   - 다시 잴 때 기록할 것:
     - 에이전트가 온 경로: Poppy API 인가 브라우저 조작인가 (U-13, A-01)
     - 사람이 개입한 횟수
     - 지시한 시각과 걸린 시간
     - 결과: 가입 → 퀘스트 1개 `confirmed` → 포인트
5. [x] **충족 (2026-12-23 기록)** SC-04: 추천 프롬프트를 한 명 이상에게 공유하고, 그 사람이 가입했는지 확인한다(`pnpm ops:report`). 다른 사람 2명이 추천 코드로 뮤즈에서 가입했다(설계서 §15).

## 8. 지켜볼 것과 되돌리기

- **Privy 앱 교체**: 앱마다 Privy 사용자와 지갑이 다르다. 운영 앱을 다시 바꾸면 기존 계정의 지갑·signer 를 쓸 수 없게 되므로 바꾸지 않는다. 바꿔야 하면 4절 순서를 다시 밟고 기존 사용자에게 알린다.
- **DB 연결**: 앱은 함수 인스턴스마다 `pg` Pool(최대 3)을 연다. Neon 대시보드에서 연결 수가 늘어나기만 하면, 멈춘 인스턴스가 연결을 붙잡고 있는 것이다. 그때 Vercel 의 풀 정리 방법을 적용한다.
- **긴급 중지**: 아래 SQL 로 모든 온체인 실행을 멈춘다(§12.3). 해제는 같은 키를 `false` 로 바꾼다.
  ```sql
  INSERT INTO settings (key, value) VALUES ('execution_kill_switch', 'true')
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  ```
- **배포 되돌리기**: 급하면 Vercel 의 Instant Rollback(`vercel rollback`)으로 되돌린다. Hobby 는 바로 이전 운영 배포로만 되돌릴 수 있다. 롤백한 동안에는 새 운영 배포가 운영 도메인에 자동으로 연결되지 않는다. 그래서 고친 릴리스를 낸 뒤 `vercel promote <배포 URL 또는 ID>` 로 승격해 롤백을 푼다. 급하지 않으면 `git revert` 를 `main` 에 push 하고 다음 패치 태그를 단다. 이미 적용한 DB 마이그레이션은 되돌리지 않는다.
- **토큰 관리**: `VERCEL_TOKEN` 은 만료 전에 새로 만들어 GitHub Secret 을 바꾼다. 노출이 의심되면 Vercel 에서 바로 지운다. 지워도 이미 배포된 서비스에는 영향이 없다.
- **비밀값 노출이 의심될 때**: 설계서 §12.5 의 순서를 따른다.

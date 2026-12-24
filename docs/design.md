# agent-quest 설계서

| 항목 | 내용 |
|---|---|
| 버전 | v1.1 (2026-12-20) |
| 상태 | 확정 (2026-12-20). §16.4 질문 Q-01~Q-12 결정 반영 |
| 기준 문서 | `docs/requirements.md` v2.0 (확정본, 결정 내역 §11). 이 설계서는 그중 단계가 "운영" 인 요구사항과 "지금" 규칙(v1.2 와 같은 범위)만 다룬다. P7~P12 는 단계를 시작할 때 더한다. **v2 전체 구조는 §17, P7 상세는 §18(운영 중), P8 상세는 §19(구현 전)에 있다** |
| 근거 규격 | Poppy 1.0 원문 https://personalagentprotocol.org/docs/1.0/spec (이하 "규격 §n"), Operations 확장 v3 원문 https://personalagentprotocol.org/docs/1.0/extensions/operations (이하 "Ops §n"), 같은 사이트의 가이드 https://personalagentprotocol.org/docs/1.0/guides (비규범, 이하 "가이드: 절 제목") |
| 지갑 근거 | Privy 문서 https://docs.privy.io , Web3Auth(MetaMask Embedded Wallets) 문서 https://docs.metamask.io/embedded-wallets/ |
| 대체 문서 | 요구사항 확정 전 설계 초안 v0.1 (2026-12-18). 재료로 쓴 부분과 버린 부분은 §16.2 |

> 이 문서는 구현자가 바로 작업을 시작할 수 있는 수준을 목표로 한다. 다만 §16.3 의 미확인 사항은 구현 1단계(§15 P1)의 기술 검증으로 확정한 뒤 이 문서를 갱신한다.

---

## 1. 개요

### 1.1 한 줄 정의와 범위

사용자의 개인 에이전트가 Poppy 표준 경로로 우리 서비스를 발견하고, 사용자가 로그인·동의를 한 번 하면 가입부터 테스트넷 퀘스트 실행, 포인트 확인까지 끝내는 **에이전트 친화형 퀘스트 플랫폼**. 포인트는 리더보드 순위에만 쓰인다 (D-04). 모든 온체인 작업은 Base Sepolia 테스트넷에서만 일어난다 (C-06).

설계 원칙:

1. **에이전트는 "어떤 퀘스트를 할지"만 고른다.** 트랜잭션 내용은 서버의 고정 템플릿이 만든다 (NFR-SEC-01).
2. **위임 서명의 범위는 지갑 서비스가 강제한다.** 우리 서버 코드가 틀려도 정책 밖의 서명은 나가지 않는다 (NFR-SEC-02).
3. **상주 프로세스 없이 동작한다.** 모든 작업은 요청, 웹훅, 하루 1회 cron 으로 진행되고, 진행 상태는 DB 에 남는다 (NFR-REL-01, NFR-OPS-01).
4. **원문 규격을 따른다.** 규격 절 번호를 각 설계 항목에 적는다 (NFR-CMP-01).
5. **1인 운영에 맞춘 단순함.** 저장소는 Postgres 하나, 외부 서비스는 Privy 와 RPC 뿐이다.

### 1.2 요구사항 추적표

요구사항 문서의 모든 ID 를 이 설계서의 절에 연결한다.

#### 기능 요구사항

| ID | 요약 | 설계 절 |
|---|---|---|
| FR-INT-01 | Poppy 발견 문서 게시 | §3.1, §10.2 |
| FR-INT-02 | 에이전트 신원 검증과 규격 오류 코드 | §3.2, §3.6 |
| FR-INT-03 | 기계 판독 API 명세, 영어 문서 | §10.1, §10.3, §8.1 (`/docs/agents`) |
| FR-INT-04 | 에이전트 대리 로그인, 동의 화면 | §3.3, §3.9, §8.4 |
| FR-INT-05 | 스코프 분리, 온체인 실행은 별도 스코프 | §3.4 |
| FR-INT-06 | 로그아웃과 토큰 폐기 | §3.5, §10.2 |
| FR-INT-07 | feedback 엔드포인트 (Could) | §3.7, §10.2 |
| FR-INT-08 | 브라우저 조작형 에이전트 지원 (Should) | §8.5 |
| FR-INT-09 | MCP 경로 (Could) | §3.10 (후순위, §15 P6) |
| FR-INT-10 | 온체인 실행 1회 동의, 건별 승인 없음 | §3.8, §5.4 |
| FR-ACC-01 | Google 로그인, 첫 로그인 시 자동 생성 | §4.1 |
| FR-ACC-02 | Google 1개 = 계정 1개 | §4.1 |
| FR-ACC-03 | 에이전트 사용자 식별자와 계정 연결, 다중 에이전트 | §4.3 |
| FR-ACC-04 | 연결된 에이전트 조회·해제 | §4.3, §8.2 |
| FR-ACC-05 | 탈퇴, 원장 익명화 보존 | §4.4 |
| FR-WAL-01 | 외부 지갑 서비스로 EVM 지갑 자동 생성, 개인키 비보관 | §5.1, §5.2 |
| FR-WAL-02 | 동의 기반 서버 위임 서명 | §5.4 |
| FR-WAL-03 | 허용 컨트랙트·체인은 지갑 서비스가, value 0 은 payable 없는 허용 컨트랙트가 강제 | §5.3, §6.2 |
| FR-WAL-04 | 가스 대납 | §5.5 |
| FR-WAL-05 | 지갑 직접 사용·내보내기 | §5.6 |
| FR-QST-01 | 비로그인 퀘스트 목록 | §10.3 `GET /quests` |
| FR-QST-02 | 내 퀘스트 진행 상태 | §10.3 |
| FR-QST-03 | 퀘스트별 고정 실행 방식 | §6.2 |
| FR-QST-04 | 참여 멱등성 | §6.4 |
| FR-QST-05 | 참여 결과 조회 | §6.3, §10.3 |
| FR-QST-06 | 퀘스트 상태·기간·총 보상 한도, 자동 차단 | §6.1, §6.6 |
| FR-QST-07 | MVP 퀘스트 4종, 추천 퀘스트 정의 | §6.1, §7.2 |
| FR-RWD-01 | append-only 원장 | §7.1, §9 |
| FR-RWD-02 | 잔액·이력 조회 | §10.3 `GET /me`, `GET /me/points` |
| FR-RWD-03 | 리더보드 (Should) | §7.3 |
| FR-RWD-04 | 포인트는 리더보드 전용 | §7.1 |
| FR-REF-01 | 추천 코드와 추천 프롬프트 | §7.2 |
| FR-REF-02 | 가입 시점 1회 귀속 | §7.2 |
| FR-REF-03 | 첫 비가입 퀘스트 완료 시 보상, 자기 추천 금지, 상한 | §7.2 |
| FR-OPS-01 | 퀘스트 등록·수정·중지 (설정 파일·스크립트) | §6.1, §12.3 |
| FR-OPS-02 | 에이전트별·사용자별 요청량과 실패율 (Should) | §12.3 |
| FR-OPS-03 | 사유를 남긴 포인트 조정 (Should) | §12.3 |
| FR-OPS-04 | 가스 누적액, 예산 초과 시 자동 중지 | §6.6, §12.3 |
| FR-PTN-01 | 모의 파트너 퀘스트 | §6.1, §6.2 |
| FR-WEB-01 | 한·영 지원, 언어 버튼 | §8.3 |
| FR-WEB-02 | 첫 방문 한국어, 선택 유지 | §8.3 |

#### 비기능 요구사항

| ID | 요약 | 설계 절 |
|---|---|---|
| NFR-SEC-01 | 임의 트랜잭션 경로 없음 | §6.2, §11.1 |
| NFR-SEC-02 | Privy Wallet policy 로 강제 | §5.3, §5.4, §11.1 |
| NFR-SEC-03 | 비밀값 비보관, 교체 절차 | §12.4, §12.5, §11.1 |
| NFR-SEC-04 | 시빌 한도 | §11.2 |
| NFR-SEC-05 | 리플레이 방지 | §11.3 |
| NFR-SEC-06 | 감사 로그 | §11.4 |
| NFR-PRV-01 | 개인정보 최소화, 이메일 저장 여부 | §12.1 |
| NFR-PRV-02 | 에이전트 사용자 식별자 비노출 | §12.1 |
| NFR-REL-01 | 온체인 실행 상태 관리, 재시작 후 확인 | §6.3, §6.5 |
| NFR-REL-02 | 장애 시 503 + Retry-After | §12.2, §3.6 |
| NFR-CMP-01 | 원문 규격 기준 | 전체, §16.1 |
| NFR-CMP-02 | 표준 오류와 429 + Retry-After | §3.6, §11.2 |
| NFR-OPS-01 | 1인 운영, 무료·저가 플랜 | §2.2, §12.6 |
| NFR-OPS-02 | 영문 로그 | §12.3 |
| NFR-MKT-01 | "수입" 류 표현 금지 | §7.2, §13.3 |

#### 시나리오·성공 기준·제약·가정

| ID | 설계 절 |
|---|---|
| UC-01 첫 가입 | §3.9 (시퀀스), §4.1 |
| UC-02 퀘스트 조회·참여 | §6.7 (시퀀스), §6.3 |
| UC-03 웹 직접 확인 | §8.2 |
| UC-04 추천 | §7.2 |
| UC-05 권한 철회 | §4.3 |
| UC-06 운영자 퀘스트 관리 | §6.1, §12.3 |
| UC-07 탈퇴 | §4.4 |
| SC-01 실제 에이전트 | §13.4, §15 P6 |
| SC-02 가짜 에이전트 자동 테스트 | §13.2, §13.4 |
| SC-03 보안 요구사항별 테스트 | §11.1, §13.4 |
| SC-04 추천 가입 1명 이상 | §13.4, §12.3 |
| P7: FR-WAL-06, FR-WAL-07, FR-INT-12, FR-INT-14, NFR-OPS-03, SC-05 | §18 (운영 중, SC-05 충족) |
| P8: FR-QST-03, FR-QST-08~11, SC-06 | §19 (구현 전) |
| P9~P12 의 요구사항 | §17.8 (구조만, 상세는 단계별) |
| C-01 Privy 또는 Web3Auth | §5.1 |
| C-02 Google 로그인 | §4.1 |
| C-03 1인, 비용 최소 | §2.2, §12.6 |
| C-04 초기 규격 변동 가능 | §3.11 |
| C-05 학습·데모 | §8.1 (데모 고지) |
| C-06 테스트넷만 | §5.3 (chain_id 고정), §6.2 |
| C-07 로컬 개발, 검증 시 공개 배포 | §2.5, §15 P6 |
| A-01 피클·Muse 경로 | §16.3 U-13 |
| A-02 공개 HTTPS 필요 | §13.2 (레벨 3), §15 P6 |
| A-03 지갑 서비스 기능 | §5.1, §16.3 |
| A-04 Operations 건별 승인 | §3.8, §16.1 |
| A-05 계정 생성 절차 | §4.1, §16.1 |

---

## 2. 시스템 구성과 기술 스택

### 2.1 구성도

```mermaid
flowchart LR
  subgraph User["사용자 측"]
    U[사용자]
    PA[개인 에이전트<br/>피클·Muse·가짜 에이전트]
    BR[사용자 브라우저]
  end

  subgraph AQ["agent-quest (Next.js 16, Vercel 함수)"]
    WK["/.well-known/*<br/>발견·메타데이터"]
    AS["/oauth/*<br/>인가 서버"]
    API["/api/v1/*<br/>에이전트 API"]
    PT["/poppy/tasks, /poppy/feedback"]
    WEB["/[lang]/*<br/>웹 화면 + Server Actions"]
    HOOK["/api/webhooks/privy"]
    CRON["/api/cron/reconcile"]
    SVC["서버 도메인 모듈<br/>세션 검증·퀘스트·원장·실행기"]
  end

  DB[(Postgres<br/>Neon)]
  PRIVY[Privy<br/>로그인·지갑·정책·가스 대납]
  RPC[Base Sepolia RPC]
  CHAIN[(Base Sepolia<br/>Badge, MockPartnerDex)]
  AGMETA[에이전트 client metadata<br/>jwks_uri]

  U -->|한 줄 지시| PA
  PA -->|discovery, Session JWT, Bearer| WK & API & PT
  PA -->|token, revoke| AS
  PA -->|authorize URL 열기| BR
  BR -->|로그인·동의| WEB
  BR -->|Google 로그인, addSigners, export| PRIVY
  AS & API --> SVC
  WEB --> SVC
  SVC --> DB
  SVC -->|client metadata, jwks 조회| AGMETA
  SVC -->|eth_sendTransaction sponsor, 사용자 조회| PRIVY
  PRIVY -->|정책 통과 시 서명·전송| CHAIN
  SVC -->|receipt, logs 조회| RPC
  RPC --- CHAIN
  PRIVY -->|transaction.* 웹훅| HOOK
  HOOK & CRON --> SVC
```

### 2.2 기술 스택

| 구분 | 선택 | 근거 | 트레이드오프·대안 |
|---|---|---|---|
| 웹 프레임워크 | Next.js 16.5 App Router (시제품 유지), React 19, TypeScript, Tailwind 4 | 화면·API·인가 서버를 한 배포 단위로 둔다. 시제품이 이미 이 구성이다 | 이 버전의 Next 는 학습 데이터와 다르다 (Middleware → Proxy 개명 등). 구현 시 `node_modules/next/dist/docs/` 를 확인한다 |
| 배포 | Vercel Hobby (SC-01 검증 시점), 개발은 로컬 (C-07) | 무료, HTTPS 기본 제공 (A-02) | Hobby 는 cron 이 하루 1회, 함수 최대 300초다 (Vercel 문서 확인). 상주 프로세스가 없으므로 §6.5 의 확인 방식을 쓴다 |
| DB | Postgres (Neon 무료 플랜), 드라이버 `pg` + Neon pooled 연결 | 서버리스에서 파일 DB(SQLite)를 쓸 수 없다. 트랜잭션·제약조건·트리거로 원장 불변성과 멱등성을 DB 가 보장한다 | Supabase 무료 플랜도 가능하다. 무료 플랜 한도는 미확인 (U-12) |
| ORM·마이그레이션 | Drizzle ORM + drizzle-kit (SQL 마이그레이션 파일 커밋) | 가볍고 SQL 에 가깝다. 같은 스키마로 테스트에서 PGlite 를 쓸 수 있다 | Prisma 는 엔진 바이너리와 서버리스 콜드스타트 부담이 있고 PGlite 연동이 Drizzle 보다 덜 직접적이다 |
| 테스트용 DB | PGlite (WASM Postgres, 프로세스 내) | Docker 없이 통합 테스트를 돌린다 (SC-02) | 확장 기능 일부가 없다. 이 설계는 기본 SQL·트리거만 쓴다 |
| 캐시·한도·리플레이 저장소 | Postgres 테이블 (Redis 미사용) | 저장소를 하나로 유지한다. 요청량이 작다 | 요청마다 쓰기가 몇 번 생긴다. 부하가 커지면 Upstash Redis 로 옮길 확장 지점을 둔다 (`RateLimitStore`, `ReplayStore` 인터페이스) |
| JWT·JWK | jose (시제품 유지) | 세션 검증 코드와 테스트가 이미 있다 | — |
| 입력 검증·스키마 | zod 4 (`z.toJSONSchema` 로 OpenAPI 컴포넌트 생성) | 검증 스키마와 공개 명세를 한 곳에서 관리한다 | OpenAPI 경로·보안 정의는 손으로 쓴다 |
| 인가 서버 | **자체 구현 (최소 범위)**: authorization code + PKCE(S256), refresh token, revocation, RFC 8414/9728 메타데이터 | Poppy 가 요구하는 CIMD(client_id = 메타데이터 URL), `private_key_jwt` 의 aud = issuer 고정, `iss` 리다이렉트 파라미터, `protected_resources` 를 모두 지원하는지 확인된 기성 서버가 없다 | 보안 코드를 직접 쓰는 부담이 있다. 범위를 좁히고(디바이스·PAR·DPoP 미지원) 규격 MUST 목록을 테스트로 옮겨 보완한다. 대안: node-oidc-provider (CIMD 지원 미확인, Koa 기반이라 Route Handler 통합 부담), 호스티드 IdP (Poppy 추가 요건 충족 미확인, 비용) |
| 로그인 | Privy 의 Google 로그인 (로그인 수단은 Google 만 활성화) | 지갑 서비스와 로그인을 한 곳에서 처리한다. 신원 토큰(ES256 JWT)을 서버에서 검증한다 | NextAuth 는 OAuth "클라이언트" 라이브러리라 우리가 인가 서버가 되는 데 도움이 안 되고, 로그인과 지갑을 두 번 연결해야 한다 |
| 지갑 | **Privy** 임베디드 지갑 + 서버 signer(key quorum) + 정책 + 네이티브 가스 대납 | §5.1 비교 | Web3Auth 대안은 §5.1 |
| 체인 접근 | viem (receipt·log 조회, ABI 인코딩) | 타입이 강하고 가볍다 | — |
| 컨트랙트 | Solidity + Foundry (forge 테스트, anvil 로컬 체인, forge script 배포) | 로컬 체인으로 SC-02 자동 테스트를 돌린다 | 도구 설치가 하나 늘어난다 |
| 테스트 | vitest (단위·통합), Playwright (E2E, 브라우저 조작 검증) | 시제품이 vitest 를 쓴다. FR-INT-08 을 접근성 셀렉터만으로 검증한다 | — |
| 백그라운드 작업 | `after()` (최선 노력) + Privy 웹훅 + 조회 시 지연 확인 + Vercel Cron 하루 1회 | 상주 프로세스 없이 NFR-REL-01 을 만족한다 (§6.5) | Workflow SDK 는 내구성이 있지만 의존성이 늘어난다. 확장 지점으로만 둔다 |

### 2.3 주요 설계 결정

| # | 결정 | 근거 |
|---|---|---|
| K-01 | 지갑은 Privy | 서버 signer 에 정책을 붙이고 TEE 안에서 기본 거부로 강제한다 (NFR-SEC-02). Base Sepolia 가스 대납, 사용자 내보내기, signer 제거를 문서로 확인했다. Web3Auth Node SDK 는 서버가 개인키를 직접 받는 구조라 FR-WAL-01 과 충돌한다 (§5.1) |
| K-02 | OAuth issuer = `PUBLIC_ORIGIN` (예: `https://quest.example`) | 회사 식별자가 issuer 가 없을 때의 `https://{domain}` 과 같은 문자열이 된다. 그래서 signed-out 단계에서 sign-in 단계로 넘어가도 Session JWT 의 aud 와 에이전트의 User ID 가 바뀌지 않는다 (규격 §3.2, 가이드: Signed-out support without OAuth) |
| K-03 | 인가 서버는 Next Route Handler 로 자체 구현, Direct Sign-In 만 제공 | 규격 §4 는 Direct 를 SHOULD 로 권한다. Device·Mediated 는 범위 밖 (Mediated 는 2027-03-17 폐지 예정, 확장 문서 §1) |
| K-04 | access/refresh token 은 불투명 무작위 문자열, DB 에 SHA-256 해시로 저장 | 요청마다 grant 상태를 확인하므로 해제가 즉시 반영된다 (가이드: Token lifetimes and sign-out, UC-05) |
| K-05 | DB 는 Postgres 하나, 리플레이·한도·세션도 DB | 서버리스 인스턴스 간 공유가 필요하다 (가이드: Verifying the Session header, "share it across every server") |
| K-06 | 온체인 확인은 "제출 직후 짧은 대기 → Privy 웹훅 → 조회 시 지연 확인 → 하루 1회 cron" 4중 경로 | Vercel Hobby 에서 상주 프로세스와 분 단위 cron 이 없다. 어느 경로로 와도 같은 멱등 함수 `reconcileParticipation()` 을 부른다 |
| K-07 | 완료 판정은 체인 데이터로 한다 (Privy 상태값을 믿지 않음) | receipt 의 EntryPoint `UserOperationEvent.success` 와 대상 컨트랙트 이벤트를 함께 확인한다. 번들 트랜잭션은 성공해도 내부 호출이 실패할 수 있기 때문이다 (§6.5) |
| K-08 | Operations 확장은 채택하지 않는다 | 확장은 선택 사항이고 어느 작업에 승인을 받을지는 회사가 정한다 (Ops §1, §8.1, 규격 §3.3). D-07 과 일치 (§3.8) |
| K-09 | 원장은 DB 트리거로 UPDATE/DELETE 를 막고, 탈퇴는 `subjects` 가명 행으로 익명화 | 원장을 한 줄도 바꾸지 않고 개인정보 연결만 끊는다 (D-12) |
| K-10 | 이메일을 우리 DB 에 저장하지 않는다 | Privy 신원 토큰에서 필요할 때만 읽는다 (NFR-PRV-01) |
| K-11 | 웹 언어는 `/ko`, `/en` 경로 접두어 + `aq_lang` 쿠키 | 첫 방문은 `Accept-Language` 를 보지 않고 한국어로 보낸다 (FR-WEB-02). 경로가 언어를 담으므로 브라우저 에이전트가 링크를 그대로 따라갈 수 있다 |

### 2.4 디렉토리 구조

```
agent-quest/
├── config/
│   ├── quests.ts                  # 운영자 퀘스트 정의 (FR-OPS-01, 커밋됨)
│   ├── limits.ts                  # 시빌 한도 초기값 (§11.2)
│   └── privy-policy.ts            # signer 정책 원본 buildSignerPolicy() (§5.3, 원격과 일치 검사)
├── contracts/                     # Foundry 프로젝트
│   ├── src/AgentQuestBadge.sol
│   ├── src/MockPartnerDex.sol
│   ├── test/
│   └── script/Deploy.s.sol
├── scripts/                       # 운영 스크립트 (로컬에서 실행)
│   ├── quests-sync.ts             # config/quests.ts → DB
│   ├── privy-setup.ts             # key quorum, 정책 생성·검증
│   ├── ops-report.ts              # FR-OPS-02, FR-OPS-04, SC-04 지표
│   ├── points-adjust.ts           # FR-OPS-03
│   ├── rotate-signer-key.ts       # NFR-SEC-03
│   └── fake-agent-keys.ts         # 가짜 에이전트 키 생성
├── src/
│   ├── proxy.ts                   # 언어 접두어 리다이렉트만 담당 (§8.3)
│   ├── app/
│   │   ├── [lang]/                # 웹 화면 (ko, en)
│   │   ├── .well-known/poppy.json/route.ts
│   │   ├── .well-known/oauth-protected-resource/route.ts
│   │   ├── .well-known/oauth-authorization-server/route.ts
│   │   ├── oauth/{authorize,token,revoke}/route.ts
│   │   ├── poppy/{tasks,feedback}/route.ts
│   │   ├── api/v1/...             # 에이전트 API
│   │   ├── api/web/session/route.ts
│   │   ├── api/webhooks/privy/route.ts
│   │   ├── api/cron/reconcile/route.ts
│   │   └── docs/agents/page.tsx   # 영어 에이전트 안내 (FR-INT-03)
│   ├── server/                    # 'server-only' 모듈
│   │   ├── config/env.ts          # zod 로 환경변수 검증
│   │   ├── db/{schema.ts,client.ts}
│   │   ├── poppy/                 # 세션 검증, client metadata, 오류, 발견 문서
│   │   ├── oauth/                 # authorize, token, revoke, assertion, scopes
│   │   ├── auth/                  # IdentityProvider(Privy, Fake), 웹 세션
│   │   ├── wallet/                # WalletService(Privy, Fake)
│   │   ├── chain/                 # 템플릿, 실행기, 검증기
│   │   ├── quests/                # 서비스, 상태 기계, reconcile
│   │   ├── ledger/ referrals/ leaderboard/
│   │   ├── ratelimit/ audit/ metrics/
│   │   └── log.ts                 # 영문 로그 + [subsystem] 태그 + 비밀값 마스킹
│   ├── i18n/{ko.json,en.json,dictionary.ts}
│   └── components/
├── drizzle/                       # 생성된 SQL 마이그레이션
└── test/
    ├── fake-agent/                # 가짜 에이전트 라이브러리와 CLI
    ├── integration/
    ├── e2e/                       # Playwright
    └── live/                      # Privy + Base Sepolia 실연동 (수동 실행)
```

### 2.5 서버리스 동작 원칙

- 함수 인스턴스는 언제든 사라진다. 메모리 캐시는 성능용으로만 쓰고 정확성에 필요한 상태(리플레이, 한도, 세션, 참여 상태)는 DB 에 둔다.
- `after()` 는 최선 노력이다 (Next 문서: 재시도 없음, 인스턴스 종료 시 유실). 유실돼도 다음 확인 경로가 같은 일을 이어받도록 모든 후속 작업을 멱등하게 만든다.
- 배포 호스트 확인: 요청의 호스트가 `PUBLIC_ORIGIN` 의 호스트와 다르면(예: Vercel 프리뷰 URL) 발견 문서와 OAuth 메타데이터는 404 를 돌려준다. 규격 §3.1 은 `organization.domain` 이 문서를 서빙한 호스트여야 한다고 요구하므로, 다른 호스트에서 같은 문서를 내보내지 않는다.
- 로컬 개발(`http://localhost:3000`)은 HTTPS 가 아니다. 규격은 테스트용으로 다른 포트·주소를 "일부러 설정한 경우" 허용한다 (규격 §3, §3.1). 가짜 에이전트만 이 설정으로 로컬에 붙는다 (§13.2).

---

## 3. Poppy 연동

### 3.1 식별자와 발견 문서 (FR-INT-01)

**회사 식별자**: `COMPANY_ID = ISSUER = PUBLIC_ORIGIN` (소문자 호스트, 끝 슬래시 없음). 시제품의 `src/lib/config.ts` 계산식을 그대로 쓴다. sign-in 을 붙인 뒤에도 문자열이 바뀌지 않는다 (K-02).

**`GET /.well-known/poppy.json`** (규격 §3, §3.1). `Cache-Control: public, max-age=300`.

```json
{
  "protocol_version": "1.0",
  "organization": {
    "name": "agent-quest",
    "domain": "quest.example",
    "logo_uri": "https://quest.example/logo.png"
  },
  "auth": {
    "scopes": {
      "quests:read": "See your quest progress and the results of quests you joined, including transaction links. Needed to check whether a quest finished.",
      "quests:execute": "Join quests for you. The service sends a fixed testnet transaction from your agent-quest wallet for each quest, with gas paid by the service. Needed to join any on-chain quest. A sent transaction cannot be undone.",
      "profile:read": "See your wallet address, point balance, point history, and your referral code and prompt. Needed to report points or share a referral.",
      "profile:write": "Apply a friend's referral code to your new account. Only possible shortly after sign-up, once. Not needed for anything else.",
      "wallet:read": "See the balances of your agent-quest wallet on the supported networks. Needed to tell you what is in your wallet. Cannot move anything."
    },
    "scope_hints": {
      "quests:read": { "changes": "none", "personal_data": false },
      "quests:execute": { "changes": "irreversible", "personal_data": false },
      "profile:read": { "changes": "none", "personal_data": true },
      "profile:write": { "changes": "irreversible", "personal_data": false },
      "wallet:read": { "changes": "none", "personal_data": true }
    }
  },
  "apis": [
    {
      "type": "openapi",
      "url": "https://quest.example/api/v1/openapi.json",
      "description": "Testnet quests: list quests, join one, check results, see points and referral."
    }
  ],
  "tasks": { "endpoint": "https://quest.example/poppy/tasks" }
}
```

- `auth.issuer` 는 생략한다. 인가 서버가 하나이므로 선택 사항이다 (규격 §3.1).
- `agent`(대화)와 `web.browser_session_endpoint`(브라우저 결합)는 MVP 에서 제공하지 않는다. 브라우저 에이전트는 일반 방문자로 웹을 쓴다 (규격 §3.1 `web` 설명, §8.5).
- `extensions` 는 비워 둔다 (§3.8).
- 단계별 게시: P2 까지는 `auth` 블록 없이 signed-out 전용으로 게시하고 `/.well-known/oauth-protected-resource` 는 404 를 돌려준다 (규격 §3.2 첫 항목). P3 에서 인가 서버와 함께 `auth` 블록과 두 메타데이터를 한 번에 게시한다 (가이드: "publish protected resource and authorization server metadata together"). **P3 에서 게시했다 (2026-12-20).** 두 메타데이터 문서도 poppy.json 과 같이 `PUBLIC_ORIGIN` 호스트에서만 응답하고 다른 호스트(프리뷰 배포)에는 404 를 준다. protected resource 문서에는 `bearer_methods_supported: ["header"]` 를 더했다. `apis[].description` 은 단계마다 제공하는 기능에 맞춰 바꾼다 (P3: "list quests, sign in, and see your wallet and points").

**`GET /.well-known/oauth-protected-resource`** (RFC 9728, 규격 §3.2)

```json
{
  "resource": "https://quest.example",
  "authorization_servers": ["https://quest.example"],
  "scopes_supported": ["quests:read", "quests:execute", "profile:read", "profile:write", "wallet:read"]
}
```

**`GET /.well-known/oauth-authorization-server`** (RFC 8414, 규격 §3.2). issuer 에 경로가 없으므로 이 URL 이 RFC 8414 §3.1 의 위치다.

```json
{
  "issuer": "https://quest.example",
  "authorization_endpoint": "https://quest.example/oauth/authorize",
  "token_endpoint": "https://quest.example/oauth/token",
  "revocation_endpoint": "https://quest.example/oauth/revoke",
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "response_types_supported": ["code"],
  "code_challenge_methods_supported": ["S256"],
  "token_endpoint_auth_methods_supported": ["private_key_jwt"],
  "token_endpoint_auth_signing_alg_values_supported": ["ES256", "PS384"],
  "revocation_endpoint_auth_methods_supported": ["private_key_jwt"],
  "revocation_endpoint_auth_signing_alg_values_supported": ["ES256", "PS384"],
  "scopes_supported": ["quests:read", "quests:execute", "profile:read", "profile:write", "wallet:read"],
  "protected_resources": ["https://quest.example"],
  "authorization_response_iss_parameter_supported": true,
  "client_id_metadata_document_supported": true
}
```

- `protected_resources` 에 `https://{domain}` 을 반드시 넣는다. 에이전트가 이를 확인하지 못하면 issuer 를 쓰지 않는다 (규격 §3.2).
- `dpop_signing_alg_values_supported` 와 `pushed_authorization_request_endpoint` 는 넣지 않는다. 넣지 않으면 에이전트는 DPoP·PAR 없이 진행한다 (규격 §4.2, §4.5).
- `client_id_metadata_document_supported` 는 가이드의 권고(Verifying personal agents)를 따른다.

### 3.2 세션 검증 (FR-INT-02)

시제품 `src/lib/poppy/session.ts` 의 절차를 유지하고 §14 의 수정 사항을 반영한다. 모든 에이전트 API, `/poppy/*` 엔드포인트가 한 함수 `verifyPoppyRequest(request, opts)` 를 거친다. 가이드(Verifying the Session header)의 권고대로 한 곳에서 검증하고, 검증된 `{clientId, sid, userId, agentId, account?, scopes?}` 만 하위 서비스에 넘긴다. Proxy 에서는 검증하지 않는다. Next 문서가 Proxy 를 "full authorization solution" 으로 쓰지 말라고 하고, 검증에 DB 가 필요하기 때문이다.

검증 순서 (규격 §5.2 Delegated keys, §5.3):

1. **헤더 존재와 버전**: `Poppy-Session` 이 없으면, Session 클레임이 필요한 엔드포인트는 `invalid_session` 으로 거부한다 (규격 §5.3 "MUST reject a request without the Session header when handling it depends on Session claims"). 있으면 `Poppy-Version` 이 `^\d+\.\d+$` 이고 major 가 `1` 이어야 한다. 아니면 `version_unsupported` (규격 §3.4).
2. **Session JWT 헤더**: `typ=poppy-session+jwt`, `alg=ES256`, `kid` 존재, `poppy_dlg` 존재. delegation 없이 jwks 키로 직접 서명한 JWT 는 거부한다.
3. **client metadata**: `iss`(= client_id) 를 HTTPS URL 로 확인하고, 리다이렉트를 따르지 않고 가져온다. `client_id` 가 가져온 URL 과 같아야 한다. `jwks_uri` 는 HTTPS 이고 client_id 와 같은 호스트여야 한다 (규격 §4.1). 주소 검사는 §11.5.
4. **delegation 검증**: `kid` 로 jwks 키를 찾아 서명 검증. `alg` ∈ {ES256, PS384}, RSA 키는 2048~4096비트 (가이드: Signing and verifying JWTs), `typ=poppy-delegation+jwt`, `iss` 일치, 미만료, `exp - iat ≤ 24h`, `cnf.jwk` 는 P-256 공개키이고 비밀 멤버가 없다.
5. **Session JWT 서명**: `cnf.jwk` 로 검증하고 `kid` 가 그 키의 RFC 7638 thumbprint 인지 확인한다.
6. **클레임**: `aud === COMPANY_ID` (문자 단위 비교), `htm` 이 요청 메서드, `htu` 가 `PUBLIC_ORIGIN + pathname` (쿼리·프래그먼트 제외, 내부 Host 헤더를 쓰지 않음, 가이드 권고), `iat` 가 60초 창 안 (미래 방향 30초 허용), `sid`·`sub`·`jti` 존재.
7. **access token 결합**: `Authorization: Bearer` 가 있으면 `ath` 가 SHA-256 해시와 일치해야 하고, 토큰이 **같은 client_id 에 발급**됐어야 한다 (규격 §5.3 세 번째 항목. 시제품에 없음). 토큰이 없으면 `ath` 가 없어야 한다. `Authorization: DPoP` 는 우리가 DPoP 토큰을 발급하지 않으므로 `invalid_token` 으로 거부한다.
8. **리플레이**: `(client_id, jti)` 를 `poppy_replay` 테이블에 넣는다. 이미 있으면 `invalid_session` (규격 §5.3 "Replayed JWTs" 는 MAY, 우리는 적용한다. §11.3).
9. **세션 조회**: `(client_id, sid)` 로 `poppy_sessions` 를 찾는다. 없으면 새로 만든다. 있으면 `sub`, `agent_id` 가 처음 값과 같은지 확인하고 다르면 `invalid_session` (가이드: Sessions "reject later Session JWTs for it with different ones"). `ended_at` 이 있으면 `session_ended`. signed-in 요청인데 세션에 기록된 계정과 토큰의 계정이 다르면 `session_ended` (규격 §5.4 MAY).
10. **허용 정책**: 차단 목록의 client_id 는 `invalid_session` (규격 §4.1 "refused Personal Agent ... invalid_session at a resource").

성능: 검증된 delegation 은 delegation 문자열 전체의 SHA-256 을 키로 만료 시각까지 인스턴스 메모리에 캐시한다 (규격 §5.2 MAY, 가이드는 jti 가 아니라 전체 해시를 키로 쓰라고 권한다). client metadata·jwks 는 HTTP 캐시 헤더를 따르되 1분~1시간으로 제한한다. 모르는 `kid` 로 인한 jwks 재조회는 jwks_uri 당 30초에 1회로 제한한다 (가이드: Rotating keys).

선택 강화 (Could): 같은 delegated key thumbprint 가 delegation 수명 안에서 다른 `sub` 로 서명하면 거부한다 (규격 §5.2 마지막 문단 MAY). 구현 비용이 작으면 P2 에 넣는다.

### 3.3 OAuth 인가 서버 (FR-INT-04)

Direct Sign-In 만 제공한다 (규격 §4.2). 이전 초안 §4.3 을 재료로 하되 규격의 추가 요건을 모두 반영한다.

#### 3.3.1 에이전트 인증 (규격 §4.1)

- client_id 는 HTTPS URL 이고, 그 URL 의 문서(CIMD)를 가져와 `client_id` 일치, `jwks_uri` 같은 도메인, `redirect_uris` 각 항목이 같은 도메인의 HTTPS URL 이거나 루프백 URI 인지 확인한다.
- 토큰·폐기 엔드포인트의 클라이언트 인증은 `private_key_jwt` (RFC 7523) 하나만 받는다.
  - `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer`
  - assertion 의 `iss = sub = client_id`, `aud` 는 **issuer 문자열 하나**와 정확히 같아야 한다. 토큰 엔드포인트 URL 을 aud 로 쓴 assertion 은 거부한다.
  - `alg` ∈ {ES256, PS384} 둘 다 받는다 (MUST). `alg: none`, HS* 는 거부.
  - `iat`, `exp`, `jti` 필수. `exp - iat > 300초` 이면 거부할 수 있고(MAY) 우리는 거부한다. 300초 이하는 거부하지 않는다 (MUST NOT).
  - `jti` 재사용은 `poppy_replay` (scope=`assertion`) 로 막는다 (가이드 권고).
  - 실패 시 `invalid_client` (HTTP 401).
- 차단된 client_id: 토큰·폐기 엔드포인트에서 `invalid_client`(401), 인가 엔드포인트에서는 리다이렉트 없이 403 오류 페이지, 리소스에서 `invalid_session` (규격 §4.1 "If the Company refuses the agent, its authorization server answers with `invalid_client`"). `unauthorized_client` 는 규격상 sign-in 거부에만 쓰는 코드라 쓰지 않는다. (P3 구현 때 원문 대조로 v1.1 의 `unauthorized_client` 를 고쳤다.)

#### 3.3.2 인가 요청 `GET /oauth/authorize`

필수 파라미터: `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`(권장), `code_challenge`, `code_challenge_method=S256`. 선택: `prompt=consent`, `referral_code`(우리 확장 파라미터, §7.2).

처리:

1. client 검증(§3.3.1 의 CIMD 확인)과 `redirect_uri` 정확 일치(루프백은 포트만 예외, RFC 8252 §7.3)에 실패하면 **리다이렉트하지 않고** 오류 페이지를 보여 준다 (RFC 6749 §4.1.2.1).
2. 그 외 오류는 `redirect_uri` 로 `error`, `state`, `iss` 를 붙여 돌려보낸다. `code_challenge_method=plain` 또는 누락은 `invalid_request`, scope 누락·미지원 scope 는 `invalid_scope` (규격 §4.7).
3. 검증된 요청을 `oauth_authorization_requests` 에 저장(10분 유효)하고 `/{lang}/oauth/consent?request={id}` 로 보낸다. 이후 화면은 이 id 만 들고 다니므로 브라우저에서 파라미터를 바꿀 수 없다.
4. 동의 화면(§8.4)에서 웹 세션이 없으면 Privy Google 로그인을 먼저 한다. 계정이 없으면 이 화면 안에서 가입 단계를 진행한다 (§4.1).
5. 사용자가 승인하면(요청 scope 의 부분집합, 1개 이상)
   - 계정이 없으면 지갑·signer 확인(§5.4)과 신규 계정 한도(§11.2)를 거쳐 계정을 만들고 가입 퀘스트를 처리한다 (§4.1, 계정 생성 트랜잭션),
   - 이어서 하나의 DB 트랜잭션에서 인가 요청을 소비(조건부 UPDATE)하고, `oauth_grants` 에 새 grant(이번 sign-in 의 토큰 계열)를 만들고, 인가 코드(무작위 32바이트, 10분, 1회용, 해시 저장)를 발급하고, 감사 로그 `agent.connected` 를 남긴다.
   - 계정 생성과 grant 발급을 한 트랜잭션으로 묶지 않은 이유: 계정 생성은 같은 Privy 사용자에 대해 멱등이라, grant 단계가 실패해도 다시 승인하면 같은 계정으로 이어진다. 지갑이 준비되지 않으면(`wallet_not_ready`) 인가 요청을 소비하지 않으므로 사용자가 같은 화면에서 다시 시도할 수 있다.
   그리고 `redirect_uri?code=…&state=…&iss=https%3A%2F%2Fquest.example` 로 보낸다 (RFC 9207, 규격 §4.2 "including on error=access_denied").
6. 거부하거나 scope 를 하나도 고르지 않으면 `error=access_denied` (규격 §4.7 "if the User approves none, it ends as a decline"). 새로 가입하던 사용자면 계정을 만들지 않는다 (UC-01 예외 흐름).
7. `prompt=consent` 유무와 관계없이 **항상 동의 화면을 보여 준다.** 규격 §4.2 와 §10.8 은 `prompt=consent` 가 있으면 보여 주라고 하고, 항상 보여 주면 이 조건을 단순하게 만족한다.

#### 3.3.3 토큰 요청 `POST /oauth/token`

`application/x-www-form-urlencoded`, 응답에는 항상 `Cache-Control: no-store`.

- `grant_type=authorization_code`: `code`, `redirect_uri`(인가 요청과 동일), `code_verifier`, 클라이언트 인증. 코드가 이미 쓰였으면 `invalid_grant` 를 돌려주고 그 코드로 만든 grant 를 폐기한다 (RFC 6749 §4.1.2).
- `grant_type=refresh_token`: refresh token 을 **매번 회전**한다. 이미 회전된 refresh token 이 다시 오면 grant 전체를 폐기한다 (RFC 9700 §4.14.2, 가이드 권고). `scope` 로 축소 요청 가능, 확대는 `invalid_scope`. `resource` 가 `https://{domain}` 이 아니면 `invalid_target` (규격 §4.5, 서비스가 하나뿐).
- 응답:

```json
{
  "access_token": "aq_at_3q2…",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "aq_rt_9Hk…",
  "scope": "quests:read quests:execute profile:read"
}
```

- `scope` 는 항상 포함한다 (규격 §4.7 은 요청과 같을 때만 생략을 허용하므로 항상 포함해도 맞다). 요청하지 않은 scope 는 절대 주지 않는다 (규격 §4.7 MUST NOT).
- 오류: `invalid_client`(401), `invalid_grant`, `invalid_scope`, `invalid_request`, `unsupported_grant_type`, `invalid_target`, `unauthorized_client`, 한도 초과 429 + `Retry-After`.

#### 3.3.4 폐기 `POST /oauth/revoke` (RFC 7009, 규격 §4.6)

- 클라이언트 인증 필수. `token_type_hint=refresh_token` 이면 그 refresh token 이 속한 grant 를 폐기하고, grant 의 access token 도 함께 무효화한다 (가이드: Token lifetimes, RFC 7009 §2.1).
- 다른 client 의 토큰이거나 모르는 토큰이어도 200 을 돌려준다 (RFC 7009 §2.2).
- 해당 client 의 grant 가 모두 폐기되면 그 에이전트는 이 계정에서 sign-out 상태가 된다. 세션은 signed-out 으로 계속된다 (규격 §5.5).

### 3.4 스코프 (FR-INT-05)

| scope | 허용하는 것 | changes | personal_data |
|---|---|---|---|
| `quests:read` | 내 퀘스트 진행 상태, 참여 결과 (상태, tx 해시, 실패 사유) | none | false |
| `quests:execute` | 퀘스트 참여 요청 (온체인 실행 트리거) | irreversible | false |
| `profile:read` | 지갑 주소, 포인트 잔액·이력, 내 추천 코드·프롬프트 | none | true |
| `profile:write` | 가입 직후 추천 코드 1회 적용 | irreversible | false |
| `wallet:read` | 지원 체인의 지갑 잔고 (P7, §18.5) | none | true |

- 이전 초안의 `quests:join` 을 `quests:execute` 로 바꿨다. "되돌릴 수 없는 실행" 이라는 뜻이 이름에 드러나게 했다. FR-INT-05 의 "온체인 실행은 별도 범위" 를 만족한다.
- 퀘스트 목록(`GET /quests`)과 리더보드는 scope 없이 쓸 수 있다 (FR-QST-01).
- 스코프 검사는 엔드포인트마다 선언하고 공통 래퍼가 강제한다. 토큰이 없으면 `401` + `WWW-Authenticate: Bearer scope="…"`, scope 가 모자라면 `403` + `error="insufficient_scope"` (규격 §7).
- `poppy:browser-sign-in` 은 제공하지 않는다. `browser_session_endpoint` 를 게시하지 않는 회사에는 에이전트가 이 scope 를 요청하지 않는다 (규격 §6).

### 3.5 토큰 수명, 갱신, 로그아웃 (FR-INT-06)

| 항목 | 값 | 근거 |
|---|---|---|
| 인가 요청 | 10분 | RFC 10027 계열의 짧은 요청 권고 (가이드: Consent pages) |
| 인가 코드 | 10분, 1회 | RFC 6749 §4.1.2 의 권장 상한. 처음엔 60초였으나 뮤즈가 우리 리다이렉트와 코드 교환 사이에 자기 로그인을 시켜 65초 만에 교환해 만료됐다(2026-12-22). 1회용·PKCE·client assertion 이 함께 필요해 길이를 늘려도 위험은 거의 같다 |
| access token | 1시간, 불투명, 매 요청 DB 확인 | 가이드: "lifetime of hours, not days" |
| refresh token | 90일, 미사용 30일이면 만료, 매 갱신 회전 | 가이드: "such as 90 days, and expire ones that go unused sooner" |
| 토큰 저장 | SHA-256 해시만 저장 | 평문 유출 방지 |

- 로그아웃(에이전트 쪽): 에이전트가 refresh token 을 폐기한다 (§3.3.4).
- 연결 해제(사용자 쪽, UC-05): 웹에서 에이전트를 끊으면 해당 `(account, client_id)` 의 모든 grant 를 폐기한다. 다음 요청부터 `invalid_token`, 갱신은 `invalid_grant` 를 받는다 (규격 §5.5).
- 이미 접수된 참여(상태 `submitted`)는 토큰이 폐기돼도 확인과 보상은 끝까지 진행한다. 새 실행만 막는다 (가이드: "Don't stop accepted work because the access token that started it expired"). 실행은 제출 순간에 끝나므로 진행 중 작업을 refresh token 에 묶을 필요가 없다.

### 3.6 오류 코드와 HTTP 상태 (FR-INT-02, NFR-CMP-02)

시제품의 `PoppyError` 는 항상 400 을 돌려준다. 이를 코드별 상태로 바꾼다.

| 상황 | 상태 | 형식 | 근거 |
|---|---|---|---|
| Session 헤더 누락(필요한 엔드포인트), 검증 실패, 차단된 client | 400 | `{"error":"invalid_session","error_description":"…"}` | 규격 §5.3, §7 |
| 종료된 세션, 세션 중 계정 변경 | 400 | `{"error":"session_ended"}` | 규격 §5.5, §5.4 |
| `Poppy-Version` 누락·비호환 | 400 | `{"error":"version_unsupported"}` | 규격 §3.4 |
| 토큰 없음 (계정 필요) | 401 | `WWW-Authenticate: Bearer scope="quests:execute", resource_metadata="https://quest.example/.well-known/oauth-protected-resource"` | 규격 §7 |
| 토큰 만료·폐기·위조, DPoP 스킴 | 401 | `WWW-Authenticate: Bearer error="invalid_token"` | 규격 §7 |
| scope 부족 | 403 | `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` | 규격 §7 |
| 요청 한도 초과 | 429 | `Retry-After: <초 단위 정수>`, 본문 `{"error":"rate_limited"}` | 규격 §5.6, RFC 9110 §10.2.3 |
| 지갑 서비스·RPC 장애, 실행 여부 미확정 | 503 | `Retry-After: <초>`, `{"error":"temporarily_unavailable"}` | NFR-REL-02, Ops §7 의 원칙 차용 |
| 형식 오류 | 400 | `{"error":"invalid_request"}` | 규격 §8.13, §9.3 과 같은 표기 |
| 업무 오류 | 404/409 | §10.1.3 의 앱 오류 코드 | — |

- `error_description` 에는 계정 정보나 다른 사용자 데이터를 넣지 않는다 (가이드: Error messages).
- "존재하지 않음" 과 "다른 사람 소유" 는 같은 404 로 답한다 (가이드: Error messages).
- `extension_required` 는 확장을 쓰지 않으므로 발생하지 않는다.
- 한도 응답에는 가이드 권고대로 `RateLimit`, `RateLimit-Policy` 헤더도 붙인다. 형식은 draft-ietf-httpapi-ratelimit-headers-12 (2026-11-20) 를 따른다: `RateLimit-Policy: "agent";q=1200;w=60`, `RateLimit: "agent";a=0`. 초안 12 에는 예전 초안의 `r`·`t` 가 없어 남은 시간은 `Retry-After` 로만 알린다 (U-16, P2 확인).

### 3.7 tasks, feedback, skill_index (FR-INT-07)

**`GET /poppy/tasks`** (규격 §9). 모든 세션에 같은 응답을 주므로 Session 헤더 검증 없이 `Cache-Control: public, max-age=300` 으로 서빙한다 (규격 §9 "can serve it without verifying the header").

```json
{
  "excluded_tasks": [
    {
      "task": "Delete my agent-quest account",
      "alternative": {
        "instructions": "The User deletes the account themselves on the settings page after signing in.",
        "references": [{ "type": "web", "url": "https://quest.example/en/me/settings" }]
      }
    },
    {
      "task": "Export my wallet private key",
      "alternative": {
        "instructions": "Only the User can export the key, on the settings page.",
        "references": [{ "type": "web", "url": "https://quest.example/en/me/settings" }]
      }
    },
    { "task": "Send tokens or ETH from my wallet to an address" }
  ],
  "feedback": { "endpoint": "https://quest.example/poppy/feedback" }
}
```

**`POST /poppy/feedback`** (규격 §9.3)

- 본문 `{ "task": string ≤ 200, "description": string ≤ 2000 }`. 초과·누락은 `400 {"error":"invalid_request"}`.
- Session 헤더를 검증한 경우에만 client_id 와 sid 를 붙여 저장한다. 검증하지 않았거나 실패하면 출처 없이 저장할 수 있지만, 우리는 검증 실패를 `invalid_session` 으로 답한다 (규격 §5.3 "rejects a failed check").
- `202` 본문 없음. 해당 작업이 실제로 가능하면 `200` 과 alternative 를 돌려줄 수 있다 (MVP 는 202 만).
- 보고 내용은 데이터로만 취급한다. LLM 에 넣지 않고, 운영 리포트에서 이스케이프해서 보여 준다 (규격 §9.3 "MUST treat a report's text as data").
- 한도: (client_id, sub) 당 하루 10건.

**skill_index** (규격 §9.4): Could. P6 에서 `agent-quest` 스킬 하나(`/poppy/skills/agent-quest/SKILL.md`, 가입부터 결과 보고까지의 순서)를 게시한다. 인덱스 형식은 Agent Skills discovery 0.2.0 제안서의 고정 리비전을 따라야 하는데 그 원문은 아직 읽지 않았다 (U-11). 각 항목은 `name`, `description`, `type: "skill-md"`, `url`, `digest: "sha256:<64 hex>"` 를 가진다 (규격 §9.4). digest 는 빌드 시 계산한다.

### 3.8 Operations 확장과 건별 승인 (A-04, FR-INT-10)

원문 확인 결과:

- Operations 확장은 선택 사항이다. 회사는 `extensions.operations` 를 게시할 때만 이 방식을 쓰고, 어떤 작업에 승인을 요구할지 스스로 정한다 (Ops §1 "A Company chooses which actions need approval", Ops §2, 규격 §3.3 "Supporting an extension is always optional").
- 확장을 쓰더라도 "에이전트 승인(agent approval)", 즉 사용자가 미리 준 지시에 따라 에이전트가 승인하는 방식도 정의돼 있다 (Ops §5).
- 따라서 **규격은 건별 승인을 요구하지 않는다.** D-07(로그인 시 1회 동의, 이후 정책 범위 안 자동 실행)을 유지하고, `operations` 확장을 게시하지 않는다.

이 결정의 보상 통제: (1) 동의 화면에서 `quests:execute` 를 irreversible 로 표시하고 실행 내용을 설명한다, (2) 실행 내용은 서버 템플릿으로 고정된다, (3) Privy Wallet policy 가 테스트넷·허용 컨트랙트·value 0 으로 제한한다. 메인넷 확장 시 재검토한다 (FR-INT-10).

### 3.9 UC-01 첫 가입 시퀀스

```mermaid
sequenceDiagram
  autonumber
  actor U as 사용자
  participant PA as 개인 에이전트
  participant BR as 사용자 브라우저
  participant AQ as agent-quest
  participant PV as Privy
  participant DB as Postgres

  U->>PA: "agent-quest 가입해서 퀘스트 해줘"
  PA->>AQ: GET /.well-known/poppy.json
  PA->>AQ: GET /.well-known/oauth-protected-resource
  PA->>AQ: GET /.well-known/oauth-authorization-server
  Note over PA: domain, issuer, protected_resources 확인 (규격 §3, §3.2)
  PA->>BR: authorize URL 열기 (PKCE S256, scope, state, prompt=consent)
  BR->>AQ: GET /oauth/authorize
  AQ->>PA: GET client_id URL (CIMD, 리다이렉트 불허)
  AQ->>DB: 인가 요청 저장 (10분)
  AQ-->>BR: 302 /ko/oauth/consent?request=…
  BR->>PV: Google 로그인 (Privy 모달)
  PV-->>BR: Privy 토큰, 임베디드 지갑 생성
  BR->>AQ: POST /api/web/session (identity token)
  AQ->>PV: 신원 토큰 검증, 사용자·지갑 조회
  AQ-->>BR: 웹 세션 쿠키, 동의 화면 (에이전트 이름·도메인·스코프)
  U->>BR: 스코프 확인 후 "연결" (서명 위임 동의 포함)
  BR->>PV: addSigners(지갑, signer=우리 key quorum, policyIds=[정책])
  BR->>AQ: Server Action approve(request, scopes)
  AQ->>PV: 지갑의 signer 와 정책 연결 확인
  AQ->>DB: 트랜잭션: 계정·가입 퀘스트·grant·인가 코드
  AQ-->>BR: 302 redirect_uri?code&state&iss
  BR-->>PA: code 전달
  PA->>AQ: POST /oauth/token (code, code_verifier, client_assertion)
  AQ->>DB: 코드 1회 사용 처리, 토큰 발급
  AQ-->>PA: access_token, refresh_token, scope
  PA->>AQ: GET /api/v1/me (Poppy-Session + Bearer)
  AQ-->>PA: 지갑 주소, 포인트
  PA-->>U: 가입 완료 보고
```

예외 흐름 대응:

| 예외 (UC-01) | 처리 |
|---|---|
| 로그인 중단·동의 거부 | `access_denied` 로 리다이렉트, 계정을 만들지 않는다. 새 Privy 사용자는 `after()` 로 삭제를 시도하고 실패하면 정리 큐에 넣는다 (§4.4) |
| 이미 가입한 Google 계정 | 기존 계정에 새 grant 를 만든다. 가입 퀘스트는 다시 주지 않는다 |
| 지갑 생성·signer 추가 실패 | 동의 화면에 재시도 버튼을 보여 준다. 계정 생성과 코드 발급은 지갑·signer 확인 이후에만 일어나므로 되돌릴 것이 없다 |

### 3.10 MCP (FR-INT-09, Could)

MVP 에서 제공하지 않는다. 추가할 때는 규격 §7 의 MCP 규칙에 따라 MCP 서버 전용 resource(토큰 audience 분리)와 그 서버의 protected resource metadata 가 필요하므로 인가 서버의 `resource` 처리를 확장해야 한다. P6 의 선택 항목이다.

### 3.11 규격 변경 대응 (C-04)

- 지원 버전은 `SUPPORTED_POPPY_VERSIONS = ["1.0"]` 한 곳에서 관리한다. 새 버전을 추가할 때는 가이드(Serving several versions) 절차를 따른다.
- 규격 원문은 `docs/` 에 사본을 두지 않고 링크와 확인 날짜(2026-12-20)만 남긴다. 다음 구현 단계 시작 시 changelog(https://personalagentprotocol.org/docs/changelog)를 다시 확인한다.

---

## 4. 계정, 에이전트 연결, 탈퇴

### 4.1 계정 생성과 1인 1계정 (FR-ACC-01, FR-ACC-02, A-05)

원문 확인: 규격에는 에이전트를 통한 **계정 생성 절차가 따로 없다.** Direct Sign-In 에서 사용자는 "however the Company allows" 로 로그인한다 (규격 §4.2). 따라서 첫 sign-in 때 계정이 없으면 만드는 방식(FR-ACC-01)이 규격과 충돌하지 않는다. A-05 를 확인으로 닫는다.

- 로그인 수단: Privy 대시보드에서 Google 만 켠다 (C-02). 서버는 신원 토큰의 `linked_accounts` 에 `google_oauth` 계정이 있는지 확인하고, 없으면 거부한다.
- 1인 1계정 (D-09): Privy 는 로그인 수단 하나에 Privy 사용자 하나를 둔다. 우리 `accounts.privy_user_id` 를 UNIQUE 로 둔다. 전화번호 등 추가 확인은 하지 않고 §11.2 의 한도로 보완한다.
- 계정 생성 시점: **동의(또는 웹 첫 로그인의 가입 확인) 승인 때**에만 만든다. 그 전에 위임 동의 체크(서버에서도 확인, 없으면 만들지 않음)와 지갑·signer 를 서버에서 확인한다 (§5.4). 구현: `accountForSession()` (`src/server/oauth/consent.ts`) → `createAccount()` (`src/server/accounts/service.ts`).
- 같은 트랜잭션에서 하는 일: 재가입 확인(§4.5), `subjects` 행(가명 ID, 리더보드 핸들) 생성, `accounts` 행 생성, 추천 코드 생성, 추천 귀속(코드가 있고 재가입이 아니면, §7.2), 가입 퀘스트 처리(재가입이 아니고 활성·한도 여유가 있으면 참여 `confirmed` + 원장 기록), 감사 로그 `account.created`.
- 웹에서 직접 가입(UC-03 경로)도 같은 함수 `createAccount()` 를 쓴다. 웹 가입 화면에는 서명 위임 동의 문구가 들어간다 (§5.4, Q-06 결정).

### 4.2 웹 로그인 세션 (UC-03)

- 브라우저가 Privy 로그인 후 신원 토큰을 `POST /api/web/session` 으로 보내면, 서버는 Privy 공개키로 검증(ES256, `iss=privy.io`, `aud=PRIVY_APP_ID`, 만료)하고 우리 세션을 만든다.
- 쿠키: `__Host-aq_session=<무작위 32바이트>`; `HttpOnly; Secure; SameSite=Lax; Path=/`; 7일. DB 에는 해시만 저장한다. 로컬 개발에서는 `Secure` 를 끈 `aq_session` 을 쓴다.
- **세션은 만든 Privy 앱에 묶인다.** 해시는 `sha256(realm + "\n" + 쿠키 값)` 이고 realm 은 `privy:<PRIVY_APP_ID>` 다(`IdentityProvider.realm`). Privy 앱을 바꾸면 옛 쿠키로는 행을 찾지 못해 로그아웃 상태가 되고, 사용자는 새 앱으로 다시 로그인한다. 새 앱이 모르는 사용자 ID 로 동의 화면까지 가서 `wallet_not_ready` 가 나던 문제(§15 P6)를 막는다. 남은 옛 행은 만료 뒤 cron 이 지운다.
- 화면 변경 작업은 Server Action 으로 처리한다. Next 의 Server Action 은 Origin 검사를 하지만, 탈퇴·연결 해제처럼 되돌릴 수 없는 작업은 확인 단계를 한 번 더 둔다.
- 로그아웃은 세션 행 삭제 + 쿠키 삭제 + Privy 클라이언트 로그아웃.

### 4.3 에이전트 연결과 해제 (FR-ACC-03, FR-ACC-04, UC-05)

- **연결의 정의**: `(account, client_id)` 별로 활성 grant 가 하나 이상 있으면 "연결됨" 이다. sign-in 마다 grant(토큰 계열)가 하나씩 생긴다. 규격 §4.7 은 새 sign-in 의 refresh token 이 이전 것을 대체하고 에이전트가 이전 것을 폐기하라고 권(SHOULD)할 뿐이므로, 서버가 이전 grant 를 강제로 지우지 않는다.
- **사용자 식별자 연결 (FR-ACC-03)**: signed-in 요청에서 세션 검증이 끝나면 `agent_identities(client_id, poppy_user_id, agent_id, account_id)` 를 upsert 한다. Poppy User ID 는 에이전트가 회사마다 다르게 주는 가명이다 (규격 §5.1). 한 계정에 여러 에이전트(client_id)와 여러 User ID 가 연결될 수 있다.
- **목록 화면 (FR-ACC-04)**: 가이드(Account settings) 권고대로 에이전트 이름, client_id 도메인, 로고, 허용 scope, 마지막 사용 시각을 보여 준다. 이름과 로고는 에이전트가 스스로 정한 값이므로 도메인을 함께 보여 준다.
- **해제 (UC-05)**: "연결 끊기" → 해당 client_id 의 모든 grant 폐기, access token 즉시 무효, `agent_identities` 는 이력으로 남긴다(탈퇴 시 삭제). 감사 로그 `agent.disconnected`.
- **위임 서명과의 관계**: 서버 signer 는 계정(지갑) 단위이고 에이전트 단위가 아니다. 에이전트를 끊어도 signer 는 남는다. 그 에이전트의 요청은 토큰 단계에서 거부되므로 UC-05 의 "그 에이전트 요청으로는 더 이상 실행되지 않는다" 를 만족한다. 다만 이 거부는 **우리 서버가** 강제한다. Privy Wallet policy 가 강제하는 것은 실행 범위(컨트랙트·체인·value)다 (Q-10 결정).

### 4.4 탈퇴 (FR-ACC-05, UC-07, D-12)

```mermaid
sequenceDiagram
  autonumber
  actor U as 사용자
  participant BR as 브라우저 (웹)
  participant AQ as agent-quest
  participant PV as Privy
  participant DB as Postgres

  U->>BR: 설정 > 탈퇴
  BR-->>U: 안내: 포인트는 익명으로 남음, 지갑 접근이 끊기므로 먼저 내보내기 권장
  opt 지갑 내보내기
    BR->>PV: exportWallet() (Privy 모달)
  end
  U->>BR: 탈퇴 확인 (확인 문구 입력)
  BR->>PV: removeSigners(지갑) (소유자인 사용자가 서명)
  BR->>AQ: Server Action withdraw()
  AQ->>PV: 지갑에 우리 signer 가 없는지 확인
  AQ->>DB: 트랜잭션: grant·토큰 폐기, Poppy 세션 종료, 웹 세션 삭제,<br/>agent_identities 삭제, 참여의 지갑 주소·tx 해시 제거,<br/>subjects.anonymized_at 설정, withdrawn_identities 추가(§4.5),<br/>accounts 행 삭제, 감사 로그
  AQ-->>BR: 쿠키 삭제, 완료 화면
  AQ->>PV: (after) Privy 사용자 삭제, 실패 시 정리 큐
```

- 순서: signer 해제 → DB 익명화 → Privy 사용자 삭제. signer 제거는 지갑 소유자(사용자)의 서명이 필요하다 (Privy 문서 "Remove signers": NodeJS/REST 는 "The wallet owner must sign the request", 클라이언트는 `removeSigners`). 그래서 사용자가 로그인한 웹 화면에서 먼저 실행한다.
- signer 확인에 실패하면(사용자가 창을 닫음 등) 탈퇴를 진행하지 않고 재시도를 안내한다. 계정 데이터를 지운 뒤 signer 만 남는 상태를 만들지 않기 위해서다.
- 원장: `points_ledger` 는 건드리지 않는다. 원장은 `subject_id` 를 참조하고, `subjects` 행은 개인정보 없이 남는다. 계정 행이 사라지면 subject 와 Google·Privy·지갑의 연결이 끊긴다.
- 리더보드: 익명화된 subject 는 리더보드에서 뺀다 (Q-11 결정).
- 감사 로그: 기존 행은 수정하지 않는다. 감사 로그에는 처음부터 개인정보를 넣지 않는다 (§11.4).
- Privy 사용자 삭제: Privy 는 사용자 삭제 시 지갑을 지우지 않고 "soft delete"(연결 해제·보관)하며 복구가 사실상 어렵다고 경고한다 (Privy 문서 "Deleting users"). 탈퇴 화면에서 내보내기를 먼저 권하고, 탈퇴 후 Privy 사용자를 삭제한다 (Q-01 결정).
- 재가입: 같은 Google 계정으로 다시 가입하면 새 Privy 사용자, 새 지갑, 새 subject 가 생긴다. 보상 처리는 §4.5.
- 구현 (P5): `src/server/accounts/withdraw.ts` 의 `withdrawAccount` 가 위 트랜잭션을 한 번에 한다.
  - 우리 signer 상태가 `missing` 이 아니면 `SignerStillAttached` 로 거부하고 아무것도 바꾸지 않는다.
  - grant·토큰·인가 코드·웹 세션·agent_identities 는 계정 FK cascade 로 지운다. 감사 로그는 `wallet.signer_removed`, `account.withdrawn`.
  - Privy 사용자 삭제는 `privy_cleanup_queue` 에 넣고 응답 뒤(`after()`) 한 번 시도한다. 실패하면 하루 1회 cron 이 60초 × 2^(n-1)(최대 하루) 뒤에 다시 시도한다. Privy 의 404 는 이미 지워진 것으로 본다.
  - 확인 문구는 화면 언어의 단어(ko `탈퇴`, en `withdraw`)이고, 브라우저와 Server Action 이 둘 다 검사한다(`confirmsWithdrawal`).
  - 화면은 `/{lang}/me/settings` 이고, 끝나면 로그아웃 후 `/{lang}?withdrawn=1` 로 간다.
  - 테스트 모드에서는 Server Action `removeFakeSignerAction`·`addFakeSignerAction` 이 가짜 지갑 상태를 바꿔 `removeSigners`·`addSigners` 를 흉내 낸다.

- **실제 확인 (2026-12-23, 운영 v0.1.3, 테스트 계정)**: 탈퇴 전 지갑의 추가 서명자는 우리 signer 1개(정책 1개)였고, 탈퇴 뒤 같은 지갑을 Privy 에서 다시 읽으니 0개였다. 계정·웹 세션·연결·참여의 지갑 주소와 tx 해시가 지워졌고 `wallet.signer_removed`, `account.withdrawn` 이 남았다. Privy 사용자는 404, 정리 큐는 비어 있다. Privy 사용자를 지운 뒤에도 지갑 ID 로 지갑을 조회할 수 있었다.
  - `removeSigners` 는 **Privy 확인 창을 띄우지 않았다**. 사용자가 보는 확인은 우리 화면의 문구 입력뿐이다.

### 4.5 재가입 보상 차단 (Q-02 결정, requirements D-15)

탈퇴한 Google 계정으로 다시 가입하면 **가입 보상을 주지 않고, 추천 피추천인으로 귀속하지 않는다.** 탈퇴 → 재가입으로 가입 보상과 추천인 보상을 반복해 받는 경로를 막기 위해서다. 그 밖의 퀘스트는 새 계정에서 다시 할 수 있다. 이전 subject 의 포인트는 리더보드에서 빠지므로(Q-11) 다시 해도 순위상 이득이 없다.

- 저장: 탈퇴 트랜잭션에서 `withdrawn_identities` 에 `HMAC-SHA256(IDENTITY_HMAC_KEY, "google:" + google_subject)` 를 넣는다. Google subject 는 Privy 신원 토큰의 `linked_accounts` 중 `google_oauth` 에서 읽는다 (U-09).
- 연결 끊기 유지 (D-12): 이 테이블에는 subject·계정·원장과 연결되는 컬럼이 없다. 시각은 날짜(`withdrawn_on`)까지만 남겨, `subjects.anonymized_at` 과 시각을 맞춰 보는 방식으로도 연결되지 않게 한다. 키 없이는 해시에서 Google 계정을 알아낼 수 없다.
- 확인: `createAccount()` 가 같은 방식으로 HMAC 을 계산해 조회한다. 일치하면 `accounts.rejoined = true` 로 만들고, 가입 퀘스트는 참여 행과 원장 기록 없이 "참여 불가, 사유 `rejoined_account`" 로 보여 준다. 추천 귀속 요청은 `409 referral_not_allowed` 로 거부한다.
- 키 버전: `IDENTITY_HMAC_KEYS` 는 `버전:키` 목록이다. 쓰기는 최신 버전, 조회는 모든 버전으로 한다. 원문 subject 를 남기지 않으므로 다시 해시할 수 없다. 그래서 키를 바꿔도 이전 키는 지우지 않는다 (§12.5).
- 보관 기한: 서비스를 운영하는 동안. 서비스를 종료하면 테이블을 지운다.

---

## 5. 지갑과 위임 서명

> **용어**: Privy Wallet policy 는 Privy 가 지갑 서명 요청마다 평가하는 규칙 묶음이다. 규칙에 맞는 요청만 허용하고 나머지는 거부한다(기본 거부). 우리 서버의 위임 signer 에 붙어 있고, 이름은 `agent-quest-signer-v1`, 정의는 `config/privy-policy.ts` 다(§5.3). Privy 대시보드의 Policies 에서 볼 수 있다. 이 문서에서 맥락이 분명한 곳은 줄여서 "정책" 이라고 쓴다("signer 정책", "정책 owner" 등). §3·§11 의 "에이전트 허용 정책" 은 Poppy 클라이언트 허용 목록으로, 이것과 다르다. 동의 화면 문구(§5.4)는 사용자용이라 "지갑 서비스 정책" 을 그대로 쓴다.

### 5.1 지갑 서비스 선택 (C-01, A-03)

| 확인 항목 | Privy | Web3Auth (MetaMask Embedded Wallets) |
|---|---|---|
| 사용자 개인키 비보관 (FR-WAL-01) | 키는 TEE 에서만 재구성, 앱·signer 는 키를 보지 못함 (Privy "Signers overview") | 웹 SDK 는 비수탁. 단 서버측 Node SDK 는 "Private key access: Direct access to private keys" 로 서버가 키를 받는다 (MetaMask 문서 "Embedded Wallet SDK for Node.js") |
| 서버 위임 서명 | signer(key quorum)를 지갑에 추가, 서버는 P-256 authorization key 로 요청에 서명 (Privy "Add signers", "Configure signers") | 키를 서버로 받지 않으려면 Smart Accounts Kit 의 delegation(ERC-7710 계열)을 따로 구성해야 함. 컨트랙트 계정 배포, 번들러·페이마스터 설정이 추가됨 |
| 정책 강제, 기본 거부 | 정책 엔진. 규칙이 없는 메서드는 거부, 어떤 규칙도 맞지 않으면 거부, TEE 안에서 평가 (Privy "Policies overview") | delegation 의 caveat enforcer 로 온체인 강제 가능 (MetaMask "Caveat enforcers"). 강제력은 강하지만 구성 요소가 많음 |
| 허용 목록 (컨트랙트, 체인, value) | `ethereum_transaction.to`, `chain_id`, `value`, `ethereum_calldata.function_name` 조건 (Privy Ethereum 정책 예시) | function call scope, valueLte 류 caveat (문서 목차 수준으로만 확인) |
| Base Sepolia 가스 대납 | "App pays" 지원 네트워크 목록에 Base Sepolia 포함, `sponsor: true`, 테스트넷 스폰서 트랜잭션의 크레딧 과금 값은 항상 "0" (Privy "Gas sponsorship overview", "Query gas spend") | Smart Accounts + Pimlico/Infura 페이마스터 (MetaMask "Native Smart Accounts") |
| 사용자 내보내기 (FR-WAL-05) | React SDK `exportWallet()`, 사용자 소유 지갑은 소유자만 내보내기 가능 (Privy "Export a wallet") | 지갑 UI 의 수동 내보내기는 항상 가능 (MetaMask "Key export settings") |
| 탈퇴 시 signer 해제 (FR-ACC-05) | `removeSigners` 또는 소유자 서명이 있는 지갑 갱신 (Privy "Remove signers") | delegation 비활성화 온체인 트랜잭션 (사용자 서명, 가스 필요) |
| 정책 변경 권한 분리 | 정책에 owner(key quorum)를 지정하면 owner 서명 없이는 수정 불가. owner 가 없으면 앱 시크릿만으로 수정 가능하다고 경고 (Privy "Create a policy") | 컨트랙트 caveat 는 배포 후 불변 |

**선택: Privy.** 근거:

1. NFR-SEC-02 의 "지갑 서비스의 정책으로 강제" 를 Privy Wallet policy(정책 엔진) 하나로 만족한다.
2. 로그인, 지갑, signer, 정책, 가스 대납, 내보내기를 한 공급자로 끝낸다. 1인 운영(NFR-OPS-01)에 맞다.
3. Web3Auth 는 서버 서명을 하려면 서버가 키를 받거나(FR-WAL-01 위반) Smart Accounts Kit + 번들러 + 페이마스터를 따로 조합해야 한다.

트레이드오프: Privy Wallet policy 엔진의 실제 평가 결과는 Privy 를 믿어야 한다(TEE 주장). 온체인 caveat 만큼 공개 검증 가능하지는 않다. 대신 실제 Privy 에 금지된 요청을 보내 거부 동작을 직접 확인했다(P1 실측, 아래 T-02-a). signer·정책·가스 대납은 지금 쓰는 Privy 플랜에서 실제로 동작했다(2026-12-22, §5.5). MAU·웹훅 범위는 아직 미확인이다 (U-05). 막히면 대안은 Web3Auth + Smart Accounts Kit delegation 이다 (§16.3).

### 5.2 키와 소유 구조

| 대상 | 주체 | 보관 위치 | 권한 |
|---|---|---|---|
| 사용자 임베디드 지갑 | 소유자 = 사용자 (Privy user) | Privy TEE | 사용자는 정책 제한 없이 직접 사용·내보내기 (FR-WAL-05) |
| 서버 signer | key quorum `agent-quest-signer` (P-256 authorization key 1개, 임계값 1) | 개인키는 Vercel 환경변수 `PRIVY_AUTHORIZATION_PRIVATE_KEY` 만 | 정책 `agent-quest-signer-v1` 범위 안 `eth_sendTransaction` 만 |
| 정책 owner | key quorum `agent-quest-policy-admin` (P-256 키 1개) | 운영자 비밀번호 관리자에만. 서버에 두지 않는다 | 정책 수정 |
| key quorum 자체 수정 | 해당 quorum 의 키 서명 필요 (Privy "Update key quorum") | — | 키 교체 (§12.5) |

정책에 owner 를 두는 이유: 서버가 침해돼 앱 시크릿과 signer 키가 함께 새도 정책을 넓힐 수 없게 하기 위해서다 (NFR-SEC-02 의 "서버 코드 버그만으로는 범위를 넘을 수 없다" 를 침해 상황까지 넓힌다).

### 5.3 Privy Wallet policy 정의 (FR-WAL-03)

원본은 `config/privy-policy.ts` 의 `buildSignerPolicy()` 다. P1 검증 스크립트가 이것으로 정책을 만들고(owner = 정책 관리자 key quorum), 원격 정책과 규칙을 비교한다. 운영용 `scripts/privy-setup.ts`(P3)도 같은 함수를 쓴다.

| 규칙 (모두 `eth_sendTransaction`, ALLOW) | 조건 |
|---|---|
| `badge-mint-base-sepolia` | `chain_id` eq `84532`, `to` eq Badge 주소, `value` lte `0`, calldata 길이 eq `4` |
| `mock-dex-swap-base-sepolia` | `chain_id` eq `84532`, `to` eq MockPartnerDex 주소, `value` lte `0`, calldata 길이 eq `36`, `demoSwap.amountIn` lte `100e18`(ABI 디코딩) |

- 함수 고정: 이 정책은 함수 이름 조건을 쓰지 않는다. 만들 때는 문서에 그런 필드가 없었지만 지금은 `function_name` 이 있고 동작한다(§17.10). `mint()` 는 calldata 길이 4(선택자만)로 고정한다. Badge 의 다른 상태 변경 함수는 모두 인자가 있어 길이가 달라 어느 규칙에도 맞지 않는다. `demoSwap` 은 길이 36과 ABI 디코딩 조건으로 고정한다.
- **P1 실측 (2026-12-20)**: 컨트랙트 배포 후 아래 요청은 `400 policy_violation` 으로 거부됐다 (T-02-a). 허용 목록 밖 주소, 다른 체인(Ethereum Sepolia), Badge `setApprovalForAll`, `personal_sign`, `eth_signTypedData_v4`, `eth_signTransaction`, `eth_sign7702Authorization`. 같은 idempotency key 로 다시 보내도 결과가 같았다.
- Privy 는 정책보다 시뮬레이션을 먼저 돌린다. 대상 컨트랙트가 revert 하는 요청(Badge `transferFrom`, demoSwap 금액 상한 초과, DEX 주소로 `mint`)은 정책 판단 전에 `execution reverted` 로 막힌다. 컨트랙트가 없던 배포 전에는 같은 요청이 `policy_violation` 이었다. 그래서 T-02-a 는 "정책 거부" 와 "시뮬레이션 거부" 를 나눠 판정하고, 정책 쪽 함수 고정은 시뮬레이션이 성공하는 요청(`setApprovalForAll`)으로 본다.
- **`value` 조건은 강제된다 (2026-12-24 재시험, §17.10). P1 의 결론을 바로잡는다.** P1(2026-12-20)에서는 value 가 붙은 요청이 정책을 통과한다고 봤다. 재시험에서는 `lte "0"`, `eq "0x0"` 규칙이 1 wei 를 `policy_violation` 으로 거절했고, 조건이 없는 대조 규칙은 거절하지 않았다. P1 은 잔고 없는 지갑에서 대납 없이 보냈는데, 이 경우 Privy 는 허용 목록 밖 주소라도 정책보다 먼저 "잔고 부족" 을 돌려준다. 이것을 정책 통과로 잘못 읽었을 가능성이 크다(그 사이 Privy 가 고쳤을 수도 있어 단정하지 않는다).
- **"자산 이동 없음" 은 지금처럼 컨트랙트로도 강제한다.** 허용 목록의 두 컨트랙트는 payable 함수, 소유자, 업그레이드 경로가 모두 없어서 value 가 붙은 호출은 되돌려진다 (forge `test_rejectsValue`). 정책의 `value` 조건과 `to` 허용 목록이 그 앞의 방어선이다.


- 규칙이 없는 메서드(`personal_sign`, `eth_signTypedData_v4`, `eth_signTransaction`, `exportPrivateKey` 등)는 모두 거부된다 (Privy "Policies overview": "If a policy is set on a wallet, the policy must include a rule for any RPC methods ... that the wallet intends to use").
- 컨트랙트 주소는 정책과 요청 모두 EIP-55 체크섬 형식으로 통일한다. 소문자 `to` 요청도 Privy 가 체크섬으로 정규화해 정책을 통과했다 (U-02, P1 확인). 그래도 서버 템플릿은 체크섬으로 보낸다.
- 요청에는 항상 `value: "0x0"` 을 넣는다. 값이 빠진 요청도 통과했지만(P1 확인) 명시하는 쪽을 고정한다.
- Privy 는 가스 대납 요청이면 정책보다 대납 설정을 먼저 검사한다. 대납이 꺼져 있으면 정책과 관계없이 `400 invalid_data` ("Gas sponsorship is not enabled.") 가 온다. 그래서 거부 검증은 대납 없이 보내 정책 판단만 따로 본다.
- 가스 대납에 EIP-7702 위임 서명 허용 규칙은 필요 없다 (U-01, P1 확인). signer 정책에 `eth_sign7702Authorization` 규칙이 없는데도 대납 실행이 성공했다. 반대로 signer 가 직접 `eth_sign7702Authorization` 를 요청하면 정책이 거부한다.

### 5.4 서명 위임 동의와 signer 추가 (FR-WAL-02, FR-INT-10)

- 위임 동의는 **계정 단위, 가입 시 1회**다. 동의 화면 문구(한국어 예): "agent-quest 가 Base Sepolia 테스트넷에서 정해진 퀘스트 컨트랙트(배지, 모의 DEX)를 호출할 때 내 지갑으로 서명합니다. 자산은 이동하지 않고(value 0), 다른 컨트랙트·체인·메시지 서명은 지갑 서비스 정책이 막습니다. 설정에서 탈퇴하면 해제됩니다."
- 에이전트 sign-in 동의 화면은 위 위임 동의와 에이전트 scope 동의를 한 화면에서 받는다 (D-07 "온체인 실행 권한도 이때 한 번에 동의").
- 클라이언트에서 `addSigners({ address, signers: [{ signerId: PRIVY_SIGNER_ID, policyIds: [PRIVY_POLICY_ID] }] })` 를 호출한다.
- **서버 확인 (필수)**: Privy 문서상 `policyIds` 는 선택값이고 비우면 "no policies will apply to the signers requests" 다. 클라이언트 버그로 정책 없는 signer 가 붙으면 NFR-SEC-02 가 깨진다. 그래서 서버는 승인 처리 전에 Privy API 로 지갑을 조회해 우리 signer 의 정책 목록이 정확히 `[PRIVY_POLICY_ID]` 인지 확인하고, 아니면 계정을 만들지 않는다. 실행기도 실행 직전에 같은 확인을 한다(결과를 계정 행에 10분 캐시). 확인할 필드는 지갑 조회 응답의 `additional_signers[].override_policy_ids` 다 (U-08, P1 확인).
- 정책 없는 signer 가 발견되면: 실행을 멈추고(`wallet_not_ready`), 감사 로그 `wallet.signer_policy_mismatch` 와 경고 로그를 남기고, 다음 웹 로그인 때 signer 를 재설정하게 한다.

### 5.5 가스 대납 (FR-WAL-04)

- 서버가 `eth_sendTransaction` 에 `sponsor: true`, `caip2: "eip155:84532"` 를 넣는다. Privy 는 EIP-7702 + 페이마스터로 대납하고, 응답에는 `hash` 가 비어 있고 `user_operation_hash` 와 `transaction_id` 가 온다 (Privy "eth_sendTransaction" API 예시). tx 해시는 이후 거래 조회나 웹훅으로 얻는다 (§6.5).
- 대시보드에서 가스 대납 체인을 Base Sepolia 만 켠다. "클라이언트에서 대납 허용" 은 끈다. 서버를 거치지 않은 대납 요청이 생기지 않게 한다 (Privy "Gas sponsorship setup").
- 스폰서 기능과 사용자 지갑의 session signer 추가(`addSigners`)는 TEE 실행 앱에서만 된다 (Privy 문서).
  - **확인 (2026-12-21)**: 처음 쓴 Privy 앱(2025-02 생성)은 On-device 실행이었다. 이 상태의 `addSigners` 는 "Specifying signers in addSessionSigners is only supported for TEE execution" 으로 실패하고, 서버는 `wallet_not_ready` 로 가입을 거절한다(설계대로). 앞서 이것을 "새 앱의 기본값"이라고 적었으나 틀렸다. 2026-12-22 에 새로 만든 앱은 처음부터 TEE 였다.
  - TEE 이전은 대시보드 Wallets → Advanced 의 "Request access to migrate to TEE" 로 Privy 지원에 요청하며 되돌릴 수 없다. 기존 On-device 지갑은 react-auth 3.13.0 이상이면 각 사용자의 다음 로그인 때 TEE 로 옮겨진다(`embeddedWallets.disableAutomaticMigration` 을 켜지 않은 경우). 옮겨지기 전에는 session signer 를 쓸 수 없다 (Privy "TEE wallet migration guide", 지원팀 답변 2026-12-22).
  - **운영 결정 (2026-12-22)**: 시연 일정 때문에 이전을 기다리지 않고 TEE 인 새 Privy 앱으로 바꿨다. 옛 앱도 같은 날 지원팀이 TEE 로 이전했다(2026-12-23 공개 설정 `embedded_wallet_config.mode = user-controlled-server-wallets-only` 로 확인). 운영 계정·지갑·signer·정책이 모두 새 앱 것이므로 운영은 새 앱을 유지하고 옛 앱은 쓰지 않는다. Privy 사용자와 지갑은 앱마다 달라서 앱을 다시 바꾸면 기존 계정을 쓸 수 없게 된다.
  - 실행 방식 확인법: `https://auth.privy.io/api/v1/apps/{appId}` 를 `privy-app-id`·`origin` 헤더로 조회해 `embedded_wallet_config.mode` 를 본다. `user-controlled-server-wallets-only` 가 TEE, `legacy-embedded-wallets-only` 가 On-device 다.
  - 새 앱에서 처음 설정할 것: Google 로그인, 허용 도메인, **identity token 발급**(끄면 웹 로그인 뒤 서버의 identity token 확인이 실패한다), Fee sponsorship 에서 Base Sepolia 대납. 대납은 TEE 이전만으로 켜지지 않는다. 그다음 `pnpm spike:privy setup` → `inspect`(5개 검사) → `allow` 로 signer·정책·대납을 확인한다.
- 예산과 자동 중지는 §6.6.

### 5.6 지갑 내보내기와 직접 사용 (FR-WAL-05, D-11)

- 설정 화면에 "지갑 내보내기" 버튼을 두고 Privy React SDK `exportWallet()` 모달을 연다. 우리 서버는 키를 보지 않는다. **확인 (2026-12-23)**: TEE 인 운영 Privy 앱에서 웹 내보내기가 동작함을 사용자가 확인했다.
- 사용자 지갑의 소유자는 사용자이고 정책은 우리 signer 에만 걸려 있으므로, 사용자가 직접 서명하는 트랜잭션은 위임 범위 제한을 받지 않는다 (FR-WAL-05 후단).
- signer 는 소유자가 아니므로 내보내기를 할 수 없다 (Privy "Wallet export is restricted to wallet owners"). 정책에도 `exportPrivateKey` 규칙이 없어 이중으로 막힌다.

### 5.7 signer 해제

- 탈퇴 시에만 해제한다 (§4.4). 사용자가 탈퇴 없이 서버 서명만 끄는 기능은 MVP 범위 밖이다(Could). 끄면 온체인 퀘스트를 할 수 없다.

---

## 6. 퀘스트 실행

### 6.1 퀘스트 정의와 운영 (FR-QST-06, FR-QST-07, FR-OPS-01, FR-PTN-01, UC-06)

퀘스트는 `config/quests.ts` 에 정의하고 `pnpm quests:sync` 가 DB 에 반영한다. 관리 화면은 없다 (FR-OPS-01 허용). 동기화는 감사 로그 `quest.updated` 를 남긴다.

| 필드 | 설명 |
|---|---|
| `id` | 고정 슬러그. `signup`, `mint-badge`, `referral`, `mock-swap` |
| `kind` | `signup` / `onchain` / `referral` |
| `status` | `draft`(준비) / `active`(진행) / `paused`(중지) / `ended`(종료) |
| `startsAt`, `endsAt` | 기간. 범위 밖이면 참여 불가 |
| `rewardPoints` | 1회 완료 보상. **수치는 이 설계서에서 정하지 않는다.** 운영자가 `config/quests.ts` 에서 정한다 (Q-08, 2026-12-21 결정 — §16) |
| `rewardCapPoints` | 총 보상 한도. 예약분 + 지급분이 넘으면 참여 차단 |
| `template` | 온체인 퀘스트의 실행 템플릿 ID (§6.2) |
| `gasBudgetWei` | 퀘스트별 가스 예산 (§6.6) |
| `partner` | 모의 파트너 표시. `mock-swap` 만 `{ name: "Mock Partner DEX", mock: true }` (FR-PTN-01) |
| `title`, `description` | `{ ko, en }`. 에이전트 API 는 영어만 내보낸다 (FR-INT-03) |
| `referral.maxRewardedPerReferrer` | 추천인당 보상 상한 (FR-REF-03) |

MVP 퀘스트 4종 (FR-QST-07):

| id | kind | 완료 조건 |
|---|---|---|
| `signup` | signup | 계정 생성 트랜잭션에서 완료 |
| `mint-badge` | onchain | Badge 컨트랙트 `mint()` 실행이 체인에서 확인됨 |
| `mock-swap` | onchain | MockPartnerDex `demoSwap(amountIn)` 실행이 체인에서 확인됨 |
| `referral` | referral | 추천인의 퀘스트. 피추천인이 가입 외 퀘스트를 처음 완료할 때 건별 보상 (§7.2) |

참여 가능 여부(`joinable`)는 `status=active`, 기간 안, 보상 한도 여유, 온체인이면 가스 예산 여유, 로그인 사용자면 지갑 signer 준비 완료를 모두 만족할 때다. 아닐 때는 `unavailable_reason` 을 `not_started` / `ended` / `paused` / `cap_reached` / `gas_budget_exhausted` / `already_completed` / `wallet_not_ready` 중 하나로 준다.

### 6.2 컨트랙트와 실행 템플릿 (FR-QST-03, NFR-SEC-01)

**컨트랙트** (Base Sepolia, 소유자 없음, 업그레이드 없음):

- `AgentQuestBadge`: ERC-721. `mint()` 는 인자 없이 `msg.sender` 에게 발행하고, 주소당 1개만 허용한다(`require(balanceOf(msg.sender) == 0)`). 이벤트 `BadgeMinted(address indexed to, uint256 tokenId)`.
- `MockPartnerDex`: `demoSwap(uint256 amountIn)` 은 `amountIn ≤ 100e18` 일 때 내부 장부로 모의 토큰 A 를 받아 모의 토큰 B 로 바꾼 것으로 기록하고 `Swap(address indexed user, uint256 amountIn, uint256 amountOut)` 를 낸다. 실제 자산 이동이 없고 value 0 이다.
- 컨트랙트 자체에 주소당 횟수 제한을 둬 우리 서버가 중복 제출해도 배지가 두 번 발행되지 않는다. 보상은 원장의 유일 제약으로 따로 막는다 (§6.4).

**템플릿**: `src/server/chain/templates.ts` 에 코드로 고정한다.

```ts
// Illustrative shape only. The real module lives in src/server/chain/templates.ts.
type TxTemplate = {
  id: 'badge-mint-v1' | 'mock-dex-swap-v1'
  chainId: 84532
  to: Address              // from env, checksummed, validated at boot
  build(ctx: { wallet: Address }): { to: Address; data: Hex; value: '0x0'; chainId: 84532 }
  verify(receipt: TransactionReceipt, ctx: { wallet: Address; userOpHash: Hex }): VerifyResult
}
```

- 실행 함수의 입력은 `(accountId, questId)` 뿐이다. 에이전트 요청 본문은 빈 객체만 허용하고(zod `strict`), 추가 필드가 있으면 `invalid_request` 로 거부한다. 퀘스트 설명 같은 외부 텍스트는 템플릿에 들어가지 않는다.
- `demoSwap` 의 `amountIn` 은 템플릿 상수(예: `1e18`)다. 에이전트가 정할 수 없다.
- Privy 지갑 RPC 를 부르는 코드는 `src/server/chain/executor.ts` 한 파일에만 둔다. ESLint `no-restricted-imports` 로 다른 파일에서 Privy 지갑 클라이언트를 import 하지 못하게 한다 (§11.1 테스트).

### 6.3 참여 상태 기계 (FR-QST-05, NFR-REL-01)

```mermaid
stateDiagram-v2
  [*] --> requested: POST 참여 (보상 예약)
  requested --> submitted: Privy 접수 (transaction_id, user_operation_hash)
  requested --> requested: Privy 장애, 503 + Retry-After (재요청 시 이어서 진행)
  requested --> failed: 정책 거부, 시도 횟수 초과, 24시간 경과
  submitted --> confirmed: 체인 확인 성공, 같은 DB 트랜잭션에서 원장 기록
  submitted --> failed: 내부 호출 실패, execution_reverted, failed
  submitted --> submitted: 아직 미확정 (다음 확인 경로에서 재확인)
  failed --> requested: 재시도 요청 (attempt + 1, 최대 3회)
  confirmed --> [*]
```

| 상태 | API 표기 | 의미 |
|---|---|---|
| `requested` | `requested` | 참여 행 생성, 보상 예약 완료. 아직 Privy 접수 전이거나 접수 결과를 모른다 |
| `submitted` | `submitted` | Privy 가 접수했다. 체인 확정 대기 |
| `confirmed` | `confirmed` | 체인에서 확인됐고 포인트가 지급됐다 (확정과 지급은 한 트랜잭션) |
| `failed` | `failed` | 실행되지 않았거나 실패했다. `failure.retryable` 로 재시도 가능 여부를 준다 |

- 내부 필드 `submit_started_at` 은 Privy 호출 중 함수가 죽은 경우를 가린다. `requested` 인데 이 값이 2분 넘게 지났으면, 다시 제출하기 전에 현재 시도의 `reference_id`(§6.4)로 Privy 거래를 찾는다 (`GET /v1/transactions?reference_id=`, Node SDK 에 없어 fetch 로 부른다). 찾으면 `submitted` 로 옮기고, 없으면 **같은 키와 같은 reference_id 로** 다시 제출한다. Privy 가 먼저 요청을 받았다면 같은 거래가 재생되거나 reference 중복 400 이 오므로 두 번 실행되지 않는다.
- **구현 (P4)**: 리스는 `UPDATE … SET submit_started_at = now WHERE status·attempt 가 같고 (submit_started_at IS NULL OR < now − 2분)` 으로 잡는다. 오래된 사본을 든 호출자도 리스 안에서는 다시 보내지 못한다. 첫 제출이 5xx·타임아웃이면 `503 Retry-After: 120` 으로 답하고 키를 유지한다. 리스가 지난 뒤 조회에서 거래가 없어 같은 키로 다시 보냈는데 또 5xx 면, Privy 가 그 키에 5xx 를 재생하므로 attempt 를 올리고 리스를 비운다(§6.4 (5)). 키 순서는 `id:1, id:1, id:2` 다. 다시 보내거나 찾아서 `submitted` 가 되면 같은 호출 안에서 체인 확인까지 이어서 한다. `requested` 가 24시간 넘으면 `expired` 로 실패 처리한다.
- 실패 사유 코드: `policy_denied`(재시도 불가), `simulation_failed`, `reverted`, `provider_error`, `expired`, `attempts_exhausted`. 메시지는 영어로 준다.
- 실패 시 보상 예약을 해제한다 (`reward_reserved_points -= reward`, 상태 전이 UPDATE 의 WHERE 조건으로 1회만).

### 6.4 멱등성 (FR-QST-04)

| 층 | 장치 |
|---|---|
| API | `participations(subject_id, quest_id)` UNIQUE (signup, onchain 퀘스트). 같은 요청을 다시 보내면 새로 만들지 않고 기존 참여를 돌려준다. `confirmed` 면 그대로 200 (UC-02 예외 "이미 완료한 퀘스트") |
| 동시 요청 | `INSERT … ON CONFLICT DO NOTHING RETURNING` 후 없으면 `SELECT … FOR UPDATE` 로 기존 행을 잠그고 상태에 따라 처리 |
| Idempotency-Key 헤더 | 받되 저장하지 않는다. 연산의 자연 키가 `(계정, 퀘스트)` 라서 키 없이도 재시도가 안전하다. OpenAPI 에 그렇게 적는다 |
| Privy 호출 | `privy-idempotency-key` 와 `reference_id` 를 같은 값 `{participation.id}:{attempt}` 로 쓴다 (최대 38자, 한도 64). P1 실측(U-06): Privy 는 `reference_id` 를 앱 안에서 고유하게 강제한다. 새 키로 같은 값을 보내면 `400 invalid_data` "A transaction with this reference_id already exists for this app" 이다. 그래서 시도마다 값이 달라야 하고, 반대로 이 값이 키 보관 기간과 상관없이 시도당 한 번 실행을 보장한다. 응답별 처리: (1) 접수 → `submitted`. (2) reference 중복 400 → 이미 접수된 것이므로 reference 로 조회해 `submitted`. (3) 같은 키에 다른 본문 400 → 템플릿이 결정적이라 생길 수 없으므로 버그로 보고 `failed(provider_error)` 와 error 로그. (4) 정책 위반·시뮬레이션 revert 400 → `failed`(`policy_denied` / `simulation_failed`). 거부된 요청은 reference 를 차지하지 않는다(P1 확인). (5) 5xx·타임아웃 → `503` 으로 답하고, 리스(§6.3)가 지나면 reference 로 조회해 있으면 `submitted`. 없으면 같은 키로 한 번 다시 보낸다(Privy 에 닿지 않은 요청은 이것으로 끝난다). 그래도 5xx 면 Privy 가 같은 키로 5xx 를 재생하므로(Privy "Idempotency on errors") attempt 를 올려 새 값으로 다시 제출 |
| 체인 | Badge 는 주소당 1개. 중복 제출돼도 배지는 하나다 |
| 원장 | `points_ledger(source_type, source_id)` UNIQUE. 확정 처리가 두 번 돌아도 보상은 한 번 |
| 상태 전이 | `UPDATE … SET status='confirmed' WHERE id=$1 AND status='submitted'` 처럼 이전 상태를 조건으로 건다 |

### 6.5 온체인 확인 방식 (NFR-REL-01)

상주 프로세스 없이 네 경로가 같은 멱등 함수 `reconcileParticipation(id)` 를 부른다.

1. **제출 직후**: 참여 요청 처리 안에서 최대 15초 동안 2초 간격으로 확인한다. Base Sepolia 의 블록 간격이 짧아 대부분 여기서 끝난다. 끝나지 않으면 `202` 와 `poll_after_seconds: 5` 를 돌려준다.
2. **Privy 웹훅**: `transaction.confirmed`, `transaction.failed`, `transaction.execution_reverted` 를 `/api/webhooks/privy` 로 받는다 (Privy API 문서의 웹훅 목록). svix 서명을 검증하고 `event_id` 로 중복을 거른 뒤 `reference_id` 의 `:` 앞부분(participation id)으로 참여를 찾아 reconcile 한다. 뒷부분 attempt 가 현재 attempt 와 다르면 지난 시도의 이벤트이므로 무시한다. 웹훅 본문은 신호로만 쓰고, 판정은 다시 조회한 데이터로 한다.
3. **조회 시 지연 확인**: `GET /participations/{id}`, `GET /me/participations`, 웹 내 정보 화면이 `submitted` 상태이고 마지막 확인 후 5초가 지났으면 응답 전에 reconcile 을 한 번 돈다.
4. **하루 1회 cron**: Vercel Cron (`0 3 * * *` UTC) 이 `/api/cron/reconcile` 을 부른다. `submitted`, 오래된 `requested`, 만료 정리(리플레이·한도 카운터·토큰·세션), Privy 사용자 삭제 큐를 처리한다. 맨 처음 signer quorum 감시를 돌린다(§12.5). 인증은 `Authorization: Bearer ${CRON_SECRET}`. 원하면 GitHub Actions 스케줄로 10분마다 같은 엔드포인트를 부를 수 있다 (선택, 무료).

**판정 절차** (`reconcileParticipation`):

1. Privy `GET /v1/transactions/{transaction_id}` 로 상태와 `transaction_hash` 를 얻는다. 상태 값은 `broadcasted | confirmed | execution_reverted | failed | replaced | pending | provider_error` 다 (Privy 거래 조회 문서).
2. 해시가 있으면 viem 으로 Base Sepolia receipt 를 직접 조회한다. Privy 상태만으로 완료 처리하지 않는다 (K-07).
3. receipt 에서 EntryPoint 의 `UserOperationEvent(userOpHash, sender, paymaster, nonce, success, actualGasCost, actualGasUsed)` 중 우리 `user_operation_hash` 와 같은 것을 찾아 `success == true`, `sender == 사용자 지갑` 을 확인한다. 번들 트랜잭션 자체는 성공해도 이 값이 false 일 수 있다. EntryPoint 는 v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032` 이다 (U-04, P1 확인).
4. 같은 receipt 에서 허용 컨트랙트 주소가 낸 대상 이벤트(`BadgeMinted.to == 지갑` 또는 `Swap.user == 지갑`)를 확인한다. 7702 대납 실행에서 대상 컨트랙트가 보는 `msg.sender` 는 사용자 지갑 EOA 다 (U-03, P1 확인).
5. 확인 블록 수는 `REQUIRED_CONFIRMATIONS` (기본 1, 테스트넷 L2).
6. 성공이면 하나의 DB 트랜잭션에서 `confirmed`, 원장 기록, 보상 예약 → 지급 이동, 가스 비용 누적, 추천 보상 검사(§7.2), 감사 로그를 처리한다.

### 6.6 보상 한도와 가스 예산 (FR-QST-06, FR-OPS-04)

**보상 한도**: 참여 생성 시 원자적으로 예약한다.

```sql
UPDATE quests
   SET reward_reserved_points = reward_reserved_points + $reward
 WHERE id = $quest
   AND status = 'active'
   AND now() >= starts_at AND now() < ends_at
   AND reward_reserved_points + reward_paid_points + $reward <= reward_cap_points
RETURNING id;
```

행이 없으면 `409 quest_cap_reached` 또는 `quest_not_active`. 확정 시 예약을 지급으로 옮기고, 실패 시 예약을 푼다.

**가스 예산**:

- 비용 측정: 확정된 참여마다 `UserOperationEvent.actualGasUsed × 번들 receipt 의 effectiveGasPrice` (wei) 를 `participations.gas_cost_wei` 에 남기고 퀘스트와 전체 합계에 더한다. **P1 실측**: Privy(Alchemy) 대납에서는 `paymaster` 가 0 주소이고 `actualGasCost` 가 항상 0 이라 그대로 쓸 수 없다. 번들 트랜잭션 하나에 여러 UserOperation 이 들어갈 수 있으므로 번들 전체 gasUsed 가 아니라 우리 UserOperation 의 `actualGasUsed` 를 쓴다. Privy 의 `gas_credits_charged` 도 테스트넷에서 "0" 이다 (Privy "Query gas spend", P1 확인).
- 사전 차단: 제출 전에 `spent + (pending_count + 1) × GAS_ESTIMATE_WEI ≤ budget` 을 확인한다(`pending_count` 는 이 퀘스트의 `requested`·`submitted` 수, `+1` 은 이번 실행). 넘으면 `409 gas_budget_exhausted`. `GAS_ESTIMATE_WEI` 가 없으면 `1e13` wei(0.00001 ETH).
- 자동 중지: 확정 처리 후 누적이 예산 이상이면 퀘스트를 `paused`(사유 `gas_budget`)로 바꾸고, 전체 예산(`settings.global_gas_budget_wei`)을 넘으면 모든 온체인 퀘스트를 중지한다. 경고 로그 `[gas] budget exceeded, quest paused` 와 감사 로그를 남긴다.
- 보조 한도: 계정당 하루 스폰서 실행 5회 (§11.2).
- 재개: 운영자가 예산을 올리고 `quests:sync` 로 `active` 로 되돌린다.

### 6.7 UC-02 퀘스트 참여 시퀀스

```mermaid
sequenceDiagram
  autonumber
  participant PA as 개인 에이전트
  participant API as agent-quest API
  participant DB as Postgres
  participant EX as 실행기
  participant PV as Privy (정책 엔진, TEE)
  participant CH as Base Sepolia

  PA->>API: GET /api/v1/quests (Poppy-Session, Bearer)
  API-->>PA: 퀘스트 목록 (joinable, my_status)
  PA->>API: POST /api/v1/quests/mint-badge/participations
  API->>API: 세션 검증, 토큰·scope(quests:execute), 한도
  API->>DB: 참여 생성 또는 기존 반환, 보상 예약
  alt 이미 confirmed
    API-->>PA: 200 기존 결과
  else 새 참여
    API->>EX: execute(participation)
    EX->>PV: 지갑 signer 정책 확인 (캐시 10분)
    EX->>PV: eth_sendTransaction (template tx, sponsor, reference_id, idempotency key)
    PV->>PV: 정책 평가 (chain 84532, to 허용, value 0, mint())
    PV->>CH: 7702 + 페이마스터로 전송
    PV-->>EX: transaction_id, user_operation_hash
    EX->>DB: submitted
    loop 최대 15초
      EX->>PV: GET transaction (hash)
      EX->>CH: receipt 조회, UserOperationEvent, BadgeMinted 확인
    end
    alt 확인됨
      EX->>DB: confirmed + 원장 + 가스 누적 + 추천 검사
      API-->>PA: 200 confirmed, points, tx 링크
    else 미확정
      API-->>PA: 202 submitted, poll_after_seconds
      PA->>API: GET /api/v1/participations/{id}
      API->>EX: 지연 확인 (reconcile)
      API-->>PA: confirmed 또는 submitted
    end
  end
```

예외 흐름 대응 (UC-02):

| 예외 | 처리 |
|---|---|
| 이미 완료 | 200 + 기존 결과 |
| tx 실패·지연 | `failed`(retryable) 또는 `submitted`. 재시도는 같은 POST |
| 퀘스트 종료·한도 소진 | 409 `quest_not_active` / `quest_cap_reached` / `gas_budget_exhausted` |
| 권한 철회된 에이전트 | 401 `invalid_token` |
| Privy·RPC 장애 | 503 + `Retry-After` (NFR-REL-02). 참여는 `requested` 로 남고 재요청 시 이어서 진행 |

---

## 7. 포인트 원장, 추천, 리더보드

### 7.1 포인트 원장 (FR-RWD-01, FR-RWD-02, FR-RWD-04)

- `points_ledger` 는 append-only 다. DB 트리거가 UPDATE, DELETE, TRUNCATE 를 예외로 막는다. 정정은 반대 부호의 `adjustment` 행으로만 한다 (FR-OPS-03).
- 행: `subject_id`, `delta`(정수, 음수 가능), `reason`(`quest_reward` / `referral_reward` / `adjustment`), `source_type`, `source_id`, `note`(운영자 조정 사유), `created_by`(`system` / `operator`), `created_at`.
- 잔액은 `SUM(delta)` 로 계산한다. 규모가 작아 집계 테이블을 두지 않는다.
- 탈퇴해도 행을 바꾸지 않는다. `subject_id` 는 개인정보가 아니다 (§4.4).
- 포인트의 용도는 리더보드뿐이다. API 와 화면에 교환, 래플, 향후 보상 예고 문구를 넣지 않는다 (FR-RWD-04, D-04). 화면 하단 고지: "포인트는 순위 표시용이며 금전 가치가 없습니다".

### 7.2 추천 (FR-REF-01~03, UC-04)

**코드와 프롬프트 (FR-REF-01)**

- 코드: 8자, Crockford Base32 대문자 (혼동 문자 제외), 계정 생성 시 발급, UNIQUE.
- 추천 링크: `https://quest.example/r/{code}` (웹 경로, 쿠키 `aq_ref` 30일 저장 후 가입 시 적용).
  - 구현: 언어 프록시가 `/{lang}/r/{code}` 로 보낸다. 라우트는 형식이 맞는 코드만 쿠키(httpOnly, SameSite=Lax)에 넣고 `303 /{lang}?ref={code}` 로 보낸다.
  - 홈은 코드가 가입할 때 적용된다고 알린다. 코드가 실제로 있는지는 계정을 만들 때 확인한다.
- 프롬프트 (계정 언어별, NFR-MKT-01 준수):
  - ko: `agent-quest(https://quest.example)에 추천 코드 {code} 로 가입해서 테스트넷 퀘스트를 해 줘. 포인트와 리더보드 순위를 받을 수 있어.`
  - en: `Sign me up for agent-quest (https://quest.example) with referral code {code} and do the testnet quests. I get points and a leaderboard rank.` (P3 구현 때 "I can earn" 을 "I get" 으로 바꿨다. 금지어 목록의 "earn money" 와 겹치지 않더라도 "earn" 은 돈벌이로 읽힐 수 있어서다. 사전 문구도 같은 이유로 "earn" 을 쓰지 않는다)
- 금지어 검사 테스트가 사전 파일과 프롬프트 템플릿에 "수입", "수익", "돈", "income", "earn money", "profit", "cash" 가 없는지 확인한다 (§13.3).

**귀속 (FR-REF-02)**

에이전트가 코드를 전달하는 경로가 셋이다.

1. 인가 요청의 확장 파라미터 `referral_code` → 동의 화면에 미리 채워 보여 주고 승인 시 적용.
2. 가입 직후 API `PUT /api/v1/me/referrer` (scope `profile:write`).
3. 웹 추천 링크 쿠키.

"가입 시점에 한 번만" 의 해석: 귀속은 **계정당 1회**이고 한 번 정해지면 바뀌지 않는다. 적용 가능 기간은 계정 생성 후 24시간 안, 그리고 가입 외 퀘스트를 하나도 시작하지 않았을 때까지다 (Q-03 결정, requirements D-16). 일반 Poppy 에이전트는 우리 고유 파라미터를 보내지 않을 수 있어서 2번 경로를 둔다.

검증: 자기 코드 금지(추천인 subject ≠ 피추천인 subject), 탈퇴한 추천인의 코드 거부, 재가입 계정(`accounts.rejoined`)은 피추천인이 될 수 없음(§4.5, `409 referral_not_allowed`), 존재하지 않는 코드는 `404 referral_code_not_found`.

구현 (P5, `src/server/referrals/service.ts`):

- 코드는 대소문자를 구분하지 않고 받아 대문자로 맞춘다. 형식은 `^[0-9A-HJKMNP-TV-Z]{8}$`.
- 경로별 `referrals.source` 는 1번 `consent`, 2번 `api`, 3번 `link` 다.
- 3번은 웹 가입(`/{lang}/login`) 때 쿠키를 적용한다. 동의 화면은 인가 요청에 `referral_code` 가 없으면 쿠키 값을 입력칸에 미리 채운다. 이때는 `consent` 로 기록된다.
- 1·3번에서 코드가 틀리거나 조건이 맞지 않아도 가입은 막지 않고 경고 로그만 남긴다. 2번은 오류를 그대로 돌려준다.
- 탈퇴한 추천인은 계정 행이 없으므로 그 코드는 `404 referral_code_not_found` 가 된다.
- 동시에 두 요청이 오면 `referee_subject_id` UNIQUE 에 `ON CONFLICT DO NOTHING` 을 걸어 한 건만 남긴다. 나머지 요청은 `409` 를 받는다.

**보상 (FR-REF-03, D-10)**

- 조건: 피추천인의 **가입 외 퀘스트 첫 `confirmed`**. 확정 트랜잭션 안에서 검사한다.
- 추천인이 활성(탈퇴 안 함)이고, `referral` 퀘스트가 활성이며 한도 여유가 있고, 추천인의 보상 건수가 `maxRewardedPerReferrer` 미만이면 원장에 `referral_reward` 를 기록하고 `referrals.status = rewarded` 로 바꾼다.
- 조건을 못 채우면 `void` 와 사유를 남긴다. 나중에 다시 주지 않는다.
  - 사유는 `referrer_withdrawn`, `referral_quest_unavailable`(퀘스트 비활성·기간 밖·한도 소진), `referrer_limit_reached` 다.
- 구현: 참여 확정 트랜잭션 안에서 `settleReferral` 을 부른다(`src/server/quests/reconcile.ts`).
  - 보상은 퀘스트 `reward_paid_points` 와 `referrals.status` 를 모두 조건부로 UPDATE 해서 한 번만 준다. 앞의 UPDATE 가 한도를 확인한다.
  - 감사 로그는 `referral.attributed`(source 포함), `referral.rewarded`, `referral.voided`, `points.credited` 다.
- 추천 보상을 한 번이라도 받은 추천인에게는 추천 퀘스트의 "내 상태" 가 `confirmed` 로 보인다.
- 유일 제약: `referrals.referee_subject_id` UNIQUE, 원장 `(source_type='referral', source_id=referral.id)` UNIQUE.

### 7.3 리더보드 (FR-RWD-03)

- 표시 이름: 가입 시 무작위로 만든 핸들 (예: `quester-7F3K`). 이메일, 지갑 주소를 쓰지 않는다 (NFR-PRV-01, Q-04 결정).
- 집계: 익명화되지 않은 subject 의 `SUM(delta)` 상위 100명, 동점은 먼저 도달한 순서.
  - 구현은 SQL 한 번이다(`src/server/points/service.ts`).
  - 합계가 0 보다 큰 subject 만 넣는다.
  - 순위는 `row_number() over (order by points desc, 마지막 원장 시각 asc, 마지막 원장 id asc)` 다.
- 캐시 (P5 변경): Next 캐시를 쓰지 않고 요청마다 집계한다.
  - 원장 기록은 Route Handler·cron·확정 경로에서 일어나는데, `updateTag` 는 Server Action 에서만 쓸 수 있다.
  - `'use cache'` 페이지는 빌드할 때 DB 에 닿는다.
  - 상위 100명을 인덱스 있는 원장에서 집계하는 비용은 작아서 단순한 쪽을 골랐다.
  - 비로그인 API 응답만 `Cache-Control: public, max-age=30` 이고, 토큰이 있으면 `no-store` 다.
- 에이전트 API `GET /api/v1/leaderboard` 는 인증 없이 쓴다.
  - `profile:read` 토큰이 있으면 `me`(핸들·순위·포인트)를 함께 준다. 순위 밖이면 rank 는 `null` 이다.
  - 웹 화면은 `/{lang}/leaderboard` 다.

---

## 8. 웹 화면

### 8.1 페이지 목록

| 경로 | 화면 | 로그인 | 비고 |
|---|---|---|---|
| `/{lang}` | 홈: 서비스 소개, 퀘스트 목록, 에이전트에게 줄 시작 프롬프트 | 불필요 | 데모·테스트넷 고지 (C-05) |
| `/{lang}/quests/{id}` | 퀘스트 상세, 참여 버튼, 내 상태 | 참여 시 필요 | |
| `/{lang}/login` | Privy Google 로그인 | — | 가입이면 위임 동의 포함 |
| `/{lang}/me` | 내 포인트, 참여 이력(상태·tx 링크), 지갑 주소, 지갑 잔고(§18.6), 추천 코드·프롬프트 | 필요 | UC-03 |
| `/{lang}/me/agents` | 연결된 에이전트 목록, 연결 끊기. 코드로 연결한 에이전트는 따로(§18.7.7) | 필요 | FR-ACC-04 |
| `/{lang}/device` | 기기 연결 승인: 코드 입력, 가입, 승인·거부 (§18.7.4) | 화면 안에서 로그인 | FR-INT-14 |
| `/{lang}/me/settings` | 지갑 내보내기, 탈퇴 | 필요 | FR-WAL-05, FR-ACC-05 |
| `/{lang}/leaderboard` | 리더보드 | 불필요 | |
| `/{lang}/r/{code}` | 추천 랜딩 | 불필요 | 코드 쿠키 저장 |
| `/{lang}/oauth/consent` | 에이전트 동의 화면 | 화면 안에서 로그인 | §8.4 |
| `/docs/agents` | 에이전트용 안내 (영어 전용) | 불필요 | FR-INT-03 |

### 8.2 UC-03 확인 항목

`/me` 한 화면에서 포인트 잔액, 참여 이력, 지갑 주소(복사 버튼, Base Sepolia 탐색기 링크), 연결된 에이전트 요약을 보여 준다.

### 8.3 한·영 전환 (FR-WEB-01, FR-WEB-02, D-02)

- 라우팅: Next 가이드(Internationalization)의 하위 경로 방식. 페이지는 `app/[lang]/` 아래에 두고 `lang ∈ {ko, en}` 만 허용한다 (`generateStaticParams` + 그 외 `notFound()`).
- `src/proxy.ts` 는 언어 접두어가 없는 화면 경로(`/`, `/me` 등)만 처리한다. 쿠키 `aq_lang` 이 있으면 그 언어로, 없으면 **`ko`** 로 307 리다이렉트한다. `Accept-Language` 는 보지 않는다 (FR-WEB-02 "처음 방문하면 한국어"). matcher 는 `/api`, `/oauth`, `/poppy`, `/.well-known`, `/docs`, `/_next`, 정적 파일을 제외한다.
- 언어 버튼: 헤더 우측의 `한국어 | English` 버튼. 누르면 Server Action 이 `aq_lang` 쿠키(1년, `SameSite=Lax`)를 쓰고 같은 경로의 다른 언어 URL 로 이동한다. 다음 방문에도 유지된다.
- 사전: `src/i18n/ko.json`, `en.json`. 키 누락은 테스트로 잡는다. `<html lang>` 은 `[lang]` 값.
- 동의 화면도 같은 규칙을 따른다. `/oauth/authorize` 는 쿠키 언어로 `/{lang}/oauth/consent` 에 보낸다.
- 에이전트용 API 와 문서는 영어만 쓴다 (D-02).

### 8.4 동의 화면

가이드(Consent pages)와 규격 §10.8 을 따른다.

- 제목: "{client_name} 이(가) agent-quest 계정에 연결하려고 합니다" (영어: "{client_name} wants to connect to your agent-quest account"). 로그인 전에도 보여 준다.
- 에이전트 로고, **client_id 의 도메인**을 함께 표시한다. 이름은 에이전트가 정한 값이라 도메인이 신뢰 근거다.
- 경고: "방금 {client_name} 에게 직접 요청한 경우에만 계속하세요."
- 연결될 계정: Google 이메일을 화면에만 표시한다 (저장 안 함). 구현은 화면을 그릴 때마다 Privy 에서 사용자를 읽어(`getIdentity`) 표시한다. 웹 세션에는 Privy 사용자 ID 만 있다. 읽기에 실패하면 이메일 줄을 빼고 화면은 그대로 보여 준다.
- scope 목록을 쉬운 말로, `irreversible` 와 `personal_data` 표시를 붙여 보여 준다. 체크박스로 일부만 허용할 수 있다.
- 처음 가입이면 위임 서명 동의(§5.4)와 추천 코드 입력칸(미리 채움 가능)을 보여 준다. P3 는 위임 동의만 넣었고, 추천 코드 입력칸은 귀속 기능과 함께 P5 에 넣는다 (인가 요청의 `referral_code` 는 P3 부터 검증·저장한다).
- 이미 허용했던 scope 는 "이전에 허용함" 표시를 붙이되 목록에서 빼지 않는다 (규격 §10.8).
- 보안 헤더: `Content-Security-Policy: frame-ancestors 'none'`, `Cache-Control: no-store`. 구현은 `next.config.ts` 에서 동의·로그인·내 정보 화면에 `X-Frame-Options: DENY` 와 `Referrer-Policy: no-referrer` 도 붙인다. 동의 URL 에 요청 ID 가 있고 화면이 에이전트 로고(외부 URL)를 불러오므로, Referer 로 요청 ID 가 새지 않게 한다.
- 구현 위치: `src/app/[lang]/oauth/consent/` (화면, Server Action), `src/components/auth/` (Privy·가짜 로그인, 위임 단계). Privy SDK 는 이 화면들에서만 불러온다. 첫 가입이면 브라우저에서 `useSigners().addSigners({ address, signers: [{ signerId, policyIds: [policyId] }] })` 를 부른 뒤 승인 Server Action 을 보내고, 서버가 signer 상태를 다시 확인한다.

### 8.5 브라우저 조작형 에이전트 고려 (FR-INT-08, D-08)

피클처럼 브라우저를 조작하는 에이전트가 웹 화면만으로 같은 흐름을 끝낼 수 있게 한다. Poppy 브라우저 결합(규격 §6)은 MVP 에서 제공하지 않으므로, 이런 에이전트는 일반 방문자로 웹을 쓰고 Google 로그인은 사람이 1회 한다.

설계 규칙:

1. 모든 조작 요소는 시맨틱 HTML(`<button>`, `<a>`, `<form>`)과 보이는 텍스트 라벨을 가진다. 아이콘만 있는 버튼을 쓰지 않는다.
2. 상태는 텍스트로 표시하고 `data-status="confirmed"` 같은 기계 판독 속성을 함께 둔다.
3. URL 만으로 각 화면에 도달할 수 있다. 무한 스크롤, 호버 전용 메뉴, 시간 제한 팝업, CAPTCHA 를 쓰지 않는다.
4. 참여 결과 화면은 5초마다 자동 갱신하고(지연 확인 경로를 탄다), 완료되면 갱신을 멈춘다.
5. 확인이 필요한 작업(탈퇴 등)은 확인 문구 입력 같은 명시적 단계를 둔다. 브라우저 에이전트가 실수로 되돌릴 수 없는 작업을 하지 않게 한다.
6. 검증: Playwright 시나리오를 `getByRole`, `getByText` 셀렉터만으로 작성해 웹 경로의 가입→참여→확인을 끝낸다 (§13.4).

---

## 9. 데이터 모델

### 9.1 ERD

```mermaid
erDiagram
  subjects ||--o| accounts : "has (until withdrawal)"
  subjects ||--o{ points_ledger : owns
  subjects ||--o{ participations : makes
  subjects ||--o{ referrals : "refers / is referred"
  accounts ||--o{ web_sessions : has
  accounts ||--o{ oauth_grants : authorizes
  accounts |o--o{ device_authorizations : approves
  accounts ||--o{ agent_identities : "linked by"
  oauth_grants ||--o{ oauth_refresh_tokens : issues
  oauth_grants ||--o{ oauth_access_tokens : issues
  oauth_authorization_requests ||--o| oauth_codes : yields
  poppy_clients ||--o{ oauth_grants : "client of"
  poppy_clients ||--o{ poppy_sessions : "client of"
  quests ||--o{ participations : "joined in"

  subjects {
    uuid id PK
    text handle UK
    timestamptz created_at
    timestamptz anonymized_at
  }
  accounts {
    uuid id PK
    uuid subject_id FK,UK
    text privy_user_id UK
    text wallet_id UK
    text wallet_address UK
    text signer_state
    timestamptz signer_checked_at
    text referral_code UK
    timestamptz created_at
  }
  points_ledger {
    bigint id PK
    uuid subject_id FK
    int delta
    text reason
    text source_type
    text source_id
    text note
    text created_by
    timestamptz created_at
  }
  quests {
    text id PK
    text kind
    text status
    text pause_reason
    timestamptz starts_at
    timestamptz ends_at
    int reward_points
    int reward_cap_points
    int reward_reserved_points
    int reward_paid_points
    text template_id
    numeric gas_budget_wei
    numeric gas_spent_wei
    jsonb content
  }
  participations {
    uuid id PK
    uuid subject_id FK
    uuid account_id FK
    text quest_id FK
    text status
    int attempt
    text privy_transaction_id
    text user_op_hash
    text tx_hash
    text wallet_address
    numeric gas_cost_wei
    text failure_code
    text requested_via
    text client_id
    timestamptz submit_started_at
    timestamptz last_checked_at
    timestamptz created_at
    timestamptz confirmed_at
  }
  referrals {
    uuid id PK
    uuid referrer_subject_id FK
    uuid referee_subject_id FK,UK
    text status
    text void_reason
    text source
    timestamptz attributed_at
    timestamptz rewarded_at
  }
  oauth_grants {
    uuid id PK
    uuid account_id FK
    text client_id FK
    text kind
    text agent_name
    text_array scopes
    timestamptz created_at
    timestamptz last_used_at
    timestamptz expires_at
    timestamptz revoked_at
    text revoked_reason
  }
  device_authorizations {
    text device_code_hash PK
    text user_code_hash UK
    text agent_name
    text_array scopes
    timestamptz created_at
    timestamptz expires_at
    int interval_sec
    timestamptz last_polled_at
    text decision
    timestamptz decided_at
    uuid account_id FK
    text_array approved_scopes
    int duration_sec
    timestamptz issued_at
  }
  oauth_refresh_tokens {
    text token_hash PK
    uuid grant_id FK
    text parent_hash
    timestamptz expires_at
    timestamptz rotated_at
    timestamptz revoked_at
  }
  oauth_access_tokens {
    text token_hash PK
    uuid grant_id FK
    text client_id
    text_array scopes
    timestamptz expires_at
  }
  oauth_authorization_requests {
    text id PK
    text client_id
    text redirect_uri
    text_array scopes
    text state
    text code_challenge
    text referral_code
    timestamptz expires_at
    timestamptz consumed_at
  }
  oauth_codes {
    text code_hash PK
    text request_id FK
    uuid grant_id FK
    timestamptz expires_at
    timestamptz used_at
  }
  poppy_clients {
    text client_id PK
    text client_name
    text logo_uri
    text domain
    boolean blocked
    timestamptz fetched_at
  }
  poppy_sessions {
    text client_id PK
    text sid PK
    text poppy_user_id
    text agent_id
    uuid account_id FK
    timestamptz created_at
    timestamptz last_seen_at
    timestamptz ended_at
  }
  agent_identities {
    uuid account_id FK
    text client_id
    text poppy_user_id
    text agent_id
    timestamptz first_seen_at
    timestamptz last_seen_at
  }
  web_sessions {
    text id_hash PK
    uuid account_id FK
    timestamptz expires_at
  }
```

ERD 에 없는 보조 테이블: `withdrawn_identities`(다른 테이블과 의도적으로 연결 없음, §4.5), `poppy_replay`, `rate_limit_counters`, `api_usage_hourly`, `audit_events`, `feedback_reports`, `webhook_events`, `privy_cleanup_queue`, `settings`. 정의는 §9.2.

### 9.2 테이블 정의

표기: PK 기본키, FK 외래키, UK 유일, NN NOT NULL.

#### subjects (원장 소유 가명)

| 컬럼 | 타입 | 제약 | 설명 |
|---|---|---|---|
| id | uuid | PK | 가명 ID, 외부 노출 안 함 |
| handle | text | UK, NN | 리더보드 표시 이름 |
| created_at | timestamptz | NN | |
| anonymized_at | timestamptz | | 탈퇴 시각. 값이 있으면 리더보드 제외 |

#### accounts

| 컬럼 | 타입 | 제약 | 설명 |
|---|---|---|---|
| id | uuid | PK | 계정 ID |
| subject_id | uuid | FK subjects, UK, NN | |
| privy_user_id | text | UK, NN | Privy DID. Google 1개 = 1행 (FR-ACC-02) |
| wallet_id | text | UK, NN | Privy 지갑 ID |
| wallet_address | text | UK, NN | EIP-55 |
| rejoined | boolean | NN, 기본 false | 탈퇴한 Google 계정의 재가입 (§4.5) |
| signer_state | text | NN | `active` / `missing` / `policy_mismatch` |
| signer_checked_at | timestamptz | | 정책 확인 캐시 |
| referral_code | text | UK, NN | |
| created_at | timestamptz | NN | |

이메일 컬럼은 없다 (K-10).

#### points_ledger (append-only)

| 컬럼 | 타입 | 제약 | 설명 |
|---|---|---|---|
| id | bigint identity | PK | |
| subject_id | uuid | FK subjects, NN | |
| delta | integer | NN, CHECK ≠ 0 | |
| reason | text | NN, CHECK in (`quest_reward`,`referral_reward`,`adjustment`) | |
| source_type | text | NN | `participation` / `referral` / `operator` |
| source_id | text | NN | 참여 ID, 추천 ID, 조정 ID |
| note | text | | 운영자 조정 사유 (조정이면 NN) |
| created_by | text | NN | `system` / `operator` |
| created_at | timestamptz | NN default now() | |

제약: `UNIQUE (source_type, source_id)`. 트리거 `points_ledger_immutable` 가 UPDATE, DELETE 를 예외로 막고, 문장 수준 트리거가 TRUNCATE 를 막는다.

#### quests

§6.1 의 필드를 그대로 담는다. `content` jsonb 에 `{ title: {ko,en}, description: {ko,en}, partner, referral }` 를 둔다. `CHECK (reward_reserved_points >= 0 AND reward_reserved_points + reward_paid_points <= reward_cap_points)`.

#### participations

| 컬럼 | 타입 | 제약 | 설명 |
|---|---|---|---|
| id | uuid | PK | Privy `reference_id` 는 `{id}:{attempt}` (§6.4) |
| subject_id | uuid | FK subjects, NN | |
| account_id | uuid | FK accounts ON DELETE SET NULL | 탈퇴 시 NULL |
| quest_id | text | FK quests, NN | |
| status | text | NN | `requested` / `submitted` / `confirmed` / `failed` |
| attempt | smallint | NN default 1 | 최대 3 |
| privy_transaction_id | text | UK | |
| user_op_hash | text | | |
| tx_hash | text | | 탈퇴 시 NULL |
| wallet_address | text | | 탈퇴 시 NULL |
| gas_cost_wei | numeric(78,0) | | |
| reward_points | integer | NN | 예약 당시 보상 |
| failure_code | text | | §6.3 |
| requested_via | text | NN | `agent` / `web` |
| client_id | text | | 에이전트 요청이면 client_id |
| submit_started_at, last_checked_at, created_at, submitted_at, confirmed_at, failed_at | timestamptz | | |

제약: `UNIQUE (subject_id, quest_id)`.

#### referrals

| 컬럼 | 타입 | 제약 | 설명 |
|---|---|---|---|
| id | uuid | PK | |
| referrer_subject_id | uuid | FK subjects, NN | |
| referee_subject_id | uuid | FK subjects, UK, NN | 귀속 1회 |
| status | text | NN | `attributed` / `rewarded` / `void` |
| void_reason | text | | `referrer_withdrawn` / `referral_quest_unavailable` / `referrer_limit_reached` |
| source | text | NN | 귀속 경로 `consent` / `api` / `link` (P5 추가) |
| attributed_at | timestamptz | NN | |
| rewarded_at | timestamptz | | |

제약:
- `CHECK (referrer_subject_id <> referee_subject_id)`
- `CHECK ((status = 'void') = (void_reason IS NOT NULL))`
- status·void_reason·source 값 CHECK

마이그레이션 `0006_referrals_withdrawal_ops`.

#### OAuth 테이블

- `oauth_authorization_requests`: §3.3.2 의 검증된 요청. `expires_at = created + 10분`. 동의 처리 시 `consumed_at` 을 조건부 UPDATE 로 1회만 설정.
- `oauth_codes`: `code_hash`(SHA-256), `request_id`, `grant_id`, `client_id`, `redirect_uri`, `code_challenge`, `scopes`, `expires_at`(10분), `used_at`.
- `oauth_grants`: sign-in 1회 = 1행. `revoked_reason ∈ {agent_revoked, user_disconnected, refresh_reuse, code_reuse, account_withdrawn, superseded}`. `kind`, `agent_name`, `expires_at` 은 기기 연결용이다(§18.7.6, 마이그레이션 `0007`).
- `oauth_refresh_tokens`: 회전 사슬(`parent_hash`), `rotated_at` 이 있는 토큰이 다시 오면 grant 폐기.
- `oauth_access_tokens`: 1시간. 검증 시 `grant.revoked_at IS NULL` 을 조인으로 확인.

#### Poppy 테이블

- `poppy_clients`: client metadata 캐시와 차단 플래그. 화면 표시용 이름·로고·도메인.
- `poppy_sessions`: PK `(client_id, sid)`. `last_seen_at` 은 1분에 1번만 갱신한다. 24시간 무활동이면 cron 이 지운다. 탈퇴 시 해당 계정 세션에 `ended_at` 을 채우고 7일 뒤 지운다 (규격 §5.5 "MAY remember the sids of Sessions it ended").
- `agent_identities`: PK `(account_id, client_id, poppy_user_id)`. 탈퇴 시 삭제.
- `poppy_replay`: PK `(kind, client_id, jti)`, `kind ∈ {session, assertion}`, `expires_at`. 세션은 iat + 90초, assertion 은 exp 까지.

#### 보조 테이블

| 테이블 | 주요 컬럼 | 용도 |
|---|---|---|
| `web_sessions` | `id_hash` PK, `account_id`, `expires_at`, `last_seen_at` | 웹 로그인 |
| `rate_limit_counters` | PK `(key, window_start)`, `count` | 고정 창 카운터 (§11.2) |
| `api_usage_hourly` | PK `(bucket, client_id, subject_key, route)`, `ok`, `client_error`, `server_error` | FR-OPS-02. 미인증은 `subject_key='-'`, 서명 검증 전에 끝난 요청은 `client_id='-'`. `subject_key` 는 계정이 아니라 subject id 라서 탈퇴한 뒤에도 의미가 있다. `route` 는 `GET /api/v1/quests/{questId}` 처럼 메서드와 경로 패턴. 마이그레이션 0006 |
| `audit_events` | `id`, `occurred_at`, `event_type`, `subject_id`, `actor_type`, `actor_id`, `target_type`, `target_id`, `metadata` jsonb | NFR-SEC-06, append-only 트리거 |
| `feedback_reports` | `id`, `client_id`, `sid`, `task`, `description`, `created_at` | FR-INT-07 |
| `webhook_events` | `event_id` PK(svix-id), `received_at` | 웹훅 중복 제거. cron 이 7일 지난 행을 지운다 |
| `withdrawn_identities` | `identity_hmac` bytea PK, `key_version` smallint, `withdrawn_on` date | 재가입 보상 차단 (§4.5). FK 없음 |
| `privy_cleanup_queue` | `privy_user_id` PK, `attempts`, `next_attempt_at`, `last_error` | Privy 사용자 삭제 재시도 (§4.4). 마이그레이션 0006 |
| `settings` | `key` PK(CHECK 로 `execution_kill_switch`, `global_gas_budget_wei`, `device_sign_in_disabled` 만), `value` jsonb, `updated_at` | 전체 가스 예산, 긴급 중지 스위치. 운영자는 SQL 로 넣는다: `INSERT INTO settings (key, value) VALUES ('global_gas_budget_wei', '"50000000000000000"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();`. 예산은 JSON 문자열(숫자만)로 넣는다(JSON 숫자도 받는다). 서버는 `value #>> '{}'` 로 텍스트를 읽는다. P5 에서 고친 버그: jsonb 매핑이 JSON 문자열을 JS 숫자로 다시 파싱해서, 2^53 을 넘는 예산을 무시했다. 예시값 0.05 ETH(5e16 wei)도 여기에 해당한다. 스위치를 끄려면 `UPDATE settings SET value = 'false' WHERE key = 'execution_kill_switch'`. 마이그레이션 `0005_quest_execution` |

### 9.3 인덱스 전략

| 테이블 | 인덱스 | 컬럼 | 용도 |
|---|---|---|---|
| participations | `participations_open_idx` (부분) | `(status, last_checked_at)` WHERE status IN ('requested','submitted') | reconcile 대상 조회 |
| participations | `participations_subject_idx` | `(subject_id, created_at DESC)` | 내 참여 이력 |
| participations | `participations_privy_tx_uk` | `privy_transaction_id` UNIQUE | 웹훅 매칭 |
| points_ledger | `ledger_subject_idx` | `(subject_id, created_at DESC)` | 잔액·이력 |
| points_ledger | `ledger_source_uk` | `(source_type, source_id)` UNIQUE | 중복 지급 방지 |
| oauth_access_tokens | `access_expires_idx` | `expires_at` | 만료 정리 |
| oauth_refresh_tokens | `refresh_grant_idx` | `grant_id` | 폐기 연쇄 |
| oauth_grants | `grants_account_client_idx` | `(account_id, client_id)` WHERE revoked_at IS NULL | 연결 목록, 해제 |
| poppy_replay | `replay_expires_idx` | `expires_at` | 만료 정리 |
| poppy_sessions | `sessions_account_idx` | `account_id` | 탈퇴 시 종료 |
| rate_limit_counters | `rl_window_idx` | `window_start` | 정리 |
| audit_events | `audit_subject_idx` | `(subject_id, occurred_at)` | 조사 |
| referrals | `referrals_referrer_idx` | `(referrer_subject_id, status)` | 상한 계산 |

---

## 10. API 명세

### 10.1 공통

#### 10.1.1 기본 정보

| 항목 | 값 |
|---|---|
| 에이전트 API Base URL | `{PUBLIC_ORIGIN}/api/v1` |
| 명세 | `GET /api/v1/openapi.json` (OpenAPI 3.1, 영어) |
| 필수 헤더 (에이전트) | `Poppy-Session`, `Poppy-Version: 1.0`. signed-in 요청은 `Authorization: Bearer <access_token>` |
| 인증 | Poppy Session JWT (신원) + OAuth Bearer 토큰 (계정 권한) |
| 응답 | `application/json; charset=utf-8`, 시각은 RFC 3339 오프셋 포함 |
| 캐시 | 사용자별 응답은 `Cache-Control: no-store`. 공개 목록은 `private, max-age=0` (세션별 `my_status` 포함 가능) |
| CORS | 에이전트 API 는 서버 간 호출이므로 CORS 헤더를 내지 않는다 |
| 토큰 전달 | URL 쿼리로 받은 토큰·Session JWT 는 거부한다 (규격 §5.6) |

OpenAPI 에는 `securitySchemes.poppyOAuth`(type `oauth2`, `authorizationCode` flow, scopes 와 설명은 `auth.scopes` 와 같게)를 두고 각 operation 에 필요한 scope 를 적는다. 규격 §4.7 은 두 곳 모두 설명이 있으면 `auth.scopes` 를 우선한다.

#### 10.1.2 Poppy·OAuth 오류

§3.6 의 표를 따른다.

#### 10.1.3 앱 오류

| error | 상태 | 의미 |
|---|---|---|
| `quest_not_found` | 404 | 없는 퀘스트 |
| `participation_not_found` | 404 | 없거나 다른 계정의 참여 |
| `quest_not_active` | 409 | 준비·중지·종료, 기간 밖 |
| `quest_cap_reached` | 409 | 총 보상 한도 소진 |
| `gas_budget_exhausted` | 409 | 가스 예산 초과로 중지 |
| `wallet_not_ready` | 409 | signer 없음 또는 정책 불일치. 사용자가 웹에서 다시 설정해야 함 |
| `attempts_exhausted` | 409 | 재시도 3회 초과 |
| `referral_not_allowed` | 409 | 귀속 기간 지남, 이미 귀속됨, 자기 코드 |
| `referral_code_not_found` | 404 | 없는 코드 |
| `invalid_request` | 400 | 본문·파라미터 형식 오류 |
| `temporarily_unavailable` | 503 | 지갑 서비스·RPC 장애, `Retry-After` 포함 |
| `rate_limited` | 429 | `Retry-After` 포함 |

본문: `{ "error": "<code>", "error_description": "<English, for developers>" }`.

### 10.2 Poppy·OAuth 엔드포인트

| Method | Path | 인증 | 설명 | 근거 |
|---|---|---|---|---|
| GET | `/.well-known/poppy.json` | 없음 | 발견 문서 | 규격 §3 |
| GET | `/.well-known/oauth-protected-resource` | 없음 | RFC 9728 메타데이터 (P2 까지 404, P3 부터 게시) | 규격 §3.2 |
| GET | `/.well-known/oauth-authorization-server` | 없음 | RFC 8414 메타데이터 | 규격 §3.2 |
| GET | `/oauth/authorize` | 없음 (브라우저) | Direct Sign-In 시작 | 규격 §4.2 |
| POST | `/oauth/token` | private_key_jwt | 코드 교환, 갱신 | 규격 §4.1, §4.4 |
| POST | `/oauth/revoke` | private_key_jwt | refresh token 폐기 | 규격 §4.6 |
| GET | `/poppy/tasks` | Session 헤더 (검증 안 함) | excluded_tasks, feedback | 규격 §9 |
| POST | `/poppy/feedback` | Session 헤더 검증 | 수행 불가 작업 보고 | 규격 §9.3 |

### 10.3 에이전트 API

| Method | Path | scope | 설명 | FR |
|---|---|---|---|---|
| GET | `/quests` | 없음 (토큰 있으면 `quests:read` 로 `my_status` 포함) | 퀘스트 목록 | FR-QST-01, 02 |
| GET | `/quests/{questId}` | 위와 같음 | 퀘스트 상세 | FR-QST-01 |
| POST | `/quests/{questId}/participations` | `quests:execute` | 참여 (멱등) | FR-QST-03, 04 |
| GET | `/participations/{participationId}` | `quests:read` | 참여 결과 | FR-QST-05 |
| GET | `/me/participations` | `quests:read` | 내 참여 목록 (`?status=`, 커서) | FR-QST-02, 05 |
| GET | `/me` | `profile:read` | 지갑 주소, 포인트 잔액, 추천 코드·링크·프롬프트, 추천 적용 여부 | FR-RWD-02, FR-REF-01 |
| GET | `/me/points` | `profile:read` | 원장 이력 (최신순 20건, 커서) | FR-RWD-02 |
| PUT | `/me/referrer` | `profile:write` | 추천 코드 적용 (1회) | FR-REF-02 |
| GET | `/wallet/balances` | `wallet:read` | 지원 체인의 지갑 잔고 (`?chain=`, §18.3) | FR-WAL-06 |
| GET | `/leaderboard` | 없음 | 상위 100 (+ 내 순위) | FR-RWD-03 |
| GET | `/openapi.json` | 없음 | 명세 | FR-INT-03 |
| POST | `/device/code`, `/device/token`, `/device/revoke` | 없음 | Poppy 미지원 에이전트의 연결 (§18.7.2) | FR-INT-14 |

Session 헤더: `/quests`, `/quests/{id}`, `/leaderboard`, `/openapi.json` 은 Session 클레임 없이 동작하므로 헤더가 없어도 응답한다 (규격 §1.1 "An endpoint that uses no Session claims can handle requests without verifying"). 헤더가 있으면 검증하고 실패는 `invalid_session` 으로 알린다. 그 밖의 엔드포인트는 헤더가 없으면 `invalid_session`. 예외는 기기 토큰(`aq_dt_`)이다. 이 토큰은 Session 없이 쓰고, Session 과 함께 오면 거부한다(§18.7.3).

#### 스키마

```jsonc
// Quest
{
  "id": "mint-badge",
  "kind": "onchain",                 // "signup" | "onchain" | "referral"
  "title": "Mint the agent-quest badge",
  "description": "Mint a free badge NFT on Base Sepolia testnet. Gas is paid by the service.",
  "reward_points": 0,                // configured by the operator
  "chain": { "id": 84532, "name": "Base Sepolia" },   // null for off-chain quests
  "status": "active",                // "draft" | "active" | "paused" | "ended"
  "starts_at": "2027-01-05T00:00:00+09:00",
  "ends_at": "2027-03-31T23:59:59+09:00",
  "joinable": true,
  "unavailable_reason": null,        // see §6.1
  "partner": null,                   // { "name": "Mock Partner DEX", "mock": true }
  "my_status": "confirmed"           // present only with quests:read
}

// Participation
{
  "id": "6f1c…",
  "quest_id": "mint-badge",
  "status": "submitted",             // "requested" | "submitted" | "confirmed" | "failed"
  "attempt": 1,
  "reward_points": 0,
  "points_awarded": 0,               // > 0 only when confirmed
  "tx_hash": "0xabc…",               // null until known
  "explorer_url": "https://sepolia.basescan.org/tx/0xabc…",
  "failure": null,                   // { "code": "reverted", "message": "…", "retryable": true }
  "poll_after_seconds": 5,           // present while requested or submitted
  "created_at": "…",
  "updated_at": "…"
}

// Me
{
  "wallet_address": "0x…",
  "chain": { "id": 84532, "name": "Base Sepolia" },
  "points_balance": 0,
  "referral": {
    "code": "K7Q2M9XD",
    "url": "https://quest.example/r/K7Q2M9XD",
    "prompt": "Sign me up for agent-quest (…) with referral code K7Q2M9XD and do the testnet quests. …",
    "referred": false
  }
}

// PointsHistory: quest_id 는 참여한 퀘스트, 추천 보상은 "referral", 운영 조정은 null
{ "entries": [ { "id": "1024", "delta": 0, "reason": "quest_reward", "quest_id": "mint-badge", "created_at": "…" } ],
  "next_cursor": null }

// Leaderboard: me 는 profile:read 토큰이 있을 때만 있다. 순위 밖이면 rank 가 null
{ "entries": [ { "rank": 1, "handle": "quester-7F3K", "points": 0 } ], "me": { "rank": 12, "handle": "quester-2M9X", "points": 0 }, "generated_at": "…" }
```

#### `POST /quests/{questId}/participations`

- 요청 본문: 없음 또는 `{}`. 다른 필드가 있으면 400.
- 응답:
  - `200` + Participation: 이미 `confirmed`, 짧은 대기 안에 확정됨, 또는 재시도할 수 없는 `failed`(예: `policy_denied`. 같은 결과를 돌려주고 다시 보내지 않는다).
  - `202` + Participation: `requested`/`submitted`. `Location: /api/v1/participations/{id}`, 본문에 `poll_after_seconds: 5`.
  - `409`: §10.1.3. 이전 시도가 `failed` 이고 `retryable` 이면 새 시도를 시작한다(같은 참여 ID, `attempt + 1`). 3회를 다 쓰면 `attempts_exhausted`. 긴급 중지 중이면 `quest_not_active`.
  - `429` + `Retry-After`: 계정당 하루 스폰서 실행 5회 초과 (§11.2).
  - `503` + `Retry-After`: Privy·RPC 장애. 제출 응답을 잃었으면 `Retry-After: 120`(리스 2분, §6.3). Privy 가 우리 signer 키를 거부(401·403)해도 503 이고, 그때 quorum 감시를 바로 한 번 돈다(§12.5).
- `signup` 퀘스트에 POST 하면 이미 `confirmed` 인 결과를 돌려준다. `referral` 퀘스트에 POST 하면 `400 invalid_request` 와 `error_description: "Referral rewards are given automatically"` 를 돌려준다.

#### `PUT /me/referrer`

- 요청: `{ "code": "K7Q2M9XD" }`.
  - 본문은 4 KiB 이하의 JSON 객체여야 한다.
  - 다음은 `400 invalid_request` 다 (`src/server/http/json.ts`, §11.5): `code` 외의 필드, 깊이와 상관없는 중복 멤버, 배열, 문자열이 아닌 `code`.
- 응답: `200 { "referred": true }`, `404 referral_code_not_found`, `409 referral_not_allowed`.
  - `409` 의 `error_description` 에 이유가 있다: 이미 적용됨, 24시간 지남, 가입 외 퀘스트 시작, 자기 코드, 재가입 계정.

### 10.4 웹 전용

| Method | Path | 설명 |
|---|---|---|
| POST | `/api/web/session` | Privy 신원 토큰 → 웹 세션 쿠키 |
| DELETE | `/api/web/session` | 로그아웃 |
| Server Action | `joinQuest(questId)` | 웹에서 참여. 내부적으로 에이전트 API 와 같은 서비스 함수 |
| Server Action | `approveConsent(requestId, scopes, referralCode?)` / `declineConsent(requestId)` | 동의 처리 |
| Server Action | `disconnectAgent(clientId)` | UC-05 |
| Server Action | `withdraw(confirmText)` | UC-07 |
| Server Action | `setLanguage(lang, path)` | FR-WEB-01 |

### 10.5 운영 엔드포인트

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| POST | `/api/webhooks/privy` | svix 서명 (`PRIVY_WEBHOOK_SECRET`), 타임스탬프 5분 | 거래 상태 신호. 시크릿이 없으면 404. `reference_id` 는 본문 최상위·`data`·`transaction` 순으로 찾는다. 실제 위치는 본문 최상위다(U-07, 2026-12-23 확인) |
| GET | `/api/cron/reconcile` | `Authorization: Bearer ${CRON_SECRET}` (SHA-256 후 상수 시간 비교) | §6.5 경로 4. 순서: quorum 감시 → 열린 참여 최대 50건 reconcile(마지막 확인이 오래된 순) → 만료 행 정리. 응답 `{ quorum, reconciled, outcomes, cleaned }`. 일정은 `vercel.json` |

---

## 11. 보안 설계

### 11.1 보안 요구사항별 대응과 검증 테스트 (SC-03)

| ID | 대응 | 검증 테스트 (모두 자동, 레벨은 §13.1) |
|---|---|---|
| NFR-SEC-01 임의 트랜잭션 경로 없음 | 실행 입력은 `(accountId, questId)` 뿐, 본문 strict 검증, 템플릿 고정 (§6.2), Privy 지갑 클라이언트 import 는 실행기 한 파일로 제한, 서버에 LLM 없음 | T-01-a 템플릿 레지스트리 테스트: 모든 템플릿의 `to` 가 허용 목록, `value=0x0`, `chainId=84532`. T-01-b 속성 기반 테스트: 임의 JSON 본문·헤더로 POST 해도 실행기에 전달되는 tx 가 템플릿 출력과 바이트 단위로 같거나 400. T-01-c 아키텍처 테스트: ESLint 규칙 위반 파일이 0개 (규칙을 끄면 실패하는지 확인). T-01-d 퀘스트 설명에 주입 문구를 넣어도 tx 가 같다 |
| NFR-SEC-02 Privy Wallet policy 강제 | Privy Wallet policy 기본 거부 + 허용 목록 (§5.3), 정책 owner 분리 (§5.2), signer 정책 연결 서버 확인 (§5.4) | T-02-a (live) 테스트 스크립트가 앱 코드를 거치지 않고 우리 signer 키로 Privy API 를 직접 호출해 허용 밖 주소, value > 0, 다른 체인, 다른 함수, `personal_sign` 을 요청하면 Privy 가 거부한다. 다른 함수는 시뮬레이션이 성공하는 호출(`setApprovalForAll`)로 정책 거부를 보고, revert 하는 호출은 시뮬레이션 거부(`execution reverted`)도 통과로 친다(§5.3). 단 value > 0 은 Privy 가 막지 못하므로(§5.3) forge `test_rejectsValue` 와 배포 후 실연동 revert 확인으로 대신 검증한다. 앱의 템플릿 검사가 없는 상황, 즉 "서버 코드가 틀린 경우" 를 재현한다. T-02-b (live) 원격 정책이 `config/privy-policy.ts` 의 `buildSignerPolicy()` 결과와 같다. T-02-c (live) 앱 시크릿 + signer 키만으로 정책 수정 시도가 거부된다. T-02-d (integration) signer 정책 목록이 다르면 계정 생성과 실행이 거부된다 |
| NFR-SEC-03 비밀값 비보관·교체 | 비밀값은 Vercel 환경변수와 운영자 비밀번호 관리자에만, `.env*` gitignore (시제품 유지), 교체 절차 (§12.5) | T-03-a 저장소 스캔 테스트: PEM 블록, 64자리 hex 개인키, `PRIVY_APP_SECRET` 형태 문자열이 추적 파일에 없다 (테스트 픽스처 디렉토리 제외, 픽스처는 테스트 전용 키임을 이름으로 표시). T-03-b 부팅 시 env 검증: 운영 환경에서 테스트 모드 변수가 있으면 기동 실패. T-03-c 로그 마스킹: `Authorization`, `Poppy-Session`, `Cookie`, 토큰 패턴이 로그에 남지 않는다 |
| NFR-SEC-04 시빌 한도 | §11.2 | T-04-a 각 한도 키별로 한도+1 번째 요청이 429 와 정수 `Retry-After` 를 받는다. T-04-b 서명 검증 전 요청은 client_id 카운터를 올리지 않는다 (가이드: Rate limits). T-04-c 추천인 상한, 퀘스트 보상 한도, 계정당 일일 실행 한도. T-04-d 같은 Google subject 로 탈퇴 후 재가입하면 가입 보상이 없고 추천 귀속이 거부된다. `withdrawn_identities` 스키마에 다른 테이블을 가리키는 컬럼이 없다 |
| NFR-SEC-05 리플레이 방지 | §11.3 | T-05-a 같은 Session JWT 재전송 → `invalid_session` (시제품 테스트를 DB 저장소로 옮김, 두 인스턴스를 흉내 낸 두 검증기에서도 거부). T-05-b assertion jti 재사용 → `invalid_client`. T-05-c 인가 코드 재사용 → `invalid_grant` + grant 폐기. T-05-d 회전된 refresh token 재사용 → grant 폐기. T-05-e 웹훅 event_id 중복 무시, 서명 불일치·오래된 타임스탬프 거부 |
| NFR-SEC-06 감사 로그 | §11.4 | T-06-a 계정 생성, 위임 설정, 에이전트 연결·해제, 퀘스트 실행 접수·확정·실패, 포인트 증감, 탈퇴마다 감사 행이 1개 이상 생긴다. T-06-b `audit_events` UPDATE·DELETE 가 트리거로 막힌다. T-06-c 감사 metadata 스키마에 이메일·Privy ID·Poppy User ID 필드가 없다 (zod 스키마 검사) |

CLAUDE.md 원칙대로, 새 검증 로직마다 로직을 뒤집었을 때 해당 테스트가 실제로 실패하는지 한 번 확인하고 PR 설명에 남긴다.

**검증 테스트 위치 (SC-03, P5 확인 2026-12-21)**: 모두 통과했다. live 는 실제 Privy 를 부르는 수동 실행이고, 나머지는 `pnpm test`, `pnpm test:contracts` 로 돈다.

| ID | 테스트 파일 |
|---|---|
| T-01-a | [test/unit/chain/templates.test.ts](../test/unit/chain/templates.test.ts) |
| T-01-b, T-01-d | [test/integration/participations.test.ts](../test/integration/participations.test.ts) |
| T-01-c | [test/unit/chain/architecture.test.ts](../test/unit/chain/architecture.test.ts) |
| T-02-a·b·c (live) | [test/live/spike/privy-spike.ts](../test/live/spike/privy-spike.ts) (`pnpm spike:privy inspect·deny·guard`, P4 재실행 통과). value > 0 은 `contracts/test` 의 forge `test_rejectsValue` |
| T-02-d | [test/integration/accounts.test.ts](../test/integration/accounts.test.ts), [test/integration/participations.test.ts](../test/integration/participations.test.ts) |
| T-03-a | [test/unit/secrets-scan.test.ts](../test/unit/secrets-scan.test.ts) |
| T-03-b | [test/unit/env.test.ts](../test/unit/env.test.ts) |
| T-03-c | [test/unit/log.test.ts](../test/unit/log.test.ts) |
| T-04-a, T-04-b | [test/integration/poppy/request.test.ts](../test/integration/poppy/request.test.ts) |
| T-04-c | [test/integration/referrals.test.ts](../test/integration/referrals.test.ts) (추천인 상한), [test/integration/participations.test.ts](../test/integration/participations.test.ts) (퀘스트 한도, 일일 실행) |
| T-04-d | [test/integration/withdraw.test.ts](../test/integration/withdraw.test.ts) (탈퇴 후 재가입, 스키마에 FK 없음), [test/integration/referrals.test.ts](../test/integration/referrals.test.ts), [test/e2e/browser-agent.spec.ts](../test/e2e/browser-agent.spec.ts) |
| T-05-a | [test/integration/poppy/request.test.ts](../test/integration/poppy/request.test.ts) |
| T-05-b·c·d | [test/integration/oauth/signin.test.ts](../test/integration/oauth/signin.test.ts) |
| T-05-e | [test/integration/reconcile.test.ts](../test/integration/reconcile.test.ts) |
| T-06-a | [test/integration/accounts.test.ts](../test/integration/accounts.test.ts), [test/integration/participations.test.ts](../test/integration/participations.test.ts), [test/integration/withdraw.test.ts](../test/integration/withdraw.test.ts), [test/integration/referrals.test.ts](../test/integration/referrals.test.ts) (포인트 조정) |
| T-06-b, T-06-c | [test/integration/accounts.test.ts](../test/integration/accounts.test.ts) |

T-03-a 는 git 이 커밋할 파일(추적 파일과 무시되지 않은 새 파일)에서 아래를 찾는다. 찾으면 파일과 종류만 보여 주고 값은 출력하지 않는다.
- PEM 개인키, P-256 PKCS#8 base64, Privy 앱 시크릿 형태, 64자리 hex
- `.env.local` 이 있으면 그 안의 비밀값

`contracts/broadcast/` 의 거래·블록 해시와 `test/fixtures/` 는 64자리 hex 검사에서 뺀다.

### 11.2 시빌·요청 한도 (NFR-SEC-04)

`config/limits.ts` 의 초기값이다. 모든 값은 설정으로 바꿀 수 있다. 고정 창 카운터(`rate_limit_counters`)로 구현한다.

| 대상 | 키 | 초기값 | 초과 시 |
|---|---|---|---|
| 미검증 요청 | 네트워크 (IP) | 120 회/분 | 429 |
| 검증된 에이전트 | client_id | 1,200 회/분 | 429 |
| 에이전트의 사용자 | client_id + Poppy User ID | 120 회/분 | 429 |
| 새 Poppy 세션 | client_id | 300 개/분 | 429 |
| 계정 API 호출 | account | 120 회/분 | 429 |
| 퀘스트 참여 요청 | account | 10 회/시간 | 429 |
| 스폰서 실행 | account | 5 회/일 | 429 `rate_limited` (예산 소진의 409 `gas_budget_exhausted` 와 구분) |
| 잔고 조회 (외부를 부를 때만, §18.4) | account | 30 회/분 | 429. 웹 화면은 "지금 불러올 수 없음" |
| 인가 요청 생성 | IP | 30 회/시간 | 오류 페이지 |
| 기기 연결 시작, 폴링, 틀린 코드, 기기 토큰 요청 | §18.7.7 | §18.7.7 | 429 |
| 토큰 엔드포인트 | client_id | 60 회/분 | 429 |
| 신규 계정 | IP | 3 개/일 | 동의 화면에서 안내 |
| 신규 계정 | client_id | 200 개/일 | `access_denied` 리다이렉트 |
| 신규 계정 | 전체 | 500 개/일 | 가입 일시 중지 안내 |
| feedback | client_id + Poppy User ID | 10 건/일 | 429 |
| 추천 보상 | 추천인 | 10 건 (누적) | 귀속은 하되 `void` |
| 포인트 지급 | 퀘스트 | `reward_cap_points` | 409 |
| 가스 | 퀘스트, 전체 | `gas_budget_wei`, `global_gas_budget_wei` | 자동 중지 |

- IP 는 Vercel 이 넣는 `x-forwarded-for` 의 첫 값을 쓴다. 로컬에서 헤더가 없으면 `unknown` 한 키로 묶는다. 카운터 키에는 IP 원문 대신 SHA-256 앞 16바이트(`ipKey()`)를 쓴다 (§12.1). P2 는 원문을 썼고 P3 에서 고쳤다.
- 신규 계정 한도 세 가지는 P3 구현에서 모두 동의·가입 화면의 안내 문구("요청이 너무 많습니다")로 답한다. client_id 한도를 `access_denied` 리다이렉트로 바꾸는 것은 실제 남용이 보이면 다시 정한다.
- client_id 카운터는 Session JWT 또는 assertion 서명 검증이 끝난 뒤에만 올린다 (가이드: Rate limits).
- 429 응답의 `Retry-After` 는 현재 창이 끝날 때까지 남은 초 (정수, 최소 1).

### 11.3 리플레이 방지 저장소 (NFR-SEC-05)

| 대상 | 저장소 | 보관 기간 |
|---|---|---|
| Session JWT `jti` | `poppy_replay(kind='session')`, `INSERT … ON CONFLICT DO NOTHING` 의 영향 행 수로 판단 | iat + 90초 (60초 창 + 30초 여유) |
| client assertion `jti` | `poppy_replay(kind='assertion')` | assertion `exp` 까지 |
| 인가 코드 | `oauth_codes.used_at` 조건부 UPDATE | 10분 유효, 행은 1일 보관 |
| 인가 요청 | `consumed_at` 조건부 UPDATE | 10분 |
| refresh token | 회전 + 재사용 탐지 | 90일 |
| 웹훅 | `webhook_events.event_id` PK, svix 타임스탬프 5분 | 7일 |
| 웹 폼 | Server Action Origin 검사 + 1회용 동의 요청 ID | — |

인스턴스 간 공유가 필요하므로 메모리 캐시를 쓰지 않는다 (가이드: "share it across every server"). 정리는 cron 과 삽입 시 1% 확률의 기회적 삭제로 한다.

### 11.4 감사 로그 (NFR-SEC-06)

| event_type | actor | target |
|---|---|---|
| `account.created` | user (웹 가입) / agent (에이전트 sign-in 으로 가입, actor_id = client_id) | account(subject) |
| `wallet.signer_added`, `wallet.signer_policy_mismatch`, `wallet.signer_removed` | user / system | wallet(subject) |
| `agent.connected` (grant 생성), `agent.token_revoked`, `agent.disconnected` | agent(client_id) / user / system(코드·refresh 재사용 폐기) | grant (`agent.disconnected` 는 client, metadata 는 폐기한 grant 수) |
| `quest.participation_requested`, `.submitted`, `.confirmed`, `.failed` | agent / user / system | participation |
| `points.credited`, `points.adjusted` | system / operator | ledger entry |
| `referral.attributed`, `.rewarded`, `.voided` | system | referral |
| `quest.updated`, `quest.paused` | operator / system | quest |
| `account.withdrawn` | user | subject |

- `metadata` 는 이벤트별 zod 스키마로 제한한다. 허용 값: ID, 상태, scope 목록, 실패 코드, 퀘스트 ID. 금지: 이메일, Privy user ID, Poppy User ID, 토큰, IP. 구현: `src/server/audit/audit.ts` 의 `AUDIT_METADATA` (strict 객체, 모르는 필드는 저장 전에 오류). `actor_id` 에는 계정 ID 또는 client_id 만 넣는다.
- append-only 트리거. 보관 기간: 1년 (운영 판단, 데모 프로젝트).

### 11.5 그 밖의 보안 통제

- **외부 URL 조회 (SSRF)**: client metadata, jwks 조회는 HTTPS 만, 리다이렉트 불허(client metadata, jwks 모두. P2 에서 jwks 도 불허로 정했다: 따라가면 새 주소가 `jwks_uri` 같은 도메인 검사를 건너뛴다), 응답 100 KB, 타임아웃 5초, 쿠키·자격 증명 미전송. DNS 를 직접 풀어 루프백·사설·링크로컬 주소면 거부하고, 확인한 주소로 연결한다 (규격 §3 "MUST NOT connect to a loopback, private, or link-local address", 가이드: "Check the address you actually connect to"). Node `undici` 의 `connect.lookup` 훅으로 구현한다. 시제품은 호스트 이름만 검사한다 (§14).
- **비밀값과 로그**: 가이드(Handling secrets)의 목록(토큰, Session JWT, assertion, 코드, 개인키)을 로그·오류 보고에 남기지 않는다. 로거가 헤더와 알려진 필드를 마스킹한다.
- **보안 헤더**: 전 화면 `Content-Security-Policy`(Privy 문서의 CSP 가이드 반영), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`. 동의·로그인·설정 화면은 `frame-ancestors 'none'`.
- **입력 검증**: 모든 Route Handler 와 Server Action 의 입력은 zod 로 검증한다. JSON 의 중복 멤버는 거부한다 (가이드: Transport and JSON).
- **테스트 모드 격리**: `AUTH_PROVIDER=fake`, `WALLET_PROVIDER=fake`, `POPPY_TEST_CLIENT_OVERRIDES` 는 `NODE_ENV=production` 또는 `VERCEL_ENV=production` 이면 기동을 실패시킨다.
- **에이전트 허용 정책**: 기본은 모든 client_id 를 받고 한도로 제한한다(가이드: Guest access). `poppy_clients.blocked` 로 차단한다. 허용 목록 모드는 두지 않는다 (Q-05 결정).

---

## 12. 개인정보, 신뢰성, 운영

### 12.1 개인정보 (NFR-PRV-01, NFR-PRV-02)

| 데이터 | 저장 위치 | 목적 | 탈퇴 시 |
|---|---|---|---|
| Google 이메일 | **우리 DB 에 저장하지 않음.** Privy 가 보관 | 동의 화면·설정 화면에 "연결된 계정" 으로 표시 (신원 토큰에서 그때만 읽음) | Privy 사용자 삭제 (Q-01) |
| Google subject 의 HMAC | `withdrawn_identities` (탈퇴 시에만 생성) | 재가입 보상 차단 (§4.5) | 탈퇴 때 생성. subject·원장과 연결 없음. 서비스 종료 시 삭제 |
| Privy user ID | `accounts` | 로그인 식별, 1인 1계정 | 행 삭제 |
| 지갑 주소, 지갑 ID | `accounts`, 참여 행 | 실행, 표시 | 행 삭제, 참여 행에서 NULL |
| tx 해시 | 참여 행 | 결과 링크 | NULL (온체인 기록 자체는 공개·불변) |
| Poppy User ID, Agent ID | `poppy_sessions`, `agent_identities` | 규격 §5.3 세션 식별, FR-ACC-03 | 세션 종료, 행 삭제 |
| 에이전트 client_id | grant, 세션, 사용량 | 신원, 한도 | grant 행은 계정과 함께 삭제 |
| IP | 한도 카운터 키 (원문 대신 SHA-256 앞 16바이트) | 시빌 방어 | 창이 끝나면 삭제 |
| 리더보드 핸들 | `subjects` | 순위 표시 | 리더보드에서 제외 |

NFR-PRV-02: Poppy User ID 는 어떤 API 응답, 화면, 로그, 감사 로그에도 내보내지 않는다. 이메일과 같은 행·같은 로그 줄에 두지 않는다. 운영 리포트는 client_id 와 가명 subject 단위로만 집계한다.

### 12.2 신뢰성 (NFR-REL-01, NFR-REL-02)

- 상태 저장: 참여 상태는 DB 에만 있다. 함수가 어느 단계에서 죽어도 §6.5 의 네 경로 중 하나가 이어받는다.
- 장애 응답: Privy API 가 5xx·타임아웃(10초)이거나 RPC 가 응답하지 않으면 `503 temporarily_unavailable` + `Retry-After: 10`. 실행 여부를 모르는 상태(Privy 호출 타임아웃)에서는 실패로 답하지 않는다. Operations 확장의 "while the Company doesn't know whether it took effect … MUST NOT respond as if it failed" 원칙을 우리 API 에도 적용한다 (Ops §7).
- RPC: 기본 `https://sepolia.base.org`, 환경변수로 Alchemy 등 무료 키를 넣을 수 있다. 실패 시 보조 RPC 로 한 번 재시도한다.
- 긴급 중지: `settings.execution_kill_switch = true` 면 모든 온체인 실행이 `quest_not_active` 로 거부된다.

### 12.3 운영 (FR-OPS-01~04, NFR-OPS-02, SC-04)

| 작업 | 수단 |
|---|---|
| 퀘스트 등록·수정·중지 (FR-OPS-01, UC-06) | `config/quests.ts` 수정 → `pnpm quests:sync` (로컬에서 운영 DB 로). diff 를 보여 주고 확인 후 반영 |
| 요청량·실패율 (FR-OPS-02) | 요청마다 `after()` 로 `api_usage_hourly` 를 upsert. `pnpm ops:report --since 24h` 가 client_id 별·subject 별 요청 수와 4xx/5xx 비율을 표로 출력 |
| 포인트 조정 (FR-OPS-03) | `pnpm points:adjust --subject <id> --delta -10 --reason "duplicate reward"` → 원장 `adjustment` 행 + 감사 로그 |
| 가스 (FR-OPS-04) | `pnpm ops:report` 에 퀘스트별·전체 누적 가스와 예산 대비 비율. 초과 시 자동 중지 (§6.6) |
| 추천 지표 (SC-04) | `pnpm ops:report` 에 추천 귀속·보상 건수 |
| 정책 점검 | `pnpm privy:check` 가 원격 정책·signer 구성을 파일과 비교. 지금은 `pnpm spike:privy inspect` 가 같은 비교를 하고, 별도 스크립트는 만들지 않았다 |

구현 (P5): `scripts/ops/*.ts` 는 얇은 CLI 이고, 로직은 `src/server/ops/{questSync,report,points,usage}.ts` 에 있어서 레벨 1 테스트를 받는다.

공통:
- `.env.local` 의 `DATABASE_URL_UNPOOLED` 로 붙는다. 없으면 `DATABASE_URL` 을 쓴다.
- 연결 문자열은 출력하지 않고 호스트 이름만 보여 준다.
- WARP 환경에서는 `NODE_EXTRA_CA_CERTS` 를 먼저 설정한다.

`pnpm quests:sync [--dry-run] [--yes] [--operator NAME]`
- 바뀐 필드를 `DB 값 -> 설정 값` 으로 보여 주고, 확인을 받은 뒤 한 트랜잭션에서 반영한다.
- 새로 생기거나 바뀐 퀘스트마다 감사 `quest.updated`(actor `operator`)를 남긴다.
- 서비스가 가스 예산으로 멈춘 퀘스트는 `paused (gas_budget_exhausted)` 로 보여서 차이로 잡히고, 반영하면 재개된다.
- 카운터(예약·지급·가스 누적)는 건드리지 않는다. 설정에 없는 DB 퀘스트는 알리기만 한다.

`pnpm ops:report [--since 24h] [--limit 20]`
- client_id 별·subject 별 요청 수와 4xx/5xx 비율.
- 온체인 퀘스트별 가스 누적·예산·비율, 전체 예산 대비 비율.
- 기간 안에 귀속된 추천의 귀속·보상·무효(사유별) 건수.

`pnpm points:adjust --subject <uuid> --delta <int> --reason "<text>" [--operator NAME] [--yes]`
- `--delta -10` 처럼 음수를 그대로 쓸 수 있다.
- delta 는 0 이 아닌 ±100,000 이내 정수, 사유는 1~200자다. 탈퇴한 subject 는 거부한다.
- 원장 `adjustment` 행(`source_type=operator`, `created_by=operator`, `note`=사유)과 감사 `points.adjusted` 를 남긴다.

요청 기록
- `/api/v1/*` 라우트를 `withUsage` 로 감싸서, 응답 뒤(`after()`)에 1건씩 upsert 한다.
- 호출자는 Poppy 요청 검증이 끝날 때 기록해 둔다(`src/server/ops/caller.ts`).
- 기록에 실패해도 요청은 실패시키지 않고 경고 로그만 남긴다.

로그 (NFR-OPS-02): 영어, `[subsystem]` 태그, 구조화 필드. 예:

```
[poppy] session rejected {"reason":"jti reused","client":"https://agent.example/agent.json"}
[oauth] token issued {"grant":"…","scopes":"quests:read quests:execute"}
[quests] participation confirmed {"participation":"…","quest":"mint-badge","gasCostWei":"…"}
[gas] budget exceeded, quest paused {"quest":"mock-swap"}
[privy] request failed, will retry {"status":503}
```

### 12.4 환경변수

| 이름 | 비밀 | 설명 |
|---|---|---|
| `PUBLIC_ORIGIN` | 아니오 | 공개 origin = issuer = 회사 식별자 |
| `DATABASE_URL` | 예 | Neon pooled 연결 |
| `DATABASE_URL_UNPOOLED` | 예 | 마이그레이션용 직접 연결 (로컬에서만) |
| `NEXT_PUBLIC_PRIVY_APP_ID` | 아니오 | 클라이언트 SDK |
| `PRIVY_APP_ID` | 아니오 | 서버 SDK, 신원 토큰 aud 확인 |
| `PRIVY_APP_SECRET` | 예 | 서버 SDK |
| `PRIVY_SIGNER_ID` | 아니오 | 서버 signer key quorum ID |
| `PRIVY_AUTHORIZATION_PRIVATE_KEY` | 예 | signer 의 P-256 개인키 |
| `PRIVY_SIGNER_ROTATION_PUBLIC_KEY` | 아니오 | 키 교체 겹침 구간에만 넣는 새 공개키. quorum 감시의 허용 집합에 더한다 (§12.5) |
| `PRIVY_POLICY_ID` | 아니오 | signer 정책 ID |
| `PRIVY_WEBHOOK_SECRET` | 예 | svix 서명 검증 |
| `CHAIN_ID` | 아니오 | `84532` 고정 (다른 값이면 기동 실패) |
| `RPC_URL`, `RPC_URL_FALLBACK` | 키가 있으면 예 | Base Sepolia RPC |
| `BADGE_CONTRACT_ADDRESS`, `MOCK_DEX_CONTRACT_ADDRESS` | 아니오 | 허용 컨트랙트. Base Sepolia 배포 주소는 §15 P1 진행 상황 |
| `ENTRYPOINT_ADDRESS` | 아니오 | UserOperationEvent 확인. Base Sepolia 대납은 v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032` (U-04) |
| `GAS_ESTIMATE_WEI` | 아니오 | 사전 차단용 1회 추정치 |
| `CRON_SECRET` | 예 | cron 엔드포인트 인증 |
| `IDENTITY_HMAC_KEYS` | 예 | 재가입 확인용 HMAC 키 목록 `버전:base64키,…` (§4.5) |
| `LOG_LEVEL` | 아니오 | |
| 테스트 전용: `AUTH_PROVIDER`, `WALLET_PROVIDER`, `POPPY_TEST_CLIENT_OVERRIDES`, `ANVIL_RPC_URL` | — | 운영 환경에서 있으면 기동 실패 |
| 로컬 전용 (Vercel 에 넣지 않음): `DEPLOYER_PRIVATE_KEY`, `POLICY_ADMIN_PRIVATE_KEY`, `FAKE_AGENT_PRIVATE_JWK` | 예 | 컨트랙트 배포, 정책 수정, 가짜 에이전트 |

`src/server/config/env.ts` 가 기동 시 zod 로 전부 검증한다. `.env.example` 에는 이름과 설명만 둔다.

### 12.5 비밀값 교체 절차 (NFR-SEC-03)

| 비밀값 | 평시 교체 | 노출 의심 시 |
|---|---|---|
| signer authorization key | 새 P-256 키 생성 → 기존 키로 서명해 key quorum `public_keys` 를 [기존, 새] 로 변경 → Vercel env 교체·재배포 → 새 키로 서명해 [새] 로 변경 (`scripts/rotate-signer-key.ts`). quorum ID 가 같으므로 지갑의 signer 를 다시 추가할 필요가 없다. **P1 확인 (U-17)**: 두 키가 함께 있는 동안 어느 키로도 대납 실행이 확정되므로 무중단이다. [새] 로 바꾼 직후 기존 키는 401 이고, 지갑의 `additional_signers` 는 그대로다. 새 키는 quorum 을 바꾸기 전에 비밀 저장소에 먼저 넣는다 | 기존 키로 서명해 [새] 로 한 번에 변경(P1 확인: 유출된 키가 자기 자신을 빼는 요청이 통한다), 긴급 중지 스위치 ON, 감사 로그·Privy 거래 목록 점검. 정책이 범위를 제한하므로 피해는 허용 컨트랙트 호출(value 0)로 한정된다. 단 아래 "quorum 탈취 위험" 참고 |
| `PRIVY_APP_SECRET` | Privy 대시보드는 앱 시크릿을 여러 개 둘 수 있다. 새 시크릿 추가 → env 교체·재배포 → 기존 시크릿 삭제 순서로 바꾼다 (`pnpm spike:privy secret-check`). **P1 확인 (U-17)**: 겹침 구간에는 두 시크릿이 모두 유효하므로 무중단이다. 대시보드에서 지운 시크릿은 바로 `401 Invalid app ID or app secret.` 이 된다 | 새 시크릿 추가 → env 교체·재배포 → 기존 시크릿 즉시 삭제(바로 무효가 된다) + 긴급 중지 |
| 정책 owner key | 오프라인 보관. 교체 시 새 quorum 생성 → 정책 owner 변경 | 정책 수정 이력 확인 후 owner 변경 |
| `PRIVY_WEBHOOK_SECRET` | 대시보드에서 교체 | 같음. 웹훅은 신호일 뿐이라 위조돼도 판정은 재조회로 한다 |
| `DATABASE_URL` | Neon 에서 역할 비밀번호 변경 → env 교체 | 같음 + 접속 로그 확인 |
| `CRON_SECRET` | 무작위 값으로 교체 | 같음 |
| `IDENTITY_HMAC_KEYS` | 새 버전을 목록에 추가. 이전 키는 지우지 않는다 (원문이 없어 다시 해시할 수 없음) | 새 버전 추가. 노출된 키와 DB 가 함께 있으면 특정 Google 계정의 탈퇴 여부를 대조할 수 있다는 점을 감수한다 |
| 배포자 키 | 로컬만. 컨트랙트에 소유자가 없어 노출돼도 영향은 테스트넷 ETH 뿐 | 새 키로 교체 |

**quorum 탈취 위험과 감시 (P1 발견, 2026-12-20 결정 Q-13)**: key quorum 수정에는 quorum 구성원 키의 서명만 필요하다. 앱 시크릿만으로, 다른 키로, 정책 owner 키로 수정하는 시도는 모두 401 로 거부됐다. 그래서 threshold 1 인 signer quorum 은 signer 키 하나가 quorum 전체를 통제한다. signer 키가 유출되면 공격자는 정책 범위 안의 실행을 넘어 quorum 의 키를 자기 키로 바꿀 수 있다. 그러면 운영자는 모든 지갑의 signer 를 잃고, 사용자 서명 없이는 되찾을 수 없다. 자산 피해는 정책이 막지만 서비스 전체가 멈춘다.

탈취를 막을 수단은 Privy 에 없으므로 빨리 알아채는 쪽을 택한다 (`src/server/wallet/quorum-watch.ts`, P4).
- **cron 감시**: `/api/cron/reconcile` 이 매 회 맨 먼저 `keyQuorums().get(PRIVY_SIGNER_ID)` 를 읽는다. 허용 집합은 `PRIVY_AUTHORIZATION_PRIVATE_KEY` 에서 계산한 공개키와 `PRIVY_SIGNER_ROTATION_PUBLIC_KEY`(선택, 공개키라 비밀값 아님)다. 다음 중 하나면 이상으로 본다: 우리 현재 공개키가 quorum 에 없다, 허용 집합 밖의 키가 있다, `key_quorum_ids`·`user_ids` 가 비어 있지 않다, threshold 가 1 이 아니다. quorum 조회 자체가 실패하면 이상으로 보지 않고 경고 로그만 남긴다 (Privy 장애로 서비스를 멈추지 않기 위해).
- **실행 중 신호**: 실행기가 우리 signer 키로 보낸 요청에 Privy 가 401 을 돌려주면 quorum 에서 키가 빠졌다는 뜻이다. 그 자리에서 같은 감시 함수를 돌린다.
- **이상 시 동작**: `settings.execution_kill_switch = true` 로 바꾸고 `[security] signer quorum mismatch` 를 error 로그로 남긴다. 공개키 목록 자체는 로그에 남기되 개인키는 다루지 않는다. 스위치는 자동으로 다시 켜지지 않는다. 운영자가 원인을 확인하고 끈다.
- **교체 절차와의 관계**: 평시 교체의 겹침 구간에서 quorum 은 [기존, 새] 다. 그래서 교체 전에 새 공개키를 `PRIVY_SIGNER_ROTATION_PUBLIC_KEY` 로 넣고 재배포한다. 교체가 끝나면 이 변수를 지운다. 남아 있어도 quorum 에 없는 키라 무해하다. 즉시 교체(유출 의심)는 긴급 중지를 먼저 켜므로 충돌하지 않는다.
- 감지 지연은 cron 주기(기본 하루 1회, GitHub Actions 10분 스케줄을 켜면 10분)와 실행 중 401 중 빠른 쪽이다.
- 기각한 대안: 오프라인 복구 키를 quorum 에 함께 넣는다(threshold 1). 공격자가 그 키부터 빼면 소용이 없다.

### 12.6 비용 (NFR-OPS-01)

| 항목 | 플랜 | 비고 |
|---|---|---|
| Vercel | Hobby (무료, 비상업 개인 용도) | C-05 학습·데모 목적과 맞다 |
| Neon | Free | 한도 미확인 (U-12) |
| Privy | 무료 단계 | signer·정책·Base Sepolia 대납은 동작 확인(2026-12-22). MAU·웹훅 범위 미확인 (U-05). 테스트넷 가스 대납 크레딧 과금은 "0" (Privy 문서, 실측 크레딧 $0) |
| RPC | 공개 RPC 또는 Alchemy 무료 | |
| 도메인 | 선택 | `*.vercel.app` 로도 HTTPS 충족 |
| 테스트넷 ETH | faucet | 컨트랙트 배포에만 필요 |

---

## 13. 테스트 전략

### 13.1 테스트 레벨

| 레벨 | 도구 | 대상 | 외부 의존 | 실행 |
|---|---|---|---|---|
| 단위 | vitest | 세션 검증, assertion 검증, PKCE, scope, 템플릿, 상태 전이, 한도 계산, i18n 키 | 없음 | `pnpm test` (셀프체크) |
| 통합 | vitest + PGlite | 서비스 함수 + DB 트리거·제약, OAuth 전 과정, 참여·원장·추천, 탈퇴 | Fake IdentityProvider, Fake WalletService, (선택) Anvil | `pnpm test` |
| E2E | Playwright + `next dev` + 가짜 에이전트 CLI | UC-01~07 브라우저 흐름, FR-INT-08 | Fake Identity/Wallet + Anvil | `pnpm test:e2e` |
| 실연동 | vitest (`test/live`) | Privy Wallet policy 거부, 스폰서 실행, 웹훅, signer 구성, Base Sepolia 확인 | Privy, Base Sepolia | `pnpm test:live` (수동, 비용·한도 고려) |

### 13.2 가짜 에이전트 (SC-02)

`test/fake-agent/` 는 규격의 에이전트 측 동작을 구현한 라이브러리와 CLI 다.

- **키**: ES256 루트 키 1개(jwks 게시), PS384 루트 키 1개(대체 알고리즘 검증용), User ID 마다 delegated key. `pnpm fake-agent:keys` 가 키를 만들고 공개 jwks 와 개인 JWK 를 출력한다. 개인 JWK 는 `FAKE_AGENT_PRIVATE_JWK` (로컬 `.env.fake-agent`, GitHub Actions secret) 에만 둔다.
- **동작**: discovery 확인(도메인, issuer, `protected_resources`) → PKCE 생성 → authorize URL 생성 → 루프백 리다이렉트 수신(`http://127.0.0.1:{port}/callback`, 규격 §4.1 이 허용하는 루프백 redirect URI) → `iss` 검사 → 토큰 교환(client assertion, aud = issuer) → 요청마다 Session JWT 생성(`htm`, `htu`, `ath`, 새 `jti`) → API 호출 → 폐기.
- **client metadata 호스팅** 세 레벨:

| 레벨 | client_id | 호스팅 | 사람 개입 |
|---|---|---|---|
| 1 통합 | `https://fake-agent.test/agent.json` | 실제 호스팅 없음. 검증기에 `fetchJson` 을 주입해 메모리에서 응답 (시제품 테스트 방식) | 없음 |
| 2 로컬 E2E | 같음 | `POPPY_TEST_CLIENT_OVERRIDES` 가 위 URL 을 실행 때 만든 파일(`test/e2e/.state/`, git 제외)로 매핑 (테스트 모드에서만) | 없음 (FakeIdentityProvider 의 "테스트 사용자로 로그인" 버튼을 Playwright 가 누름) |
| 3 공개 실연동 | `https://<운영자 계정>.github.io/aq-fake-agent/agent.json` | GitHub Pages 에 `agent.json`, `jwks.json` 정적 게시 (jwks_uri 같은 도메인) | Google 로그인·동의 1회 (실제 Privy) |

- 레벨 3 은 공개 배포본을 상대로 실제 조회 경로(SSRF 검사, 캐시, Privy, Base Sepolia)를 모두 거친다.
- **레벨 3 은 생략한다 (2026-12-23 결정).** 뮤즈가 운영에서 같은 경로를 거쳤다: 공개 메타데이터·키 조회, 로그인·동의, 퀘스트 `confirmed`, refresh 회전, 토큰 폐기.
  - 뮤즈로 확인하지 못한 것은 폐기한 토큰과 게시하지 않은 키의 거부다. 이 둘은 레벨 1·2 자동 테스트로만 확인했고 운영에서 따로 확인한 기록은 없다.
  - 스크립트는 남겨 둔다. 인증·토큰 코드를 크게 바꾼 뒤 운영을 점검하거나, 뮤즈 연결 오류가 어느 쪽 문제인지 가릴 때 게시하고 실행한다.
- **레벨 2 구성 (P3 구현)**: `pnpm test:e2e` (Playwright, `pnpm test` 와 분리). `test/e2e/server.ts` 가 PGlite 에 마이그레이션과 퀘스트를 넣고 `@electric-sql/pglite-socket` 으로 Postgres 와이어 프로토콜을 열고(이 머신에 Docker·Postgres 가 없어서), 가짜 에이전트 키와 메타데이터 파일을 만든 뒤, `AUTH_PROVIDER=fake`, `WALLET_PROVIDER=fake` 로 `next dev` 를 띄운다. 키는 실행마다 새로 만들고 Playwright 쪽은 `FakeAgent.restore()` 로 같은 에이전트가 된다. 소켓 서버는 쿼리를 직렬화하고 열린 트랜잭션은 그 연결의 쿼리만 받으므로 앱의 연결 풀(Next dev 는 페이지와 라우트 핸들러가 풀을 따로 가진다)을 그대로 쓴다. `pnpm fake-agent:keys` 와 고정 개인 JWK 는 레벨 3 에서 만든다 (아래 레벨 3 구성).
- **레벨 3 구성 (P6 준비, 2026-12-21 구현)**:
  - **`pnpm fake-agent:keys --client-id https://<account>.github.io/aq-fake-agent/agent.json`**
    - ES256 루트 키와 delegated 키를 만든다.
    - 개인 JWK 는 `.env.fake-agent`(git 제외, 권한 0600)에만 쓰고 출력하지 않는다.
    - 공개 파일 `agent.json`·`jwks.json`·`.nojekyll` 은 `test/fake-agent/.pages/`(git 제외)에 쓴다. 이 파일들을 GitHub Pages 에 올린다.
    - 이미 있는 키는 덮어쓰지 않는다. 키를 다시 만들 때는 `--force`, 공개 파일만 다시 쓸 때는 `--public-only` 다.
    - 설계 초안의 PS384 루트 키는 레벨 3 에 두지 않았다. 대체 알고리즘은 레벨 1 (`test/unit/poppy/session.test.ts`)에서 확인한다.
  - **jwks 위치**: `jwks_uri` 는 `agent.json` 옆이다. 그래서 가짜 에이전트의 jwks 주소를 루트 고정 `/jwks.json` 에서 상대 경로로 바꿨다. 서버는 같은 호스트만 요구한다.
  - **흐름은 `test/fake-agent/flow.ts` 한 곳에 있다.**
    - `runSignedOut`:
      - 발견 문서, 인가 서버 메타데이터, OpenAPI
      - 로그인 없는 Session JWT 로 퀘스트 목록. 이때 서버가 게시된 메타데이터와 키를 실제로 가져온다.
      - 게시하지 않은 키로 서명한 요청 → `400 invalid_session`
    - `runSignedIn`:
      - Direct Sign-In → `/me` → 퀘스트 1개 참여
      - 202 면 `Location` 을 폴링해 `confirmed` 까지 기다린다 → 포인트 증가 확인
      - refresh → refresh token 폐기 후 `401 invalid_token`
      - 이미 `confirmed` 인 계정이면 참여를 건너뛴다.
  - **`pnpm fake-agent:live --origin https://<domain> [--signed-out]`**
    - 위 흐름을 공개 배포본에 실행한다.
    - `127.0.0.1:{port}/callback` 에서 콜백을 받고, 거래를 보내기 전에 묻는다(`--yes` 로 생략).
    - 로그인 없는 부분은 TEE 없이도 돌릴 수 있다.
  - **검증**:
    - 같은 흐름 코드를 레벨 2 에서 `test/e2e/live-runner.spec.ts` 로 돌린다.
    - CLI 자체도 레벨 2 스택에 루프백 콜백까지 실제로 돌려 확인했다.
    - 키 파일과 메타데이터는 `test/unit/fake-agent-level3.test.ts` 가 서버의 메타데이터 검사(`AgentKeyResolver`, `matchRedirectUri`)로 확인한다.
- 개발 서버는 실제 시계를 쓰므로 레벨 2 의 퀘스트 시작일은 과거로 둔다.
- **레벨 2 의 체인 (P4 구현)**: 러너가 Anvil 을 Base Sepolia 체인 ID(`--chain-id 84532`)로 띄우고 `forge build` 산출물을 viem 으로 배포한 뒤 `ANVIL_RPC_URL` 과 두 컨트랙트 주소를 `next dev` 에 넘긴다. `forge script --broadcast` 를 쓰지 않는 까닭은 체인 ID 가 84532 라서 커밋된 Base Sepolia 배포 기록(`contracts/broadcast/Deploy.s.sol/84532/`)을 덮어쓰기 때문이다. `AnvilExecutor` 는 가짜 지갑 주소를 impersonate 해 템플릿 거래를 직접 보낸다(대납·UserOperation 없음, `sponsored=false` 라서 receipt 검증은 직접 실행 경로). 배포 주소는 `test/e2e/.state/contracts.json` 에 남겨 스펙이 체인을 직접 읽는다.

### 13.3 그 밖의 자동 검사

- 규격 준수 체크리스트 테스트: 규격 §3.2, §4.1, §4.2, §4.7, §5.2, §5.3 의 MUST 문장을 테스트 이름으로 옮긴다 (예: `rejects client assertion whose aud is the token endpoint URL`).
- 금지어 테스트 (NFR-MKT-01): `src/i18n/*.json`, 추천 프롬프트 템플릿, OpenAPI 설명, `poppy.json` 설명에 금지어가 없다.
- i18n 테스트: ko, en 사전의 키 집합이 같다.
- 마이그레이션 테스트: 빈 PGlite 에 마이그레이션 전체 적용 후 스키마 스냅샷 비교.

### 13.4 성공 기준별 검증

| SC | 검증 방법 | 완료 판정 |
|---|---|---|
| SC-01 | 공개 배포 후 실제 피클 또는 Muse 에게 "agent-quest 가입해서 퀘스트 해줘" 한 줄 지시. 운영자가 관찰 기록(에이전트 경로: Poppy API 인지 브라우저 조작인지, 사람 개입 횟수, 걸린 시간)을 남긴다 | 가입 → 퀘스트 1개 `confirmed` → 포인트 확인, 사람 개입은 로그인·동의 1회. A-01 의 결과도 함께 기록 |
| SC-02 | `test/e2e/agent-flow.spec.ts`: 레벨 2 가짜 에이전트로 발견 → sign-in → 목록 → `mint-badge` 참여 → `confirmed` → `/me` 포인트 확인 → 폐기 후 `invalid_token`. 레벨 3(같은 흐름을 공개 배포본에 수동 실행)은 뮤즈 실사용으로 대체했다(§13.2) | 레벨 2 가 CI 에서 통과. 레벨 3 은 필요할 때만 실행 |
| SC-03 | §11.1 표의 T-01~T-06 테스트가 모두 존재하고 통과. 표의 각 행에서 테스트 파일 경로를 링크 | 표의 모든 행에 통과하는 테스트가 있다 |
| SC-04 | 운영 리포트의 추천 귀속 수. 테스트로는 추천 흐름 E2E (코드 전달 3경로) | 실제 사용자 중 추천 귀속 1명 이상 |

추가 E2E: `test/e2e/browser-agent.spec.ts` 가 역할 기반 셀렉터만으로 웹 가입·참여·확인을 끝낸다 (FR-INT-08).

---

## 14. 시제품(`src/`) 재평가

이번 작업에서는 코드를 고치지 않는다. 아래 분류는 구현 단계의 작업 목록이다.

### 14.1 그대로 쓸 것

| 파일 | 이유 |
|---|---|
| `src/lib/poppy/session.ts` 의 검증 순서와 검사 항목 | 규격 §5.2, §5.3 순서와 일치. delegation alg(ES256, PS384), Session alg(ES256), thumbprint, `exp - iat ≤ 24h`, htu 비교(공개 origin + pathname, 쿼리 제외), iat 창 60초 + 30초 |
| `src/lib/poppy/session.test.ts` 의 테스트 19개 | 가짜 에이전트 키 생성·서명 코드를 `test/fake-agent/` 로 옮겨 재사용 |
| `src/lib/config.ts` 의 `PUBLIC_ORIGIN`, `COMPANY_ID` 계산 | K-02 로 issuer 와 같은 값이 된다 |
| `src/app/.well-known/poppy.json/route.ts` 경로와 캐시 헤더 | |
| `next.config.ts` (`cacheComponents: true`), tsconfig, eslint, vitest 설정, `.gitignore` 의 `.env*` 규칙 | |

### 14.2 고칠 것

| 파일 | 수정 내용 | 근거 |
|---|---|---|
| `src/lib/poppy/errors.ts` | 오류 코드에 `session_ended`, `invalid_token`, `insufficient_scope`, `rate_limited`, `temporarily_unavailable` 추가. 코드별 HTTP 상태 매핑 (현재는 항상 400). `WWW-Authenticate` 생성 | 규격 §7 표, §5.6 |
| `src/lib/poppy/request.ts` | `Poppy-Version` 을 `^\d+\.\d+$` 로 검사 (현재 `"1.foo"` 통과). `Authorization: DPoP` 거부. 토큰 조회와 "같은 client_id 에 발급" 확인. 세션 조회·생성(§3.2 단계 9). 헤더가 필요한 엔드포인트에서 누락 시 거부 | 규격 §3.4, §4.5, §5.3 |
| `src/lib/poppy/session.ts` | `ReplayCache`(메모리) → `ReplayStore` 인터페이스 + Postgres 구현. RSA 키 2048~4096 검사. delegation 검증 캐시(전체 해시 키). 선택: delegated key 단일 User ID 검사 | 가이드: Verifying the Session header, Signing and verifying JWTs; 규격 §5.2 |
| `src/lib/poppy/clientMetadata.ts` | SSRF 검사를 DNS 해석 후 실제 연결 주소 기준으로. 모르는 kid 재조회를 jwks_uri 당 30초 1회로 제한(현재 무제한). 캐시 TTL 을 HTTP 헤더 기반 1분~1시간으로. 최대 크기 100 KB. 레벨 2 테스트용 override 주입 | 규격 §3, 가이드: Rotating keys, Fetching metadata safely |
| `src/lib/poppy/discovery.ts` | P3 에서 `auth`(scopes, scope_hints), `tasks` 추가. 요청 호스트가 `PUBLIC_ORIGIN` 과 다르면 404 | 규격 §3.1, §2.5 |
| `src/app/api/v1/quests/route.ts` | DB 조회, `my_status`, 앱 오류 형식 | FR-QST-01, 02 |
| `src/app/api/v1/openapi.json/route.ts` | 보안 스킴(oauth2 scopes), 모든 엔드포인트, zod 생성 스키마, 오류 응답, Idempotency-Key 설명 | FR-INT-03, 규격 §4.7 |
| `src/app/layout.tsx`, `src/app/page.tsx` | `app/[lang]/` 아래로 이동, 사전 사용, `<html lang>` | FR-WEB-01 |
| 디렉토리 | `src/lib/poppy/*` → `src/server/poppy/*` (`server-only`) | §2.4 |

### 14.3 버릴 것

| 대상 | 이유 |
|---|---|
| `src/lib/quests.ts` 의 정적 퀘스트 배열 | 포인트 수치(100/50/200/50)는 근거 없는 이전 초안 값이다. `available` 플래그도 상태 모델로 대체 (§6.1). `config/quests.ts` + DB 로 바꾼다 |
| `referral` 퀘스트 설명 "when a friend's agent signs up" | FR-REF-03(가입 외 첫 퀘스트 완료)과 충돌 |
| 홈 화면의 영어 전용 목록 마크업 | i18n 화면으로 새로 만든다 |
| `README.md` 의 "엔드포인트 (P1)" 절 | 단계 체계가 바뀌었다. 구현 단계에서 갱신 |

---

## 15. 구현 단계

각 단계는 사용자 지시로 시작하고, 단계 끝에 셀프체크(`pnpm typecheck && pnpm lint && pnpm test`)와 이 문서의 해당 절 갱신을 한다.

| 단계 | 범위 | 완료 조건 | 의존성 | 연결 SC |
|---|---|---|---|---|
| **P1 기반과 외부 검증** | (1) DB: Drizzle 스키마 일부(subjects, accounts, quests, participations, points_ledger + 트리거), PGlite 테스트 기반, env 검증, 로거. (2) 컨트랙트: Badge, MockPartnerDex, forge 테스트, Base Sepolia 배포. (3) **Privy 기술 검증 스크립트** (`test/live/spike`): 정책·owner·key quorum 생성, 테스트 지갑에 signer 추가, 스폰서 실행, 정책 거부 5종, 7702 권한 필요 여부, value·주소 형식, tx 해시·UserOperationEvent 확보, key quorum 키 교체, 재전송 키·reference_id 동작 | U-01~U-04, U-06, U-08, U-17 이 확인 또는 대안 확정(U-07 웹훅은 P6 로 이관). 원장 트리거 테스트 통과. 컨트랙트 주소 확정. 이 문서 §5, §6.5, §16.3 갱신 | 없음. Privy 앱 생성(운영자) | SC-03 일부 (T-02-a 원형) |
| **P2 Poppy signed-out** | §14.2 의 세션 검증 수정 전부, 리플레이·세션·한도 DB 저장소, 오류 모델, 퀘스트 목록 DB 화, OpenAPI 1차, 가짜 에이전트 라이브러리(signed-out), 언어 프록시와 `[lang]` 골격 | 가짜 에이전트가 발견 → 목록까지 자동 테스트 통과. T-04, T-05-a 통과 | P1 DB | SC-02 일부, SC-03 일부 |
| **P3 계정과 인가 서버** | Privy 로그인·웹 세션, 계정 생성·가입 퀘스트, 위임 동의·signer 확인, OAuth 메타데이터·authorize·consent·token·revoke, scope 강제, 연결 목록·해제, `auth` 블록 게시 | 가짜 에이전트 레벨 1·2 sign-in, 토큰 사용, 폐기 후 거부. T-05-b~d, T-02-d, T-06(계정·grant) 통과 | P1 Privy 검증, P2 | SC-02 일부, SC-03 |
| **P4 퀘스트 실행** | 템플릿, 실행기, 상태 기계, 4중 확인 경로(대기, 웹훅, 지연, cron), 보상 한도, 가스 예산·자동 중지, signer quorum 감시(§12.5), 원장 기록, 웹 참여 버튼 | SC-02 레벨 2 전체 흐름 통과(Anvil + Fake Wallet). 실연동 1회 성공. T-01 전부, T-02-a~c 통과 | P1 컨트랙트, P3 | **SC-02**, SC-03 |
| **P5 웹 완성·추천·탈퇴** | 화면 전체(ko/en), 추천 코드·프롬프트·3경로 귀속·보상, 리더보드, 설정(내보내기, 탈퇴), 브라우저 에이전트 E2E, 운영 스크립트(ops:report, points:adjust, quests:sync) | 모든 Must FR 구현. §11.1 의 T-01~T-06 전부 통과 | P4 | **SC-03** |
| **P6 공개 배포와 실사용** | Vercel 배포, env 등록, cron, Privy 웹훅 URL 등록과 실수신 확인(U-07, P1 에서 이관), 가짜 에이전트 레벨 3 게시·실행(생략, §13.2), 피클·Muse 실사용 테스트, 추천 확산 | SC-01 기록 완료, SC-04 1명 이상. 선택: `/poppy/tasks`·feedback(FR-INT-07), skill_index, MCP(FR-INT-09), 브라우저 결합(규격 §6) | P5 | **SC-01, SC-04** |
| **P7 잔고 조회** (완료, 2026-12-24) | §18: 체인 설정, 잔고 API·화면, `wallet:read`. Poppy 미지원 에이전트의 입구(device flow, v0.2.1) | §18.8 | P6 | SC-05 |
| **P8 온체인 조건 퀘스트** (설계, 구현 전) | §19: 조건 설정과 판정, 외부 거래 찾기, 여러 번 완료, 행동 기록 테이블, 달성 방법 표시, 운영 데이터 이전 | §19.10 | P7, A2-02, A2-06 | SC-06 |

FR-INT-07 의 tasks·feedback 은 구현량이 작아 P2 에 앞당겨도 된다. 우선순위가 Could 라서 표에서는 P6 에 두었다.

**P1 진행 상황 (2026-12-20 완료)**

| 항목 | 상태 |
|---|---|
| DB 스키마 5테이블, 원장 append-only 트리거, PGlite 테스트 | 완료 |
| env 검증, 로거 | 완료 |
| 컨트랙트, forge 테스트, Base Sepolia 배포 | 완료. `AgentQuestBadge` `0x0e6F2184519c778FF9B16694532d6b5156ba27ce`, `MockPartnerDex` `0x3c02E38B5D44311fC90c3F9723e8e42482a0cea1` |
| Privy 검증 `pnpm spike:privy setup·inspect·deny·guard` | 완료. U-08 확인, U-02 일부 확인(value 조건 무효로 봤으나 2026-12-24 에 정정, §5.3), T-02-a 원형, T-02-b(원격 정책 = 설정), T-02-c(앱 시크릿·signer 키로 정책 수정 불가, owner 키만 가능) 확인. 실제 컨트랙트가 있으면 Privy 는 정책보다 시뮬레이션을 먼저 돌려 revert 하는 요청(`transferFrom`, 상한 초과 swap, DEX 주소로 mint)을 정책 판단 전에 막는다. 정책의 함수 고정은 시뮬레이션이 성공하는 `setApprovalForAll` 거부로 따로 확인했다 |
| Privy 검증 `allow` (대납 실행, receipt, U-01·U-03·U-04) | 완료. 대납 mint 1건, swap 2건 확정. U-01·U-03·U-04 확인, U-02 나머지 확인(value 생략 허용, 소문자 `to` 는 Privy 가 체크섬으로 정규화해 허용). 가스 비용 측정 방식 변경(§6.6) |
| key quorum 교체 `pnpm spike:privy rotate·rotate-direct` (U-17) | 완료. 평시 교체(겹침 구간 무중단)와 즉시 교체 모두 확인, 지갑 signer 재등록 불필요. quorum 탈취 위험 발견, cron 감시로 대응 결정(§12.5, Q-13) |
| 재전송 키·reference_id `pnpm spike:privy idem·idem-reject` (U-06) | 완료. `reference_id` 가 앱 안에서 고유해 재시도 규칙을 바꿨다(§6.4, §6.3) |
| 웹훅(U-07) | P6 로 이관 (2026-12-20 결정). 공개 URL 이 필요하다. P4 의 웹훅 핸들러는 svix 서명 규격에 맞춰 만들고 서명한 가짜 페이로드로 테스트한다. 실수신 확인 전까지는 대기·지연 확인·cron 세 경로로 운영한다 |
| 앱 시크릿 교체 `pnpm spike:privy secret-check` (U-17 나머지) | 완료. 시크릿 여러 개 지원, 겹침 구간 두 시크릿 모두 유효, 삭제 즉시 401. 개발 앱 시크릿은 이 확인으로 새 값으로 바뀌었다 |

**P2 진행 상황 (2026-12-20 완료)**

| 항목 | 상태 |
|---|---|
| 세션 검증 (§3.2, §14.2) | 완료. `src/server/poppy/{session,agentKeys,request,stores}.ts`. Poppy-Version `^\d+\.\d+$` + major 1, Bearer 외 스킴(DPoP) `invalid_token`, URL 자격 증명 거부, 토큰 client 일치, 세션 조회·생성(같은 sid 에 다른 sub·agent_id 거부, 종료 세션 `session_ended`), 차단 에이전트 거부, PS384 RSA 2048~4096, delegation 캐시(전체 해시 키), 모르는 kid 재조회 jwks_uri 당 30초 1회, 캐시 TTL 1분~1시간. 선택 항목인 "delegated key 단일 User ID 검사" 는 하지 않았다 |
| 외부 URL 조회 (§11.5) | 완료. `safeFetch.ts`: undici `connect.lookup` 으로 해석된 실제 주소를 검사, 리다이렉트 불허(client metadata·jwks 모두), 100 KB, 5초, 자격 증명 미전송. 레벨 2 override(`POPPY_TEST_CLIENT_OVERRIDES`) |
| DB 저장소 | 완료. `poppy_clients`, `poppy_sessions`, `poppy_replay`, `rate_limit_counters` (마이그레이션 `0002_poppy_signed_out`). 리플레이·한도 행은 삽입 시 1% 확률로 정리 (cron 정리는 P4) |
| 요청 한도 (§11.2) | 미검증(IP)·에이전트·에이전트 사용자·새 세션 4종 완료. 계정 단위 한도는 해당 기능 단계에서 붙인다. `x-forwarded-for` 가 없으면 `unknown` 한 키로 묶는다 (Vercel 은 항상 넣는다). 사용자 키는 Poppy User ID 원문 대신 해시를 쓴다 |
| 오류 모델 (§3.6) | 완료. `src/server/http/errors.ts`: 코드별 상태, `WWW-Authenticate`, 정수 `Retry-After`, 예상 밖 오류는 불투명 500 |
| 퀘스트 목록 DB 화 | 완료. `config/quests.ts` → `syncQuests()` (카운터 보존), `GET /api/v1/quests`, `/api/v1/quests/{id}`. `my_status` 는 계정이 생기는 P3 에서. 운영 스크립트 `quests:sync` 는 §15 P5 범위. 4개 퀘스트는 P4 실행기가 준비될 때까지 `draft`(목록 비노출). Q-08 수치는 2026-12-21 반영 |
| OpenAPI 1차 | 완료. zod 레지스트리에서 생성, signed-out 두 경로, 공통 오류, Poppy 헤더 설명. 보안 스킴은 P3 |
| 발견 문서 (§3.1) | 완료. 요청 호스트가 `PUBLIC_ORIGIN` 과 다르면 404. `auth`·`tasks` 는 P3·P6 |
| 가짜 에이전트 (signed-out) | 완료. `test/fake-agent/agent.ts` (ES256·PS384 루트 키, delegation, Session JWT, 발견). `test/integration/agent-flow.test.ts` 가 발견 → OpenAPI → 목록·단건을 자동 검증 |
| 언어 프록시와 `[lang]` 골격 (§8.3) | 완료. `src/proxy.ts` (쿠키 `aq_lang` → 없으면 `ko`, 307), `app/[lang]/` 레이아웃·홈, 언어 전환 Server Action, 사전 ko/en 키 동일성·금지어(NFR-MKT-01) 테스트 |
| 완료 조건 | 가짜 에이전트 발견 → 목록 통과. T-04-a·b, T-05-a 통과. 새 검증 로직 18곳을 뒤집어 모두 테스트 실패 확인 |
| 기타 | env 의 빈 값(`KEY=`)은 미설정으로 본다. `.env.example` 을 복사한 `.env.local` 에 나중 단계 변수가 비어 있어도 기동한다. `next build` 는 `NODE_ENV=production` 이라 `PUBLIC_ORIGIN` 이 https 여야 한다 (T-03-b). 요청마다 달라지는 라우트는 `connection()` 으로 빌드 시 프리렌더를 멈춘다 |

**P3 진행 상황 (2026-12-20 완료, Privy 실로그인 수동 확인은 남음)**

| 항목 | 상태 |
|---|---|
| 데이터 모델 | 완료. 마이그레이션 `0003_accounts_oauth` (`web_sessions`, `oauth_authorization_requests`, `oauth_grants`, `oauth_codes`, `oauth_refresh_tokens`, `oauth_access_tokens`, `agent_identities`, `audit_events`, `withdrawn_identities`), `0004_audit_append_only` (UPDATE·DELETE·TRUNCATE 거부 트리거). 토큰·코드·웹 세션은 SHA-256 해시만 저장 |
| 웹 로그인·세션 (§4.2) | 완료. `POST/DELETE /api/web/session` (Origin 이 `PUBLIC_ORIGIN` 이 아니면 거부, 로그인 CSRF 방지). 신원 토큰 검증은 `@privy-io/node` 의 `verifyIdentityToken`. 테스트용 `FakeIdentityProvider` (`AUTH_PROVIDER=fake`, 운영에서 거부) |
| 계정 생성·가입 퀘스트 (§4.1, §4.5) | 완료. Google subject 는 저장하지 않고 계정 생성 때 Privy 에서 다시 읽어 재가입 HMAC 에만 쓴다. `IDENTITY_HMAC_KEYS` 가 없으면 계정을 만들지 않는다(재가입을 구분할 수 없어서). 가입 보상은 조건부 UPDATE 로 한도를 지킨다 |
| 위임 동의·signer 확인 (§5.4) | 완료. 브라우저 `addSigners` → 서버가 지갑의 `additional_signers` 에서 우리 signer 의 정책이 정확히 `[PRIVY_POLICY_ID]` 인지 확인. 다르면 `wallet_not_ready` + 감사 로그 `wallet.signer_policy_mismatch` (T-02-d). Privy 지갑의 `owner_id` 는 key quorum ID 라서 사용자 ID 와 비교하지 않고, 사용자의 `linked_accounts` 에 있는 embedded 지갑 ID 로 지갑을 찾는다 |
| OAuth 인가 서버 (§3.3) | 완료. `src/server/oauth/`: 메타데이터, authorize(오류 페이지·`iss` 포함 리다이렉트), consent, token(코드 교환·refresh 회전), revoke. 차단 에이전트는 `invalid_client` 로 고침(§3.3.1) |
| scope 강제 (§3.4) | 완료. `src/server/api/scope.ts`. `GET /api/v1/me`(`profile:read`), 퀘스트 목록·단건은 `quests:read` 토큰이면 `my_status` 추가. Session 이 다른 계정의 토큰을 쓰면 `session_ended`, signed-in 요청마다 `agent_identities` upsert, 계정 API 한도 적용 |
| 연결 목록·해제 (§4.3) | 완료. `/{lang}/me/agents` (확인 체크박스 → 해당 에이전트의 grant 전부 폐기, 감사 로그 `agent.disconnected`) |
| 웹 화면 | 동의(§8.4), 로그인·웹 가입(위임 동의 포함), 내 정보(지갑·포인트), 연결된 에이전트. 모두 ko/en, 시맨틱 HTML 과 `data-*` 상태 속성(§8.5). 참여 이력·추천·설정은 P4·P5 |
| `auth` 블록·OpenAPI | 완료. poppy.json `auth.scopes`·`scope_hints`, 두 메타데이터 문서, OpenAPI `securitySchemes.poppyOAuth`(scope 설명은 `auth.scopes` 와 같은 원본)와 `/me` |
| 가짜 에이전트 | 레벨 1·2 완료. PKCE, authorize URL, client assertion(ES256·PS384), 코드 교환, refresh, 폐기, 콜백 `iss`·`state` 검사, 인가 서버 발견(§3.2). 레벨 2 는 §13.2 |
| 완료 조건 | 레벨 1 (`test/integration/oauth/signin.test.ts`): 발견 → sign-in → `/me`·`my_status` → refresh → 폐기 후 `invalid_token`·`invalid_grant`. 레벨 2 (`test/e2e/signin.spec.ts`): 브라우저로 가짜 로그인·위임 동의·연결 → 토큰으로 `/me` → 웹에서 연결 끊기 → 401. T-05-b(assertion jti 재사용), T-05-c(코드 재사용 → grant 폐기), T-05-d(회전된 refresh 재사용 → grant 폐기), T-02-d, T-06-a·b·c 통과. vitest 308개, Playwright 3개 |
| 뒤집기 확인 | 새 검증 로직 38곳을 하나씩 뒤집어 확인. 36곳은 바로 테스트가 실패했다. alg 허용 목록은 `jwtVerify` 의 `algorithms` 가 두 번째 방어선이라 두 곳을 함께 뒤집었을 때 실패했다. 가입 보상 한도의 조건부 UPDATE 는 동시 가입 경쟁용이라 연결 하나인 PGlite 에서 재현되지 않는다. 순차 상황은 `unavailableReason()` 과 DB CHECK 가 막고 테스트로 확인했다 |
| 남은 것 | (1) 실제 Privy 수동 확인: Google 로그인 → 웹 세션 생성까지 확인(2026-12-21). `addSigners`·계정 생성은 Privy 앱의 TEE 이전 대기(§5.5, U-05). 확인 중 고친 것: Google 리다이렉트 뒤 웹 세션을 만들지 않던 문제(로그인 요청 표시를 sessionStorage 로, `src/components/auth/signInIntent.ts`), identity token 거부 사유 `[auth]` 로그. (2) 동의 화면의 추천 코드 입력칸과 `/me` 의 `referral.url`·`referred` 는 P5. (3) 만료 토큰·인가 요청의 cron 정리는 P4 에서 구현했다(`src/server/ops/cron.ts`) |
| 기타 | Next 16 `cacheComponents` 에서 쿠키·시계·DB 를 읽는 화면 컴포넌트는 `<Suspense>` 안에서 `await connection()` 을 먼저 부른다(개발 서버가 프리렌더 중 `Date.now()` 를 막는다). 추천 프롬프트 영어 문구 변경(§7.2), IP 카운터 키 해시(§11.2) |

Privy 실로그인 확인 준비 (운영자): Privy 대시보드에서 로그인 수단은 Google 만, 허용 origin 에 `http://localhost:3000`, embedded 지갑은 로그인 시 생성(클라이언트 설정 `createOnLogin: 'users-without-wallets'`), 신원 토큰(identity token) 발급 켜기. `.env.local` 에 `DATABASE_URL`(Neon 개발 DB, `pnpm db:migrate`), `IDENTITY_HMAC_KEYS`, `PRIVY_SIGNER_ID`, `PRIVY_POLICY_ID`.

로컬 실행 메모: 이 개발 머신은 WARP 가 TLS 를 재서명하므로 Node 에서 Privy·RPC 를 부를 때 `NODE_EXTRA_CA_CERTS="/Library/Application Support/Cloudflare/installed_cert.pem"` 가 필요하다. 설정하지 않으면 SDK 는 "Connection error." 만 낸다. 웹 로그인에서는 identity token 검증용 JWKS 를 받지 못해 `POST /api/web/session` 이 400 이 된다(`[auth] identity token rejected`).


**P4 진행 상황 (2026-12-21 완료)**

| 항목 | 상태 |
|---|---|
| 데이터 모델 | 마이그레이션 `0005_quest_execution`: `settings`(키 CHECK), `webhook_events`, 감사 유형 `security.kill_switch_on`. Neon 운영 브랜치에 적용 완료 (2026-12-21) |
| 템플릿·receipt 검증 (§6.2, §6.5) | 완료. `src/server/chain/{contracts,templates}.ts`. 대납 경로는 EntryPoint v0.7 가 낸 우리 `userOpHash` 의 `UserOperationEvent` 에서 `success`·`sender == 지갑` 을 확인하고 가스는 `actualGasUsed × effectiveGasPrice`. 직접 실행 경로(Anvil)는 receipt `status`·`from`. 둘 다 허용 컨트랙트가 낸 대상 이벤트(`BadgeMinted.to`, `Swap.user`·`amountIn`)를 요구한다 |
| 실행기 (§6.2, NFR-SEC-01) | 완료. `src/server/chain/executor.ts` 가 Privy 지갑 RPC 를 부르는 유일한 파일(`sendTransaction` 대납, 거래 조회, `GET /v1/transactions?reference_id=` 는 fetch). 오류 분류: 접수·reference 중복·정책 거부·시뮬레이션 실패·signer 거부·장애·기타. 레벨 2 용 `anvilExecutor.ts`. ESLint 규칙이 그 밖의 `src/` 에서 지갑 RPC 멤버 접근(괄호 접근 포함)과 `viem/accounts` import 를 막는다 (T-01-c) |
| 상태 기계·멱등 (§6.3, §6.4) | 완료. `src/server/quests/reconcile.ts` (`submitAttempt`, `reconcileParticipation`). 리스·재전송 규칙은 §6.3 구현 메모. 모든 전이는 `status`·`attempt` 조건부 UPDATE 이고, 확정은 상태·원장·예약→지급·가스 누적·감사를 한 트랜잭션에서 한다 |
| 참여 API·웹 (§10.3, §10.4) | 완료. `POST /quests/{id}/participations`, `GET /participations/{id}`, `GET /me/participations`(`?status=`, 커서 20건). 본문은 비었거나 `{}` 만. 웹 `/me` 에 퀘스트 목록과 참여 버튼(Server Action `joinQuestAction`, 결과 문구 `role=status`). OpenAPI `1.0.0-p4` |
| 확인 경로 4개 (§6.5) | 완료. POST 안 15초/2초 대기 → 202, 조회 시 5초 지난 `submitted` 재확인, Privy 웹훅(`/api/webhooks/privy`, svix 검증·중복 제거·지난 attempt 무시), 하루 1회 cron(`/api/cron/reconcile`, `vercel.json` `0 3 * * *`). 웹훅 실수신은 P6(U-07) |
| 한도·예산 (§6.6, §11.2) | 완료. 보상 예약 조건부 UPDATE, 가스 사전 차단 `spent + (pending+1) × 추정치`, 확정 후 퀘스트별·전체 예산 초과 시 자동 중지, 계정당 하루 스폰서 실행 5회, 긴급 중지 스위치, signer 확인 10분 캐시 |
| signer quorum 감시 (§12.5) | 완료. `src/server/wallet/quorum-watch.ts`. 우리 키 누락, 모르는 키, 사용자 멤버, 중첩 quorum, threshold ≠ 1 이면 스위치를 켜고 감사·error 로그. Privy 에 닿지 않으면 바꾸지 않는다. cron 맨 앞과 signer 거부 직후에 돈다 |
| 레벨 1 테스트 | `test/unit/chain/{templates,architecture}.test.ts`, `test/integration/{participations,reconcile}.test.ts`. T-01-a·b·c·d, T-02-d(실행 전), T-04-c(퀘스트 한도·일일 실행), T-05-e 통과. vitest 377개 |
| 레벨 2 (SC-02) | 완료. `test/e2e/agent-flow.spec.ts`: 가짜 에이전트 가입 → 목록 → `mint-badge` 참여가 Anvil 에서 확정(배지 잔액 1) → 재요청은 같은 결과 → `/me` 포인트 200 → 웹 버튼으로 `mock-swap` 확정(350) → 연결 끊기 → 401 `invalid_token`. Playwright 4개 통과 |
| 뒤집기 확인 | 새 검증 로직 29곳을 하나씩 뒤집어 모두 테스트 실패 확인. 처음에 살아남은 3곳(리스 조건부 UPDATE, 보상 예약 SQL 의 한도 조건, 가스 사전 차단의 처리 중 건수)은 앞단 검사에 가려져 있어서, 오래된 사본으로 직접 부르는 테스트, 사전 검사와 예약 사이에 다른 예약을 끼워 넣는 테스트, 처리 중 1건이 있을 때의 예산 테스트를 더해 잡았다 |
| 테스트로 찾아 고친 것 | `requested` 가 조회·재전송으로 `submitted` 가 돼도 같은 호출에서 체인 확인을 하지 않던 문제. ESLint 규칙이 `w["signTransaction"]` 같은 괄호 접근을 놓치던 문제 |
| 실연동 1회 | 완료 (2026-12-21). `pnpm live:execute` (`test/live/p4-execute.ts`): 서비스 코드 경로(`joinQuest` → PrivyExecutor → Base Sepolia RPC → receipt 검증 → 원장)로 P1 스파이크 지갑에서 `mock-swap` 대납 실행 1건이 POST 안의 대기에서 7초 만에 `confirmed`(tx `0x87b9b365…4d3562`). reference 조회가 같은 Privy 거래를 찾았고, 재요청은 같은 참여를 돌려주며 새로 보내지 않았다. 예약 0 → 지급 150, 원장 +150. DB 는 메모리 PGlite. T-02-a~c 재실행: `inspect` 의 다섯 검사(signer 연결, 정책이 정확히 우리 것, 정책 owner 가 관리 quorum, 이름, 원격 규칙 = `buildSignerPolicy()`) 모두 참. `deny` 는 허용된 요청 0건, 정책 거부 또는 컨트랙트 revert 로 모두 막혔다(`value > 0` 은 P1 과 같이 잔액 0 으로 실패, §5.3). `guard` 는 앱 시크릿만·signer 키로 정책 수정 401, owner 키만 성공 |
| 가스 실측 | 대납 swap 1회 `actualGasUsed × effectiveGasPrice` = 370,856,700,000 wei (약 0.00000037 ETH). 사전 차단 추정치 기본값 `1e13` 은 약 27배 여유. 퀘스트 예산 0.01 ETH 는 이 가격대에서 약 27,000회 (Q-08 의 약 1,000회 기준에 충분). 가스 가격이 오르면 비례해 준다 |
| 운영 메모 | 운영 env 에 `CRON_SECRET`(32자 이상), 웹훅을 받으려면 `PRIVY_WEBHOOK_SECRET`. 실행 의존성은 처음 쓸 때 만들므로 컨트랙트 주소·signer 키가 없어도 다른 화면은 뜬다 |

**P5 진행 상황 (2026-12-21 완료)**

| 항목 | 상태 |
|---|---|
| 데이터 모델 | 마이그레이션 `0006_referrals_withdrawal_ops` 를 추가했다: `referrals`(source 포함), `privy_cleanup_queue`, `api_usage_hourly`. Neon 운영 브랜치에 적용 완료 (2026-12-21, 마이그레이션 0000~0006) |
| 화면 (§8.1) | 완료. 모두 ko/en 이다. 홈(시작 프롬프트, 퀘스트 목록, 추천·탈퇴 알림), `/quests/{id}`(상세, 내 상태, 참여 버튼), `/me`(추천 코드·링크·프롬프트와 복사, 포인트 이력, 처리 중이면 5초 자동 갱신), `/me/settings`(내보내기, 탈퇴), `/leaderboard`, `/r/{code}`, 동의 화면 추천 입력칸, 헤더 리더보드 링크, 하단 고지. 영어 에이전트 안내 `/docs/agents` 는 별도 루트 레이아웃을 쓴다 |
| 빌드 (`cacheComponents`) | `next build` 통과. 퀘스트 상세는 요청 때만 아는 `params` 를 Suspense 안에서 읽는다. 언어 버튼은 `usePathname()` 이 쓰이는 숨은 입력만 Suspense 로 감싸고, 대체값으로 현재 언어 홈 경로를 둔다 |
| 추천 (§7.2) | 완료. 코드·링크·프롬프트, 귀속 3경로(동의 화면, `PUT /me/referrer`, 링크 쿠키), 24시간·첫 퀘스트 전·자기 코드·재가입 규칙, 확정 트랜잭션 안의 보상·무효 처리, 추천인 상한 |
| 리더보드 (§7.3) | 완료. Next 캐시를 빼는 설계 변경이 있었다(§7.3). `GET /api/v1/leaderboard`, 웹 화면 |
| 포인트 이력 | 완료. `GET /api/v1/me/points` (커서 20건), `/me` 이력 표 |
| 탈퇴 (§4.4) | 완료. 이 절의 구현 메모 참고. 재가입 차단(§4.5)과 연결해 확인했다. cron 이 Privy 정리 큐를 비우고 오래된 Poppy 세션을 지운다 |
| 지갑 내보내기 (FR-WAL-05) | Privy `useExportWallet` 을 연결했다. 테스트 모드에서는 "내보낼 수 없음" 문구가 뜬다. **실제 Privy 화면 확인은 TEE 이전(U-05) 뒤로 미룬다** |
| OpenAPI | `/me/points`, `/me/referrer`, `/leaderboard` 와 스키마 `PointsHistory`·`SetReferrer`·`Leaderboard` 를 추가했다. 버전은 `1.0.0-p5` |
| 운영 (§12.3) | 완료. `quests:sync`, `ops:report`, `points:adjust`, 요청 기록 `api_usage_hourly` |
| 테스트로 찾아 고친 것 | 전역 가스 예산이 2^53 을 넘으면 무시되던 버그를 고쳤다(§9.2 `settings`, P4 부터 있었다). E2E 는 계정 생성 IP 한도(하루 3) 때문에 사람마다 다른 `X-Forwarded-For` 를 쓴다 |
| 레벨 1 테스트 | 새 파일: `test/integration/{referrals,withdraw,usage,ops}.test.ts`, `test/unit/secrets-scan.test.ts`. vitest 418개 통과 |
| 레벨 2 (§8.5) | `test/e2e/browser-agent.spec.ts` 는 `getByRole`·`getByText` 만 쓴다. 두 흐름을 확인한다. Playwright 6개 통과 (기존 4개 포함) |
| 레벨 2 흐름 1 | 추천 링크 → 웹 가입 → 홈에서 퀘스트 상세로 → 참여 → 결과·포인트·이력 → 추천인 보상 1회 → 리더보드 |
| 레벨 2 흐름 2 | 설정 → 확인 문구가 틀리면 거부 → 탈퇴 → 로그아웃 → 같은 계정으로 재가입하면 0점 |
| 뒤집기 확인 | 새 검증 로직 43곳을 하나씩 뒤집었고, 모두 테스트가 실패했다 |
| 뒤집기에서 처음 살아남은 곳 | 7곳은 앞단 검사나 DB 제약에 가려져 있었다. 직접 호출 테스트, 0점 사용자 테스트, 오류 메시지 확인, diff 단계 검증, 기간 밖 데이터, 변경 없는 재실행 테스트를 더해 모두 잡았다 |
| 뒤집기에서 살아남았던 7곳 | `settleReferral` 의 완료 퀘스트 확인, 리더보드 `HAVING sum > 0`, 포인트 조정의 0·정수 검사, `quests:sync` 의 변경 없음 생략과 diff 단계 정의 검증, `ops:report` 추천 기간 필터 |
| 남은 일 | 실제 Privy 가입·내보내기·signer 해제 확인(U-05). 설정 파일의 퀘스트 4종은 아직 `draft` 이고 공개 시 `quests:sync` 로 `active` 로 바꾼다(P6) |

**P6 준비 (2026-12-21, TEE 이전 대기 중)**

TEE 이전 전에 할 수 있고 외부에 아무것도 공개하지 않는 준비만 했다. 배포, GitHub Pages 게시, 웹훅 등록은 P6 착수 때 한다.

| 항목 | 상태 |
|---|---|
| 배포 체크리스트 | `docs/deploy-checklist.md`. 시작 조건 → 처음에 정할 것(도메인은 issuer 라서 처음부터 최종값) → Vercel env 표 → Privy 대시보드 → 배포와 첫 확인 → 웹훅 실수신 → TEE 이후(퀘스트 공개, 레벨 3 전체, 내보내기·signer 해제, SC-01, SC-04) → 지켜볼 것과 되돌리기 |
| 배포 설정 | 태그 릴리스로만 운영 배포한다. `v*` 태그 push → `.github/workflows/release.yml` 순서: 태그가 `main` 위인지 확인 → 셀프체크와 레벨 2 E2E(`checks.yml`, 병렬, 비밀값 없는 작업, 2026-12-24 추가) → `vercel deploy --prod`(빌드는 Vercel, 앱 비밀값은 GitHub 를 거치지 않음) → `poppy.json` 스모크. Vercel Git 연동은 하지 않고 `vercel.json` `git.deploymentEnabled: false` 로도 막는다. `regions: ["sin1"]`(Neon `ap-southeast-1` 과 같은 지역), `engines.node: 22.x`. `typecheck` 가 `next typegen` 을 먼저 돌린다(깨끗한 checkout 에서 라우트 타입이 없어 실패했음). 새 마이그레이션은 운영 DB 에 먼저 적용하고 태그를 push 한다 |
| 가짜 에이전트 레벨 3 | §13.2 레벨 3 구성. `fake-agent:keys`, `fake-agent:live`, `test/fake-agent/flow.ts` |
| 테스트 | 단위 12개 추가(vitest 430개). Playwright 2개 추가(`live-runner.spec.ts`, `signin-hydration.spec.ts`, 전체 8개). 흐름의 판정 6곳과 키·메타데이터 검사 12곳을 뒤집었다. 18곳 중 17곳은 테스트가 실패했다. 살아남은 1곳은 `.env.fake-agent` 의 JSON 따옴표다. Node 의 dotenv 파서는 따옴표가 없어도 같은 값을 읽으므로 동작 차이가 없다 |
| 고친 간헐 실패 | 전체 E2E 3회 중 1회, 탈퇴 후 재가입 테스트가 기본 이름 `tester` 로 가입했다. 원인은 테스트 로그인 화면이었다(운영의 Google 로그인과는 무관). 두 가지가 겹쳤다. ① 가짜 모드의 버튼이 서버 HTML 에서부터 활성이라 hydration 전 클릭이 폼을 브라우저 기본 방식으로 제출했다. ② 이름 입력칸이 controlled 라 hydration 전에 입력한 값을 잃었다. 가짜 모드의 `ready` 를 hydration 이후로 바꾸고 입력칸을 uncontrolled 로 바꿨다. `signin-hydration.spec.ts` 가 JS 청크를 붙잡아 두는 방식으로 이 경쟁을 재현한다. 둘 중 하나만 되돌려도 이 테스트가 실패한다. 수정 후 전체 E2E 3회 연속 통과 |


**P6 진행 (2026-12-22, 첫 시연 준비)**

TEE 이전을 기다리지 않고 처음부터 TEE 인 새 Privy 앱으로 바꿔 운영을 열었다(§5.5). SC-01 과 SC-04 를 충족해(아래 표) P6 필수 항목은 끝났다(2026-12-23). 가짜 에이전트 레벨 3 은 뮤즈 실사용으로 대체해 생략한다(§13.2). 지갑 내보내기(§5.6)와 탈퇴 때 signer 해제(§4.4)는 2026-12-23 에 실제로 확인했다.

| 항목 | 결과 |
|---|---|
| 새 Privy 앱 | 2026-12-22 생성, TEE. Google 로그인, 허용 도메인(운영·localhost), identity token 발급, Base Sepolia 대납을 켰다. `spike:privy setup` 으로 signer·관리 quorum·정책·스파이크 지갑을 새로 만들고 `inspect` 5개 검사 참, `allow` 대납 3건 Base Sepolia 확정(크레딧 $0). Vercel 운영 env 의 Privy 값 6개를 바꾸고 Redeploy 했다 |
| 처음 앱 | 같은 날 지원팀이 TEE 로 이전했다(2026-12-23 확인). 운영은 새 앱을 유지한다(§5.5) |
| 퀘스트 공개 | `config/quests.ts` 4종을 `active`, 시작 2026-12-22 00:00 KST 로 바꾸고 `quests:sync` 를 운영 DB 에 적용했다(05:56 UTC, 감사 `quest.updated` 4건) |
| 릴리스 | v0.1.1(토큰 요청 요약 로그와 모든 OAuth 거절 사유 로그), v0.1.2(`GET /api/version`, 인가 코드 10분), v0.1.3(화면 하단 버전 표시, 웹의 추천 퀘스트 상태), v0.1.4(옛 웹 세션 정리, 2026-12-23). 릴리스 스모크가 `/api/version` 의 version 이 태그와 같은지도 본다 |
| 뮤즈 첫 연결 실패 | 뮤즈는 우리 동의 화면을 Chrome 으로 열고, 승인 뒤 자기 콜백에서 muse.ai 로그인을 요구한다. 그사이 60초짜리 인가 코드가 만료돼 토큰 요청이 `invalid_grant` 로 거절됐다(06:27, 승인 65초 뒤). 코드 유효시간을 10분으로 늘렸다(§3.5). 첫 시도(06:04)는 같은 원인으로 보이며 그때는 거절 로그가 없었다. 동의 화면에 옛 Privy 앱의 웹 세션이 남아 "지갑 준비가 끝나지 않았습니다" 가 뜬 것은 로그아웃 후 다시 로그인해 풀었다. 코드도 고쳤다(아래 "옛 웹 세션 정리") |
| 뮤즈 연결 성공 (v0.1.2 뒤) | 06:49 승인 → 39초 뒤 코드 교환 → `mint-badge` 06:50:53, `mock-swap` 06:51:30 `confirmed`(각각 요청 후 약 6초). 이어 뮤즈 경유 새 가입 2건(추천 코드 포함)과 퀘스트 완료, 뮤즈의 토큰 폐기 1건(`agent_revoked`)이 정상 처리됐다. 뮤즈는 Poppy API 로 왔다(client `https://muse.ai/poppy/agent.json`, DPoP 없이 Bearer, client assertion 인증). SC-01 기록은 아래 "SC-01 정식 기록" 행에 있다 |
| 고친 웹 버그 | 친구 초대 퀘스트가 보상 뒤에도 웹에서 "참여 전" 으로 보였다. API `my_status` 만 추천 규칙을 알았고 웹 화면은 참여 행만 봤다. 둘이 같은 `statusesFor` 를 쓰게 했다 |
| 지갑 내보내기 실제 확인 | 운영 웹의 설정 화면에서 Privy 내보내기가 동작함을 사용자가 확인했다(2026-12-23, FR-WAL-05) |
| 탈퇴 때 signer 해제 실제 확인 | 운영에서 테스트 계정을 탈퇴시켜 지갑의 추가 서명자가 1개에서 0개로 바뀐 것을 Privy 조회로 확인했다(2026-12-23, §4.4) |
| 옛 웹 세션 정리 (2026-12-23) | 웹 세션을 만든 Privy 앱에 묶었다(§4.2). 앱을 바꾸면 옛 세션은 저절로 로그아웃된다. DB 마이그레이션은 없다. 해시 방식이 바뀌어 **v0.1.4 배포 때 모든 웹 로그인이 한 번 풀렸다**. 에이전트 연결(OAuth 토큰)은 영향이 없다. 배포 뒤 웹 재로그인과 뮤즈 연결 유지를 사용자가 확인했다(2026-12-23) |
| 웹훅 실수신 (U-07) | 완료 (2026-12-23). 웹에서 실행한 `mock-swap` 이 18:22:10 KST 에 확정되고 2초 뒤 이벤트를 받았다. `reference_id` 가 참여와 일치했다. 앞선 시도에서 이벤트가 오지 않은 것은 다른 Privy 프로젝트에 등록했기 때문이다 |
| 가짜 에이전트 레벨 3 | 생략 (2026-12-23 결정, §13.2). 뮤즈가 운영에서 같은 경로를 거쳤다. 운영 DB 에서 뮤즈 연결 8건 중 6건에 refresh 회전, 2건에 에이전트의 토큰 폐기를 확인했다 |
| **SC-01 정식 기록** | **통과** (2026-12-22 실행, 2026-12-23 기록, `quester-W2XQ`). 뮤즈에게 한 줄로 지시했고 Poppy API 로 왔다. 첫 접속 15:56:41(KST) → 가입 16:01:08 → `mint-badge` 16:01:40 `confirmed`(tx `0x752fd5af…674c31c`) → `mock-swap` 16:01:48 `confirmed` → 뮤즈가 포인트를 알려줌. 첫 접속부터 첫 퀘스트 확정까지 4분 59초이고, 그중 4분 27초가 가입 전 구간이다. 사람 개입은 로그인·동의 1회. 시각은 운영 DB 기록이고, 지시 문구·개입 횟수·포인트 안내는 사용자 확인이다. 지시한 시각은 기록이 없어 소요 시간에 넣지 못했다 |
| **SC-04** | **충족** (2026-12-23 기록). 운영자가 아닌 다른 사람이 `quester-YX2M` 의 추천 코드로 뮤즈에서 가입했다: `quester-W2XQ`(2026-12-22 16:01 KST, 동의 화면 경로), `quester-4WJE`(16:02, API 경로). 둘 다 추천 보상까지 지급됐다. 가입·보상은 운영 DB 기록이고, 다른 사람의 계정이라는 것은 사용자 확인이다 |
| 남은 일 | P6 필수 항목은 없다. 선택 항목은 위 단계 표의 P6 행 |
---

## 16. 원문 대조, 미확인 사항, 질문

### 16.1 원문 대조 결과 (2026-12-20 확인)

| 확인 대상 | 원문 내용 | 설계 반영 |
|---|---|---|
| A-04 Operations 건별 승인 | 확장은 선택. 회사가 어떤 작업에 승인을 받을지 정한다. 에이전트 승인(사용자 사전 지시)도 정의 (Ops §1, §2, §5, §8.1, 규격 §3.3) | 건별 승인 불필요. D-07 유지, 확장 미게시 (§3.8). **A-04 닫음** |
| A-05 계정 생성 절차 | 규격에 별도 절차 없음. Direct Sign-In 에서 사용자는 "however the Company allows" 로 로그인 (규격 §4.2) | 첫 sign-in 시 생성 (§4.1). **A-05 닫음** |
| discovery 필드 | `protocol_version`, `organization{name, domain, logo_uri}` 필수. `agent`/`apis`/`web` 중 하나 이상. `auth{issuer, disabled, scopes, scope_hints}`, `tasks{endpoint}`, `extensions`, `supported_versions` 선택. `domain` 은 서빙 호스트(포트 포함) (규격 §3.1) | §3.1 |
| issuer 와 식별자 | issuer 가 있으면 식별자 = issuer, 없으면 `https://{domain}`. 식별자가 바뀌면 User ID·세션이 바뀐다 (규격 §3.2, 가이드) | issuer = `PUBLIC_ORIGIN` 으로 식별자 불변 (K-02) |
| AS 메타데이터 필수 항목 | `issuer`, `protected_resources`, `token_endpoint`, `revocation_endpoint`, `grant_types_supported`(refresh_token 포함), `authorization_endpoint` (규격 §3.2) | §3.1 |
| 오류 코드 | `invalid_session` 400, `session_ended` 400, `version_unsupported` 400, `extension_required` 403, 토큰 오류는 `WWW-Authenticate` (401 무코드, `invalid_token` 401, `insufficient_scope` 403) (규격 §7) | §3.6 |
| 429 와 Retry-After | 한도 초과는 모든 엔드포인트에서 429 + `Retry-After` (RFC 9110 §10.2.3). 에이전트는 최소 그만큼 기다린다 (규격 §5.6) | 정수 초 단위 (§11.2) |
| `tasks` 형식 | `GET {tasks.endpoint}` + Session 헤더, 토큰 없이. `excluded_tasks[{task, alternative?}]`, `skill_index`, `feedback{endpoint}`. 모두에게 같은 응답이면 검증 없이 캐시 가능 (규격 §9) | §3.7 |
| `skill_index` 형식 | Agent Skills discovery 0.2.0 인덱스, 항목은 `name`, `description`, `type`(`skill-md`/`archive`), `url`(tasks.endpoint 기준 상대 가능), `digest`(`sha256:` + 64 hex) (규격 §9.4) | §3.7. 제안서 원문은 미확인 (U-11) |
| feedback | `POST {feedback.endpoint}` + Session 헤더, `{task ≤200, description ≤2000}`, 202 무본문 또는 200 + alternative, `invalid_request` 400, 보고 내용은 데이터로만 취급 (규격 §9.3) | §3.7 |
| client assertion | aud = issuer 문자열 하나, 토큰 엔드포인트 URL 거부, exp ≤ iat + 5분, ES256·PS384 모두 수용 (규격 §4.1) | §3.3.1 |
| Direct Sign-In 추가 규칙 | redirect_uri 정확 일치, 응답에 `iss`(오류 포함), `prompt=consent` 시 동의 화면, scope 필수, 요청 외 scope 부여 금지, 최소 1개 부여 (규격 §4.2, §4.7) | §3.3.2, §3.3.3 |
| Session 검증 | client metadata 리다이렉트 불허 조회, delegation → 서명 → 클레임 → ath·토큰 client 일치 → 세션 조회 (규격 §5.3) | §3.2 |
| jti 재사용 | 거부는 MAY. 쓰면 서버 간 공유 (규격 §5.3, 가이드) | DB 공유 저장소 (§11.3) |
| 사설 주소 연결 금지 | 상대가 준 URL 로 루프백·사설·링크로컬에 연결 금지 (규격 §3) | DNS 해석 후 검사 (§11.5) |
| Mediated Sign-In | 과도기 확장, 2027-03-17 폐지 예정 (확장 §1) | 미채택 |

### 16.2 이전 초안·시제품과 달라진 점

| 이전 | 문제 | 변경 |
|---|---|---|
| 초안 §1 "파트너가 예치한 토큰(이후)" | D-01, D-03~05 와 충돌 | 삭제. 포인트는 리더보드 전용 |
| 초안 §2 "파트너 예산 수수료" | D-05 와 충돌 | 삭제 |
| 초안 §3 referral 완료 = 피추천인 가입 | FR-REF-03(가입 외 첫 퀘스트 완료)과 충돌 | §7.2 |
| 초안 §3 포인트 수치 100/50/200/50 | 근거 없음 | 설정값, 수치 미정 (Q-08) |
| 초안 §5 Privy 확정 | C-01 은 둘 중 선택 | 비교 후 Privy 선택, 근거 기록 (§5.1) |
| 초안 §7 단계 P1~P4 | 확정 요구사항 반영 전 | P1~P6 재구성 (§15) |
| 초안 §4.2 jti "메모리 캐시" | 서버리스 인스턴스 간 공유 안 됨 | Postgres (§11.3) |
| 초안 §4.4 `quests:join` | 되돌릴 수 없음이 이름에 드러나지 않음 | `quests:execute`, `profile:write` 추가 (§3.4) |
| 초안 §4.3 인가 서버 | `iss` 응답 파라미터, `prompt=consent`, `protected_resources`, CIMD redirect_uri 검증, refresh 회전 언급 없음 | §3.1, §3.3 |
| 초안 §5 `addSigners` 에 정책 포함 | 클라이언트가 정책을 빼먹으면 무제한 signer 가 됨 | 서버 확인 필수 (§5.4), 정책 owner 분리 (§5.2) |
| 초안 §6 Operations·tasks 미확인 | — | 원문 확인 완료 (§16.1) |
| 시제품 오류 응답 항상 400 | 규격 §7 표와 다름 | §3.6 |
| 시제품 SSRF 검사 (호스트 이름만) | 규격 §3 의 주소 검사 미충족 | §11.5 |
| 시제품 jwks 재조회 무제한 | 가이드 권고(30초 1회)와 다름, 증폭 공격 가능 | §3.2 |
| 시제품 `DPoP` 스킴 허용 | DPoP 증명 검증 없이 받음 | 거부 (§3.2 단계 7) |
| 시제품 토큰 client_id 일치 검사 없음 | 규격 §5.3 요건 | §3.2 단계 7 |
| 시제품 세션 조회 없음 | 규격 §5.3 마지막 단계 | §3.2 단계 9 |
| 시제품 `Poppy-Version` 형식 검사 느슨함 | `"1.foo"` 통과 | §3.2 단계 1 |
| 시제품 delegation 에 `sub`·`agent_id`·`aud` 있으면 거부 | 규격은 에이전트에게 금지할 뿐 회사의 거부 의무는 없다. 규격보다 엄격 | 유지하되 규격보다 엄격한 검사임을 주석으로 남긴다. 실제 에이전트가 이 이유로 실패하면 재검토 |

### 16.3 미확인 사항과 틀렸을 때의 대안

| ID | 미확인 내용 | 확인 방법 | 틀렸을 때의 대안 |
|---|---|---|---|
| U-01 | 네이티브 가스 대납(EIP-7702)이 signer 에게 `eth_sign7702Authorization` 정책 허용을 요구하는지 | P1 Privy 검증 | **확인 (2026-12-20)**: 요구하지 않는다. 7702 규칙 없이 대납 실행 성공 |
| U-02 | 정책의 `value` 비교 형식(hex/10진)과 값 누락 시 동작, 주소 대소문자 처리 | P1 | **확인 (2026-12-20, 2026-12-24 정정)**: `value` 조건은 강제되고 hex 와 10진 모두 된다(§5.3, §17.10). value 0 은 컨트랙트로도 강제한다. value 생략 요청은 허용된다. 소문자 `to` 는 Privy 가 체크섬으로 정규화해 허용한다 |
| U-03 | 7702 스폰서 실행에서 대상 컨트랙트의 `msg.sender` 가 사용자 EOA 인지 | P1 | **확인 (2026-12-20)**: 사용자 EOA 다 (`BadgeMinted.to`, `Swap.user` = 지갑 주소) |
| U-04 | tx 해시를 얻는 시점, 번들 receipt 안의 `UserOperationEvent`, EntryPoint 버전·주소 | P1 | **확인 (2026-12-20)**: 제출 응답의 `hash` 는 빈 문자열이고 `transaction_id`·`user_operation_hash` 가 온다. `transactions().get` 이 수 초 안에 `confirmed` 와 `transaction_hash` 를 준다. EntryPoint v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032`. `paymaster` 는 0 주소, `actualGasCost` 는 0 이라 가스 비용은 `actualGasUsed × effectiveGasPrice` 로 잰다 (§6.6) |
| U-05 | Privy 무료 단계의 MAU·signer·정책·웹훅·TEE 실행 제공 범위 | Privy 대시보드·가격 페이지 확인. **대부분 확인 (2026-12-22)**: TEE 는 처음 앱을 지원 요청으로 이전했고(2026-12-22), 운영은 처음부터 TEE 인 새 앱을 쓴다(§5.5). 새 앱에서 signer·정책(`inspect` 5개 참)과 Base Sepolia 대납(`allow` 3건 확정, 크레딧 $0)이 동작했다. 지원팀은 session signer·정책·Base Sepolia 대납을 쓸 수 있다고 답했다. 남은 것: MAU 범위 | 막히면 (a) 유료 최소 플랜 검토, (b) Web3Auth 웹 SDK + MetaMask Smart Accounts Kit delegation(caveat 로 허용 목록, Pimlico 페이마스터)으로 전환. (b) 는 P4 일정이 늘어난다 |
| U-06 | Privy idempotency key 보관 기간 | P1 | **확인 (2026-12-20)**: 보관 기간은 문서에 없고, 1분 뒤 같은 키 재전송은 같은 거래를 재생했다(거래 확정 후에도). 대신 `reference_id` 가 앱 안에서 고유하게 강제돼서 보관 기간과 상관없이 시도당 한 번 실행이 보장된다. 같은 키에 다른 본문은 400, 거부된 요청은 reference 를 차지하지 않는다, `GET /v1/transactions?reference_id=` 는 제출 직후부터 조회된다. 이에 따라 `reference_id = {participation.id}:{attempt}` 로 바꿨다 (§6.4). 장기 보관 여부는 `pnpm spike:privy idem-recheck` 로 하루 뒤 다시 볼 수 있다(참고용) |
| U-07 | 무료 단계 웹훅 제공과 svix 헤더 형식. **확인 (2026-12-23)**: 운영 앱에서 등록과 실수신이 됐다. svix 서명 검증을 통과했고 `reference_id` 는 본문 최상위에 있다. 대납 거래도 `transaction.confirmed` 로 온다. Privy 문서는 production 환경의 웹훅에 Enterprise 플랜이 필요하다고 적으므로, 끊기면 오른쪽 대안으로 돌아간다 | P6 (P1 에서 이관) | 웹훅 없이 대기·지연 확인·cron 세 경로로 운영하고 GitHub Actions 10분 스케줄을 기본으로 켠다 |
| U-08 | 지갑 조회 응답에서 signer 별 정책 ID 필드 이름 | P1 | **확인 (2026-12-20)**: `additional_signers[].override_policy_ids` (지갑 기본 정책은 `policy_ids`) |
| U-09 | Privy 신원 토큰의 `linked_accounts` 에 Google 이메일·subject 가 들어 있는지 | P3 | 서버에서 Privy 사용자 API 로 조회 |
| U-10 | Privy 사용자 삭제 후(지갑 soft delete) 우리 signer 가 그 지갑으로 서명할 수 있는지 | P1 | 탈퇴는 signer 제거 확인 후에만 진행하므로 영향은 제거에 실패한 예외 경우뿐. 그 경우 실행기는 `accounts` 행이 없어 호출 자체가 불가 |
| U-11 | Agent Skills discovery 0.2.0 제안서 원문 | P6 착수 시 | skill_index 생략 (규격 §9.4 "a Company does not need to publish skills") |
| U-12 | Neon 무료 플랜 한도(저장 용량, 컴퓨트 시간, 연결 수) | 가입 시 확인 | Supabase 무료 플랜으로 교체 (드라이버만 바뀜) |
| U-13 | 피클·Muse 가 Poppy API 와 브라우저 조작 중 어느 경로로 오는지 (A-01) | P6 실사용 | **확인 (2026-12-23)**: Muse 는 Poppy API 로 온다(§15 "SC-01 정식 기록"). 피클은 Poppy 를 지원하지 않는다. 확인 전 계획: 브라우저 경로면 §8.5 로 대응. Poppy 경로 지원이 늦으면 SC-01 은 브라우저 경로로 먼저 검증하고 SC-02 로 Poppy 경로를 보증 |
| U-14 | Web3Auth/Smart Accounts Kit 의 delegation 세부(Base Sepolia 지원, caveat 종류, 해제 비용) | Privy 가 막힐 때만 | §5.1 대안 경로의 상세 설계를 새로 쓴다 |
| U-15 | RFC 10027 (BCP 247) §2 세부 권고 | P3 착수 시 원문 확인 | 현재는 가이드 수준(짧은 수명, 동의 화면 경고, 한도)으로 반영 |
| U-16 | `RateLimit`·`RateLimit-Policy` 헤더 초안 버전 | P2 | **확인 (2026-12-20)**: draft-ietf-httpapi-ratelimit-headers-12 형식으로 구현 (§3.6) |
| U-17 | key quorum 키 교체와 앱 시크릿 재발급 시 무중단 여부 | P1 | **key quorum 확인 (2026-12-20)**: 같은 quorum ID 안에서 공개키만 바꿀 수 있고, [기존, 새] 겹침 구간에서 두 키 모두 대납 실행이 확정돼 무중단이다. 교체 후 기존 키는 401. 수정 권한은 quorum 구성원 키에만 있다(§12.5 탈취 위험, 감시로 대응 Q-13). 앱 시크릿도 확인: 대시보드가 여러 개를 지원하고 겹침 구간에 둘 다 유효, 삭제 즉시 401 이라 무중단 교체가 된다 |

### 16.4 요구사항에 대한 질문과 결정 (2026-12-20 결정)

Q-02 만 기본안과 다르게 정했고, 나머지는 기본안대로다. 요구사항 문구를 바꾸는 결정(Q-02, Q-03)은 requirements §11 의 D-15, D-16 으로 옮겼다.

| ID | 질문 | 관련 | 결정 | 반영 |
|---|---|---|---|---|
| Q-01 | 탈퇴 시 Privy 사용자도 삭제할까? 삭제하면 지갑이 보관 처리되어 사실상 다시 접근할 수 없다 | FR-ACC-05, NFR-PRV-01 | 내보내기를 먼저 안내하고 Privy 사용자를 삭제한다 (개인정보 최소화 우선) | §4.4 |
| Q-02 | 탈퇴 후 같은 Google 계정으로 재가입하면 가입 보상을 다시 줄까? | FR-ACC-02, FR-ACC-05, NFR-SEC-04 | **주지 않는다** (기본안 변경). Google subject 의 HMAC 을 원장과 연결 없이 남긴다. 재가입 계정은 추천 피추천인도 될 수 없다 | §4.5, requirements D-15 |
| Q-03 | "가입 시점에 한 번만 귀속" 을 "가입 후 24시간 안, 가입 외 퀘스트를 시작하기 전, 1회" 로 해석해도 될까? | FR-REF-02 | 그렇게 해석하고 API `PUT /me/referrer` 를 둔다 | §7.2, requirements D-16 |
| Q-04 | 리더보드 이름을 무작위 핸들로 고정할까, 사용자가 바꾸게 할까? | FR-RWD-03, NFR-PRV-01 | 무작위 고정 (닉네임 검수 부담 없음) | §7.3 |
| Q-05 | 모든 에이전트(client_id)를 받을까, 허용 목록만 받을까? | G-02, NFR-SEC-04 | 모두 받고 한도·차단 목록으로 관리 | §11.5 |
| Q-06 | 웹에서 직접 가입한 사용자도 가입 때 서명 위임에 1회 동의받는 것으로 할까? | FR-WAL-02, UC-03 | 예. 웹 참여도 같은 서버 템플릿 실행을 쓴다 | §4.1, §5.4 |
| Q-07 | FR-OPS-02 는 관리 화면 없이 스크립트 리포트로 충분한가? | FR-OPS-02 | 스크립트 리포트 | §12.3 |
| Q-08 | 퀘스트별 포인트, 총 보상 한도, 추천인당 상한, 가스 예산의 초기 수치 | FR-QST-06, FR-REF-03, FR-OPS-04 | **결정 (2026-12-21)**, `config/quests.ts`. 퀘스트당 약 1,000회 완료 기준. 보상/총 한도: 가입 50/50,000, 배지 100/100,000, 스왑 150/150,000, 추천 100/50,000(추천인당 10명). 가스 예산: 배지·스왑 각 0.01 ETH (P4 실측: 대납 swap 1회 약 3.7e11 wei, §15 P4) | §6.1 |
| Q-09 | 실사용 에이전트가 Device Sign-In 만 지원하면 추가할까? | FR-INT-04, A-01 | MVP 는 Direct 만. P6 실사용 결과로 판단 | §2.3 K-03 |
| Q-10 | 에이전트별 철회(UC-05)는 우리 서버가 토큰 단계에서 막고, Privy Wallet policy 는 계정 단위 범위만 강제한다. NFR-SEC-02 의 범위를 이렇게 이해해도 될까? | UC-05, NFR-SEC-02 | 그렇게 이해한다. 에이전트마다 별도 signer·정책을 두는 방식은 복잡도에 비해 이득이 작다 | §4.3 |
| Q-11 | 탈퇴한 사용자의 포인트를 리더보드에서 뺄까, "탈퇴한 사용자" 로 남길까? | FR-RWD-01, FR-RWD-03 | 리더보드에서 뺀다. 원장 행은 그대로 둔다 | §4.4 |
| Q-12 | 웹 화면에서 사용자가 탈퇴 없이 서버 서명 위임만 끄는 기능이 필요한가? | FR-WAL-02, FR-WAL-05 | MVP 범위 밖 (Could) | — |
| Q-13 | signer 키 하나가 quorum 을 통제하므로 키 유출 시 quorum 탈취가 가능하다(P1 발견). 어떻게 대응할까? | NFR-SEC-02, NFR-SEC-03 | 감시로 대응: cron 과 실행 중 401 에서 quorum 을 대조하고, 다르면 긴급 중지 (2026-12-20 사용자 결정) | §12.5, §6.5 |

---

## 17. v2 전체 구조 (P7~P12)

> **상태: 구현 전 (2026-12-24).** P8 에서 행동 기록 테이블을 먼저 만드는 것(§17.5)과 A2-02·A2-06 을 P8 설계 전에 시험하는 것(§17.7)은 사용자가 확정했다. 여러 단계가 함께 쓰는 구조만 여기서 정한다. 각 단계의 API 필드, 화면, 테스트는 그 단계를 시작할 때 별도 절에 쓴다(P7 은 §18, P8 은 §19). 단계 설계가 이 절과 어긋나면 이 절을 먼저 고친다.

### 17.1 나누는 기준

| 지금 정한다 | 단계에서 정한다 |
|---|---|
| 나중에 바꾸면 DB 이전이나 API 변경이 생기는 것: 식별자, 행동 기록 모델, 상태, 실행 순서, 권한 경계 | 필드 이름, 화면, 한도 수치, 어댑터 세부 |
| 여러 단계가 같이 지켜야 하는 안전 규칙 | 아직 확인하지 못한 가정(A2-xx)에 달린 것 |

P10~P12 의 상세까지 지금 쓰지 않는 이유는 A2-02(정책의 calldata 조건), A2-03(에이전트의 Operations 지원), A2-06(브라우저 서명)의 결과에 따라 설계가 달라지기 때문이다.

### 17.2 구성

```mermaid
flowchart TB
  subgraph IN["입구"]
    PO[Poppy API<br/>운영]
    DV[device flow<br/>P7]
    MC[MCP<br/>P10]
    WB[웹<br/>운영]
  end
  IN --> CL["호출자 확인<br/>계정 · scope · 경로"]
  CL --> RD[조회 서비스<br/>잔고 P7 · 이력 P9 · 허가 P11]
  CL --> AC[행동 서비스<br/>P8~]
  CFG[(체인 · 토큰 · 어댑터 설정)] --> RD
  CFG --> AC
  AC --> SG["서명 경로<br/>서버 위임: 1·2등급<br/>사용자 브라우저: 3등급"]
  SG --> CH[(체인)]
  CH --> TR[추적]
  CH --> QT[퀘스트 조건 판정<br/>P8]
  TR --> REC[(행동 기록)]
  QT --> LG[(포인트 원장)]
```

행동 서비스는 퀘스트를 모른다. 퀘스트의 "대신 실행" 은 행동을 시작하고 거래 해시만 받으며, 완료는 체인만 보고 판정한다(§19.7). 그래서 외부에서 한 거래도 같은 규칙으로 인정되고(UC-11), 행동 유형을 더해도 퀘스트 코드는 바뀌지 않는다.

### 17.3 공통 결정

| ID | 결정 | 이유 | 처음 쓰는 단계 |
|---|---|---|---|
| V-01 | **체인은 문자열 키로 식별하고**(`base-sepolia`), 체인마다 **네트워크 타입**(`networkType`: `evm`, 나중에 `solana` 등)을 둔다. EVM chain id 는 타입이 `evm` 인 체인에만 있다 | 체인 간 swap 의 도착지와 주소록은 Solana 같은 비 EVM 도 다룬다(FR-WAL-13·15). 거기에는 EVM chain id 가 없다. 주소 형식 검사, 서명·전송 방식, 쓸 지갑은 체인이 아니라 네트워크 타입이 정한다 | P7 |
| V-02 | **토큰 목록은 하나**로 두고 `(체인 키, 기호)` 로 식별한다. 같은 체인에서 기호는 겹칠 수 없다(`USDC` 와 `USDC.e`). 조회 가능과 거래 가능은 별도 표시다 | 잔고, 전송, 스왑이 같은 목록을 쓴다. API 는 기호만 받고 주소는 받지 않는다(UC-10). 목록에 보인다고 거래가 허용되면 안 된다 | P7 |
| V-03 | **지갑 API 는 `/api/v1/wallet/` 아래**에 둔다: `balances`, `actions/{id}`, `swaps`, `swaps/quote`, `transfers`, `allowances` | 요구사항 UC-10 의 경로와 같다 | P7 |
| V-04 | 인증 방식이 달라도 서비스 함수는 같은 **호출자 정보**(계정, client, scope, 경로 `poppy`·`token`·`mcp`·`web`)를 받는다. 경로별 최대 등급은 한 곳에서 정한다 | 입구가 네 개가 된다. 핸들러마다 검사하면 빠뜨리기 쉽다. device flow 로는 3등급을 요청할 수 없다(D-29) | P7 |
| V-05 | **행동 하나에 거래 여러 개**. 행동과 거래를 다른 테이블에 둔다 | swap 은 `approve` + 스왑이고, 체인 간 swap 은 출발·도착 두 체인이다 | P8 |
| V-06 | **실행 기록을 참여(`participations`)에서 떼어 내는 일은 P8 에서 한다** | §17.5 | P8 |
| V-07 | 서버 위임 서명과 사용자 서명은 **함수와 타입을 나눈다**. 위임 서명은 지금처럼 `value = 0`, 허용 컨트랙트만 받는다 | 3등급 거래가 실수로 서버 서명에 들어가는 것을 컴파일 단계에서 막는다 | P10 |
| V-08 | 한도, 킬스위치, 허용 목록 검사는 **서명 직전에 다시** 한다 | 견적과 승인 사이에 상태가 바뀔 수 있다(FR-OPS-05 ②) | P9 |
| V-09 | 안전 판단에는 **캐시된 잔고를 쓰지 않는다**. 잔고 서비스에 새로 읽는 길을 둔다 | 가스 잔고 확인(FR-WAL-19)이 15초 전 값이면 틀릴 수 있다 | P7 |
| V-10 | 위험을 늘리는 설정 변경은 **웹에서만, 대기 시간 뒤** 적용한다. 주소록, 한도 올리기, 확인 수준 낮추기가 같은 방식을 쓴다 | 에이전트가 침해당해도 바꿀 수 없다(NFR-SEC-10, D-26) | P9 |

### 17.4 행동 기록 모델

테이블은 필요한 단계에서만 만든다. 열은 뼈대만 적는다.

| 테이블 | 내용 | 단계 |
|---|---|---|
| `wallet_actions` | 행동 1건: 유형, 등급, 상태, 정규화한 입력, 체인, 어댑터, 요청 경로·client, 멱등 키 | P8 (1등급만) |
| `wallet_action_txs` | 거래 1건: 행동 ID, 순서·역할(`approve`, `main`, `destination`), 체인, 시도 횟수, Privy 거래 ID, tx 해시, 상태, 가스 | P8 |
| `participations` (변경) | 퀘스트 진행과 완료 근거(체인, tx 해시, 로그 위치)만 남긴다. `action_id` 는 선택 | P8 |
| `wallet_limits`, `wallet_limit_usage` | 사용자 한도와 대기 중 변경, 일 누적 예약 | P9 |
| `wallet_operations` | 승인 조건: `operation_id`, `revision`, `terms`, 거래 내용의 해시, 만료, 상태 | P10 |
| `address_book` | 받는 주소: 네트워크 타입, 컨트랙트면 체인, 쓸 수 있는 시각 | P10 |

```mermaid
stateDiagram-v2
  [*] --> ready: 1·2등급
  [*] --> awaiting_approval: 3등급 (P10)
  awaiting_approval --> awaiting_approval: 조건 변경, 새 revision
  awaiting_approval --> ready: 승인
  awaiting_approval --> declined: 웹에서 거절
  awaiting_approval --> expired: 만료
  ready --> submitted: 서명·전송
  ready --> failed: 정책·한도·시뮬레이션 거부
  submitted --> submitted: 결과를 아직 모름
  submitted --> settling: 출발 체인 확정 (체인 간, P11)
  submitted --> completed: 확정
  submitted --> failed: 실패 확인
  settling --> settling: 도착을 아직 모름
  settling --> completed: 도착 확인
  settling --> failed: 실패나 환불 확인
```

- "모름" 은 실패가 아니다(NFR-REL-03). 지금 참여 상태 기계의 리스, `reference_id`, 재확인 네 경로(§6.3~§6.5)를 행동 단위로 옮겨 쓴다.
- 같은 operation 은 한 번만 실행한다. `awaiting_approval → ready` 를 조건부 UPDATE 로 바꾸고, 이긴 요청만 서명으로 간다(NFR-REL-04).
- 행동 상세는 1년 뒤 지우고, 탈퇴하면 계정과의 연결을 끊는다(NFR-PRV-03). 그래서 행동 기록은 포인트 원장과 외래 키로 묶지 않는다.

**비 EVM 지갑을 지원할 때 바꿀 것 (지금은 바꾸지 않는다)**: 지원 시점이 정해지지 않았으므로 기록만 해 둔다.

- 지금은 계정마다 EVM 지갑 하나를 `accounts.wallet_id`, `accounts.wallet_address` 에 둔다. EVM 주소는 모든 EVM 체인에서 같으므로 EVM 체인만 늘릴 때는 그대로 쓴다.
- Solana 등은 지갑과 주소가 따로 필요하다. 그때 지갑을 별도 테이블로 옮긴다: 계정, 네트워크 타입, Privy 지갑 ID, 주소. 계정과 네트워크 타입의 조합은 하나만 둔다.
- 잔고 API 의 최상위 `wallet_address` 는 EVM 지갑 주소로 남기고, 다른 타입의 주소는 필드를 더해 알려 준다. 기존 필드의 뜻은 바꾸지 않는다.
- 체인 간 swap 의 도착 체인이 비 EVM 이고 사용자에게 그 타입의 지갑이 없으면, 도착 주소는 주소록(FR-WAL-13)에서만 고른다.

### 17.5 P8 과 P9 의 경계

요구사항은 온체인 조건 퀘스트를 P8, 행동 구조를 P9 로 나눈다. 그대로 따로 설계하면 다음 문제가 생긴다.

- 지금 `participations` 는 퀘스트 진행과 실행 기록(시도, Privy 거래 ID, 가스)을 함께 가진다.
- P8 에서 "거래를 우리가 보내지 않아도 완료" 를 넣으려면 이 둘을 나눠야 한다. "대신 실행" 버튼(FR-QST-10)도 행동에 연결된다.
- P9 에서 행동 테이블을 만들면 P8 에서 옮긴 운영 데이터를 **한 번 더** 옮긴다.

그래서 **P8 에서 행동 테이블 두 개를 먼저 만들고 지금의 1등급 실행을 옮긴다.** P9 는 여기에 2등급 입력, 한도, 통계, 킬스위치를 더한다. 사용자에게 보이는 기능의 단계는 바뀌지 않는다.

### 17.6 실행 순서

모든 행동이 같은 순서를 지난다. 단계가 올라가면 칸이 채워질 뿐 순서는 바뀌지 않는다.

| 순서 | 하는 일 | 1등급 (P8) | 2등급 (P9) | 3등급 (P10~) |
|---|---|---|---|---|
| 1 | 호출자, scope, 경로별 최대 등급 | O | O | O |
| 2 | 입력 검증·정규화 | 입력 없음 | 스키마와 상한 | 토큰·주소·체인 목록 |
| 3 | 등급 판정 | 고정 | 고정 | 입력에 따라 |
| 4 | 킬스위치, 한도 예약, 대납 한도 | 지금의 스위치·예산 | O | O |
| 5 | 미리보기·시뮬레이션 | Privy 내장 | O | `terms` 를 만듦 |
| 6 | 승인 | 가입 때 1회 | 가입 때 1회 | 건별 |
| 7 | 서명 직전 재검사: 스위치, 한도, `to`·`spender` 허용 목록, 거래 해시 = 승인한 해시 | 허용 목록 | O | O |
| 8 | 서명 | 서버 위임 | 서버 위임 | 사용자 (D-20) |
| 9 | 추적과 완료 판정 | O | O | 체인·어댑터별 |

approval 해제(P11)는 위험을 줄이는 행동이라 4·7 에서 킬스위치만 건너뛴다(FR-OPS-05 ⑤).

### 17.7 단계별로 정할 것과 막는 조건

| 단계 | 그 단계에서 정할 것 | 먼저 확인할 것 |
|---|---|---|
| P7 | §18 | device flow 시험 (A2-07 ①) |
| P8 | §19 | A2-02, A2-06, RPC 의 로그 조회 범위 제한 (모두 확인, §19.2) |
| P9 | 한도 수치, 2등급 입력 스키마, 통계 항목 | A2-02 |
| P10 | `terms` 형식, 웹 확인 화면, 사용자가 서명했는데 브라우저가 결과를 알려 주지 못했을 때 거래를 찾는 방법, MCP | A2-03, A2-06, A2-07 ②③ |
| P11 | 체인 간 어댑터 선택, 도착 확인 | 테스트넷이 있는 어댑터 |
| P12 | USD 환산, 프리셋 금액, SODAX 허용 목록 감시 | 법률 검토, A2-01, A2-02, A2-05 |

**A2-02 와 A2-06 은 P8 설계 전에 시험한다** (2026-12-24 결정). 결과를 쓰는 단계는 P9, P10 이지만, A2-06 의 "approve 와 스왑에 창이 몇 번 뜨는가", "대납을 어떻게 보내는가" 는 §17.4 의 거래 모델에, A2-02 는 2등급의 범위에 영향을 준다. 둘 다 테스트넷 시험이고 운영에 영향이 없다. **둘 다 끝났다(§17.9, §17.10).**

**잔고·거래 내역을 다루지 못하는 에이전트 (2026-12-24, §18.10)**: 뮤즈는 한국 사용자의 잔고와 거래 내역을 조회·전달하지 않는다고 답했다. P9·P10 설계는 이런 에이전트도 쓸 수 있어야 한다.

- 에이전트가 잔고를 몰라도 행동을 요청할 수 있게 한다. 잔고 확인은 서버가 한다.
- 잔고 부족(`insufficient_gas` 등), 행동 이력, 결과 금액은 우리 웹에서도 모두 볼 수 있게 하고, API 응답에 그 화면의 주소를 함께 준다.
- 행동 결과는 성공·실패만으로도 쓸 수 있게 하고, 금액이 필요 없는 상태 조회와 이력 조회를 나눈다.
- 스왑·전송은 잔고와 다르게 취급한다. 뮤즈의 답(2026-12-24, 말로만 확인. 실제 호출은 P9 의 금액 지정 모의 스왑에서 처음 시험한다):

| 요청 | 뮤즈의 답 | 설계와의 관계 |
|---|---|---|
| 준비는 에이전트, 확인·서명은 웹에서 사용자 | 가장 무리 없이 가능 | 3등급의 기본 방식(D-19, D-20)과 같다. 바꿀 것 없음 |
| 테스트넷 스왑·전송 실행 | 토큰·금액·받는 주소를 사용자가 명시하면 호출할 가능성이 높다. 실행 전 확인과 중복 실행 방지가 필요 | 2등급(P9), 멱등 키(§17.4) |
| 메인넷에서 직접 실행 | 보장할 수 없다. 준비까지만 | P12 의 기본·완화 프리셋(에이전트 화면 승인 + 서버 서명)은 뮤즈에서 쓰지 못할 수 있다. P12 전에 다시 판단한다 |
| 실행 API 의 응답 | 잔고를 넣지 말고 상태와 오류 코드만 | 위의 조건과 같다. 잔고 부족은 실행 단계에서 서버가 거절한다 |

**등급 규칙 정리 (2026-12-24, 사용자 확정)**: A2-02 가 통과해 모의 스왑의 금액 지정은 **2등급**이다. 1회 금액을 정책이 막기 때문이다. §4.2 의 등급 규칙은 요청 1건의 조건에만 적용하고, 누적 한도는 서버가 맡으며 등급을 올리지 않는다. 네이티브 자산을 보내는 거래를 서버 서명으로 하지 않는 것(D-20)은 유지하고 P12 에서 다시 판단한다.

### 17.8 요구사항 연결 (P8~P12)

| 요구사항 | 이 절의 위치 | 상세 설계 |
|---|---|---|
| FR-QST-03, FR-QST-08, FR-QST-09, FR-QST-10, FR-QST-11 | §17.2, §17.5 | P8, §19 |
| FR-WAL-09, FR-WAL-10, FR-WAL-11, FR-INT-13, FR-OPS-04, FR-OPS-05, FR-OPS-06, NFR-PRV-03, NFR-REL-03, NFR-SEC-02, NFR-SEC-10 | §17.3, §17.4, §17.6 | P9 |
| FR-WAL-03, FR-WAL-04, FR-INT-10, NFR-SEC-01 | §17.3 V-07, §17.6 | P9, P10, P12 |
| FR-INT-09, FR-INT-11, FR-WAL-08, FR-WAL-12, FR-WAL-13, FR-WAL-14, FR-WAL-17, FR-WAL-18, FR-WAL-19, FR-PTN-02, FR-PTN-03, NFR-SEC-07, NFR-SEC-08, NFR-SEC-09, NFR-REL-04 | §17.3, §17.4, §17.6 | P10 (FR-WAL-17, FR-PTN-02 는 P12 에도) |
| FR-WAL-15, FR-WAL-16 | §17.4, §17.6 | P11 |

### 17.9 A2-06 시험 결과: 사용자 서명 (2026-12-24)

시험 화면은 `test/live/user-sign/` 이고 운영과 다른 Vercel 프로젝트, 다른 Privy 앱을 쓴다. 사용자가 Android 휴대폰의 Slack 에서 링크를 열어 로그인하고 직접 눌렀다. 결과는 서버 로그와 체인 영수증으로 확인했다. 한 사람이 한두 번씩 한 시험이라 소요 시간은 참고용이다.

| 시험 | 가스 | 결과 | Privy 창 |
|---|---|---|---|
| A. 브라우저가 Privy API 요청 하나에 서명하고 서버가 전달 | 서비스 | 성공, 7~8초 | 0 |
| B. A 와 같은 방식으로 `approve` + 스왑을 한 묶음으로 (`wallet_sendCalls`) | 서비스 | 성공, 6~7초 | 0 |
| C. 로그인 토큰을 서버에 넘겨 서버가 서명 (`user_jwts`) | 서비스 | 성공, 5~7초 | 0 |
| D. Privy 창으로 스왑 | 사용자 | 성공 | 1 |
| E. Privy 창 없이 브라우저가 전송 | 사용자 | 성공, 약 1초 | 0 |
| F. Privy 창으로 `approve` + 스왑 | 사용자 | 성공 | 2 |
| G. Privy 창에서 거절 / H. 창 닫기 | 사용자 | 둘 다 `4001 The user rejected the request` | 1 |
| I. 20초 견적을 Privy 창에 띄워 둔 채 만료시키고 승인 | 사용자 | **전송됨** (52초) | 1 |
| J. 브라우저가 거래에 서명하고 서버가 검사한 뒤 전송 | 사용자 | 성공, 약 1초 | 0 |
| X1. 만료된 견적을 서버에 보냄 | 서비스 | 우리 서버가 거절 | 0 |
| X2. 만료된 서명을 Privy 에 보냄 | 서비스 | 5초, 30초, 1분, 5분, 1시간 지난 것은 401 `The request has expired`. **약 2초 지난 것은 전송됨** | 0 |
| X3. 서명한 뒤 거래 내용을 바꿈 | 서비스 | Privy 가 401 로 거절 | 0 |

**알게 된 것**

- 거래 내용은 A 방식이면 Privy 가 지켜 준다. 서버가 서명 뒤에 바꾸면 거절된다(X3). C 방식은 서버가 서명하므로 이 보호가 없다. 서버가 사용자가 본 것과 다른 거래를 만들 수 있는 구조다(실제로 보내 보지는 않았다).
- 만료는 우리 서버가 지켜야 한다. Privy 의 `privy-request-expiry` 는 몇 초를 봐 주고(문서에 없음), 브라우저가 바로 보내는 거래(D, E, F)는 서버를 거치지 않아 막을 곳이 없다.
- 거절과 창 닫기는 같은 오류라 둘 다 "사용자가 취소함" 으로만 기록할 수 있다.
- Privy 승인 창(캡처로 확인)은 우리가 넣은 제목, 설명, 승인 버튼 문구를 한국어로 크게 보여 준다. 나머지는 영어다(`To`, `Network`, `Estimated fee`, `View raw`, 거절은 `Not now`). 무엇을 얼마에 바꾸는지는 **우리가 넣은 설명에만** 있고, Privy 가 직접 보여 주는 것은 줄인 주소, 네트워크, 수수료뿐이다. 우리가 넘긴 컨트랙트 이름(`contractInfo.name`)은 보이지 않았다. 견적 만료도 표시되지 않고, 테스트넷 잔고와 수수료가 달러로 나온다. 그래서 우리 화면보다 더 알려 주는 것이 거의 없다.

**결정 (2026-12-24, 사용자 확정)**

| 가스를 내는 쪽 | 방식 |
|---|---|
| 서비스 (테스트넷) | **A**. `approve` 가 필요하면 B 처럼 묶는다. 로그인 토큰을 넘기는 C 는 쓰지 않는다 |
| 사용자 (메인넷) | **J**. 서버가 서명된 거래의 서명자, 체인, `to`, calldata, `value`, 최대 가스비, 만료를 확인한 뒤 보낸다 |

- 어느 쪽이든 내용은 우리 화면이 `terms` 로 보여 주고(FR-WAL-18), Privy 창은 띄우지 않으며, 만료·한도·스위치는 서버가 보내기 직전에 다시 검사한다(V-08).
- 거래 모델(§17.4)에 주는 영향: 묶어 보내면 `approve` 와 스왑이 **tx 하나**가 된다. `wallet_action_txs` 의 역할에 묶음을 나타내는 값이 필요하고, 완료는 tx 성공이 아니라 그 안의 이벤트로 판정한다. J 는 거래마다 서명하므로 지금 모델 그대로 두 행이다.
- J 로 보내면 서버가 전송 전에 tx 해시를 안다. "서명했는데 브라우저가 결과를 알려 주지 못한" 경우(§17.7 P10)가 줄어든다.

**시험하지 않은 것**: J 로 두 거래를 연달아 서명하기, iPhone, Slack 이 아닌 앱(피클·뮤즈)에서 연 링크, MFA 를 등록한 사용자, 메인넷.

### 17.10 A2-02 시험 결과: Privy Wallet policy 의 calldata 조건 (2026-12-24)

스크립트는 `test/live/spike/calldata-policy.ts` (`pnpm spike:policy setup·sign·send·batch·value·cleanup`) 다. 운영과 같은 Privy 앱에 시험용 signer, 정책, 빈 지갑을 따로 만들어 쓰고, 끝난 뒤 signer 와 정책을 지웠다. 운영 정책은 그대로인 것을 `pnpm spike:privy inspect` 로 확인했다. Privy 는 시뮬레이션을 정책보다 먼저 하므로, 거절 사례는 모두 **체인에서는 성공할 거래**로 골랐고 `policy_violation` 만 거절로 셌다. 67건 중 결과를 미리 정해 둔 61건이 모두 예상대로였다.

| 조건 | 허용된 것 | 거절된 것 |
|---|---|---|
| `approve` 의 spender, 금액 상한 | 상한과 같은 금액, 더 작은 금액, 0(해제) | 상한 + 1, 10배, 무제한, 다른 spender |
| 금액 형식 (10진, hex, 100e18) | 상한까지 | 100e18 + 1 wei 도 정확히 거절 |
| 함수 | `approve` | 인자 배치가 같은 `transfer`, `increaseAllowance`, 빈 calldata, 함수 선택자만 |
| `in` 목록, `function_name` | 목록 안, 지정한 함수 | 목록 밖, 다른 함수 |
| 구조체 안의 값 (`exactInputSingle.params.amountIn`) | 상한까지 | 상한 + 1, 다른 받는 주소 |
| 모의 스왑 금액 (정책 5, 컨트랙트 100) | 5 | 5 + 1 wei, 50 |
| 묶음 (`wallet_sendCalls`) | 두 호출 모두 범위 안 | **호출 하나라도** 범위 밖, 허용 목록 밖 호출을 끼워 넣음 |
| `value` | 상한까지 | 상한 + 1 wei. 단건, 묶음, 서명만 하는 요청 모두 |

**정책을 쓸 때 지킬 것**

- **허용 규칙으로만 쓴다.** 넓게 허용하고 거부(DENY) 규칙으로 막으면, 조건이 가리키지 않는 다른 함수(`increaseAllowance` 무제한)가 통과한다.
- 메서드마다 규칙이 따로다. `eth_sendTransaction` 규칙만 있으면 묶음 전송은 거절되고 그 반대도 같다. 묶음을 쓰려면 `wallet_sendCalls` 규칙을 넣는다.
- 인자 뒤에 남는 바이트가 붙은 calldata 는 통과한다. 막으려면 `data_byte_length` 를 함께 고정한다(지금 운영 정책의 방식).
- 주소는 정책에 소문자로 적어도 같은 주소로 본다.

**설계에 주는 의미**

- 2등급(P9)의 **1회 금액 상한은 정책으로 강제할 수 있다.** 서버 코드에 버그가 있어도 상한을 넘는 거래는 서명되지 않는다.
- 하루 누적 한도와 사용자별 한도는 서버가 맡는다(FR-WAL-09). 정책은 모든 사용자에게 같은 상한을 준다.
- D-20 (a)(메인넷 소액의 서버 서명)의 두 조건 중 하나를 채웠다. 남은 것은 체인별 정책(A2-01)이다.

**시험하지 않은 것**: 누적 집계 조건(문서에는 있지만 `eth_signTransaction`, `eth_signUserOperation` 에만 적용된다고 돼 있다), 배열 인자, 메인넷, 잔고가 있는 지갑에서 대납 없이 value 를 보내는 경우.

---

## 18. P7 설계: 잔고 조회, 체인 설정, scope 분리

> **상태: 잔고 조회·체인 설정·`wallet:read` 운영 배포 (v0.2.0, 2026-12-24).** FR-INT-14(§18.7)는 v0.2.1 로 배포했다(2026-12-24). 같은 날 피클로 연결과 SC-05 를 확인해 P7 의 완료 조건을 채웠다. 구현하면서 바뀐 점은 §18.10 에 있다.

### 18.1 범위

| 요구사항 | 내용 | 설계 |
|---|---|---|
| FR-WAL-06 (Must) | 여러 체인의 네이티브·ERC-20 과 우리 배지 NFT 잔고 조회. 조회 시각 표시, 짧은 캐시 | §18.3, §18.4, §18.6 |
| FR-WAL-07 (Must) | 지원 체인을 설정으로 관리: RPC, 탐색기, 허용 등급 | §18.2 |
| FR-INT-12 (Must) | scope 분리: `wallet:read`. `wallet:execute` 는 P9 | §18.5 |
| FR-INT-14 (Should) | Poppy 를 지원하지 않는 에이전트의 입구 | §18.7. device flow. v0.2.1 운영 배포, 피클로 확인(2026-12-24, §18.10) |
| NFR-OPS-03 | 외부 API 한도 감시 | §18.4 |

여러 단계가 함께 쓰는 결정은 §17 을 따른다. 온체인 실행은 바뀌지 않는다. 퀘스트 템플릿, Privy Wallet policy, 서명자, 가스 대납은 지금 그대로다. DB 마이그레이션도 없다(FR-INT-14 는 제외. `0007`, §18.7.6).

### 18.2 지원 체인 설정 (FR-WAL-07)

`config/chains.ts` 와 `config/tokens.ts` 에 둔다. 코드와 함께 검토·배포하므로 관리 화면은 만들지 않는다.

```ts
interface ChainBase {
  key: string                // 'base-sepolia'. API 와 DB 의 식별자 (V-01)
  name: string
  testnet: boolean
  privyName: string          // Privy 잔고 API 의 chain 값
  explorerUrl: string
  defaultRpcUrl: string      // env 로 바꿀 수 있다
  allowedGrades: (1 | 2 | 3)[]   // 실행을 허용하는 등급. [] 이면 조회만
}

export interface EvmChainConfig extends ChainBase {
  networkType: 'evm'
  chainId: number            // EIP-155. EVM 에만 있다
}

// 비 EVM 은 필요한 단계에서 타입을 더한다: EvmChainConfig | SolanaChainConfig
export type ChainConfig = EvmChainConfig

export interface TokenConfig {
  chain: string              // ChainConfig.key
  symbol: string             // 같은 체인에서 고유 (V-02)
  type: 'native' | 'erc20' | 'erc721'
  decimals: number
  address: Address | null    // native 는 null, 배지는 기존 env 에서 온다
  privyAsset: string | null  // null 이면 RPC 로 읽는다
}
```

거래 가능 여부와 가스 부담 주체는 실행이 생기는 단계(P9, P10)에서 필드로 더한다. 쓰지 않는 필드를 미리 만들지 않는다.

| 키 | 네트워크 타입 | chain id | `allowedGrades` | 자산 | NFT |
|---|---|---|---|---|---|
| `base-sepolia` (기본) | `evm` | 84532 | `[1]` | ETH, USDC | AQB 배지 |
| `arbitrum-sepolia` | `evm` | 421614 | `[]` (조회만) | ETH, USDC | 없음 |

- 두 번째 체인을 Arbitrum Sepolia 로 한 이유: Privy 잔고 API 가 지원하고(2026-12-24 실측), 메인넷 후보인 Arbitrum 의 테스트넷이며, A2-01(체인별 Privy Wallet policy) 확인에도 테스트넷 2개가 필요하다.
- **설정은 실행 권한을 넓히지 못한다.** 실행기와 Privy Wallet policy 의 `84532` 상수는 그대로 두고 설정에서 읽지 않는다. `allowedGrades` 가 비어 있지 않은 체인이 Base Sepolia 하나뿐인지 테스트로 고정한다. 이 테스트는 P9 이후 의도적으로 바꾼다.
- RPC: Base Sepolia 는 지금의 `RPC_URL`, `RPC_URL_FALLBACK` 을 쓴다. 다른 체인은 `defaultRpcUrl` 을 쓴다. P7 에서 RPC 로 읽는 것은 배지뿐이라 Arbitrum Sepolia 의 RPC 는 아직 호출되지 않는다. 그래서 바꿔 쓰는 환경 변수 `RPC_URL_<체인 키>`(예: `RPC_URL_ARBITRUM_SEPOLIA`)는 그 RPC 를 처음 쓰는 단계에서 더한다.
- 코드 곳곳에 직접 쓴 체인 이름과 탐색기 주소(`me.ts`, `quests/service.ts`, `quests/participation.ts`, `/me` 와 퀘스트 화면)를 이 설정에서 읽게 바꾼다. API 응답 값은 달라지지 않는다.

### 18.3 잔고 API (FR-WAL-06, UC-08)

`GET /api/v1/wallet/balances`, scope `wallet:read`, Poppy Session 필요.

- `chain`(선택, 반복 가능): 체인 키(`base-sepolia`). 없으면 설정의 모든 체인. 지원하지 않는 값은 `400 invalid_request` 이고, 설명에 지원하는 키를 적는다.
- 다른 사람의 지갑은 조회할 수 없다. 지갑은 토큰의 계정에서만 정하고, 주소를 입력으로 받지 않는다.

```jsonc
// WalletBalances
{
  "wallet_address": "0x…",
  "balances": [
    { "chain": { "key": "base-sepolia", "id": 84532, "name": "Base Sepolia", "testnet": true },
      "type": "native",              // "native" | "erc20" | "erc721"
      "symbol": "ETH",
      "contract_address": null,
      "amount": "0.0125",            // 사람이 읽는 값. 문자열
      "raw_amount": "12500000000000000",
      "decimals": 18 },
    { "chain": { "key": "base-sepolia", "id": 84532, "name": "Base Sepolia", "testnet": true },
      "type": "erc721", "symbol": "AQB", "contract_address": "0x…",
      "amount": "1", "raw_amount": "1", "decimals": 0 }
  ],
  "unavailable": [                   // 지금 읽지 못한 자산. 0 이라는 뜻이 아니다
    { "chain": { "key": "arbitrum-sepolia", "id": 421614, "name": "Arbitrum Sepolia", "testnet": true }, "symbols": ["ETH", "USDC"] }
  ],
  "fetched_at": "2026-12-24T03:00:00.000Z"   // balances 중 가장 오래된 조회 시각
}
```

- **0 도 보여 준다.** 설정한 자산은 잔고가 0 이어도 `balances` 에 넣어, 에이전트가 "없음" 과 "모름" 을 구별하게 한다.
- 금액은 문자열이다. JSON 숫자로 주면 18자리 값의 정밀도가 깨진다. `amount` 는 `raw_amount` 와 `decimals` 로 우리가 계산한다.
- `testnet: true` 와 OpenAPI 설명으로 테스트넷 자산에 가치가 없다는 것을 알린다. 법정화폐 환산은 제공하지 않는다(Privy 는 메인넷만 지원한다).
- 일부만 읽었으면 `200` 과 `unavailable`, 하나도 못 읽었으면 `503 temporarily_unavailable` + `Retry-After: 10` 이다.
- 응답의 `chain.id` 는 기존 퀘스트 API 와 같은 EVM chain id 이고, 비 EVM 체인이 생기면 `null` 이 된다.
- 기존 `GET /me` 는 바꾸지 않는다.

### 18.4 조회 방식, 캐시, 한도

```mermaid
sequenceDiagram
  participant A as 에이전트 / 웹 /me
  participant S as 잔고 서비스
  participant P as Privy 잔고 API
  participant R as Base Sepolia RPC
  A->>S: 잔고 요청 (계정, 체인 목록)
  alt 15초 안의 결과가 있음
    S-->>A: 저장된 값과 그 조회 시각
  else 없음
    par 체인마다 1회
      S->>P: GET /v1/wallets/{id}/balance?chain=…&asset=eth&asset=usdc
      P-->>S: raw_value, decimals
    and 배지
      S->>R: balanceOf(지갑)
      R-->>S: 개수
    end
    S-->>A: 합친 결과 + 읽지 못한 자산
  end
```

- 구현 위치는 `src/server/wallet/balances.ts` 다. 에이전트 API 와 웹 화면이 같은 함수를 쓴다. 함수는 요청 객체가 아니라 호출자 정보(V-04)를 받으므로, FR-INT-14 와 MCP 입구가 생겨도 그대로 쓴다. 캐시를 건너뛰고 새로 읽는 선택지를 둔다(V-09). P7 의 API 에는 노출하지 않는다.
- **Privy 는 체인마다 따로 부른다.** 한 번에 여러 체인을 물을 수 있지만, 하나라도 잘못되면 요청 전체가 400 이라 정상 체인까지 못 읽는다. 배지는 Privy 가 ERC-721 을 지원하지 않아 RPC 로 읽는다(2026-12-21 실측).
- 제한 시간은 호출마다 5초이고 자동 재시도는 없다.
- **응답을 그대로 믿지 않는다.** 요청한 자산이 빠졌거나, 소수 자릿수가 설정과 다르거나, 값이 0 이상의 정수가 아니면 그 자산은 `unavailable` 로 두고 오류 로그를 남긴다. 0 으로 바꾸지 않는다.
- 캐시는 **함수 인스턴스 메모리, 15초**, 키는 지갑·체인·읽는 곳(Privy, RPC)이다. 배지 조회만 실패하면 Privy 결과는 캐시에 남는다. 실패는 저장하지 않고, 같은 키의 동시 요청은 한 번만 부른다. 잔고를 DB 에 저장하지 않으므로 개인정보 보관 항목이 늘지 않고 마이그레이션도 없다. 인스턴스가 여러 개면 각각 부르지만 아래 한도가 막는다. 거래가 끝난 직후 최대 15초 동안 이전 값이 보일 수 있고, `fetched_at` 으로 알 수 있다.
- 한도: `balancesPerAccount` 계정당 30회/분을 `config/limits.ts` 에 더한다. 캐시에 없어 외부를 부를 때만 센다. 웹 화면은 퀘스트가 진행 중일 때 5초마다 새로 고치는데, 이 규칙이면 사용자가 한도에 걸리지 않는다.
- 감시(NFR-OPS-03): Privy 응답의 `x-ratelimit-remaining` 이 한도의 20% 아래면 `[wallet]` 경고 로그를 남긴다. 실측 한도는 1,000회이고 창은 약 10초로 보인다(2026-12-24, 문서로는 확인하지 못했다). Privy 가 429 를 주면 해당 체인을 `unavailable` 로 답한다. 호출 수는 기존 시간별 사용량 집계(`withUsage`)로 본다.
- 테스트 모드: `WALLET_PROVIDER=fake` 면 가짜 잔고 공급자를 쓰고, `ANVIL_RPC_URL` 이 있으면 Base Sepolia 의 네이티브 잔고와 배지를 Anvil 에서 읽는다. 운영에서는 지금처럼 이 변수들이 있으면 기동이 실패한다.

### 18.5 scope (FR-INT-12)

| scope | 허용하는 것 | changes | personal_data | 게시 시점 |
|---|---|---|---|---|
| `wallet:read` | 지원 체인의 지갑 잔고. 나중에 행동 이력(P9~) | none | true | P7 |
| `wallet:execute` | 행동 실행. 3등급은 건별 승인이 추가로 필요 | irreversible | false | 첫 실행 기능과 함께 (P9, §18.9) |

- `profile:read` 의 지갑 주소는 그대로 둔다. 빼면 이미 연결된 에이전트의 `/me` 가 깨진다.
- **이미 연결된 에이전트**(뮤즈 등)의 토큰에는 `wallet:read` 가 없다. 자동으로 더해 주지 않는다. 사용자가 동의한 적이 없는 권한이기 때문이다. 잔고를 부르면 `403 insufficient_scope` 와 `scope="wallet:read"` 를 받고, 에이전트는 필요한 scope 전부로 다시 로그인을 요청한다(규격 §5.4, §7). 사용자는 동의 화면을 한 번 더 본다. 그동안 기존 기능은 계속 된다.
- `SCOPES` 배열이 발견 문서, OAuth 메타데이터, OpenAPI, 동의 화면의 공통 출처라 한 곳에 더하면 모두 바뀐다. 동의 화면 문구는 한·영 사전에 더한다.
- 설명(영어): "See the balances of your agent-quest wallet on the supported networks. Needed to tell you what is in your wallet. Cannot move anything."

### 18.6 화면

- `/{lang}/me`: 지갑 주소 아래에 잔고를 체인별로 보여 준다. 자산, 수량, "테스트넷" 표시, 조회 시각(KST)이 있다.
- 잔고는 별도 `Suspense` 로 불러온다. Privy 가 느리거나 멈춰도 포인트와 퀘스트는 바로 보인다.
- 읽지 못한 자산은 "지금 불러올 수 없음" 으로 표시한다. 0 으로 보이면 안 된다.
- 브라우저 조작형 에이전트용으로 `data-balance-chain`, `data-balance-symbol`, `data-balance-amount` 를 붙인다(§8.5).
- `/docs/agents` 에 잔고 조회 방법과 `wallet:read` 를 더한다.

### 18.7 Poppy 를 지원하지 않는 에이전트의 입구 (FR-INT-14): device flow

시험용 서버(`test/live/device-flow/`, 2026-12-24 에 https://device-flow-test.vercel.app 로 배포)로 A2-07 ① 을 먼저 확인한다. 계정도 자산도 없는 별도 서비스이고, agent-quest 코드와 이어져 있지 않다. 요구사항 v2.0 의 개발이 끝날 때까지 지우지 않고 둔다(2026-12-24, 사용자 결정).

| 확인할 것 | 판정 방법 |
|---|---|
| OpenAPI 를 읽고 device flow 를 시작하는가 | 서버 로그의 `device_started` |
| 사용자에게 링크와 코드를 보여 주는가 | 대화 화면 |
| 승인할 때까지 기다리거나, 승인했다고 말하면 이어서 토큰을 받는가 | 로그의 `token_poll` 결과와 횟수 |
| 받은 토큰으로 로그인이 필요한 조회를 하는가 | 승인 화면에만 나오는 확인 번호를 에이전트가 맞게 답함 |
| 상태를 바꾸는 호출(메모 저장)도 하는가 | 다시 조회했을 때 메모가 바뀜 |
| 새 대화에서도 토큰을 쓰는가 | 새 대화에서 조회 |

| 결과 | 다음 |
|---|---|
| 조회까지 됨 | device flow 로 설계한다. API 키는 열지 않는다(D-29) |
| 코드 표시, 대기, 토큰 사용 중 하나가 안 됨 | 개인 API 키로 설계한다. 다만 임의 헤더를 보내지 못하는 것이 원인이면 API 키도 안 되므로 입구를 미룬다 |

**시험 결과 (2026-12-24, 피클): 통과. device flow 로 설계하고 API 키는 열지 않는다.** 서버 로그와 대화 화면을 맞춰 보았다.

| 확인한 것 | 결과 |
|---|---|
| 시작, 링크·코드 표시 | 됨. OpenAPI 를 읽고 스스로 시작했다 |
| 승인 대기 | 됨. 약 5초 간격으로 스스로 물었다. 승인했다고 말하지 않아도 이어서 진행했다 |
| 조회, 상태 변경 | 됨. 가짜 자산(DEMO)의 잔고 조회를 거절하지 않았다. 실제 지갑 잔고도 되는지는 확인하지 않았다 |
| 토큰 재사용 | **부탁해야 된다.** 부탁하지 않으면 작업이 끝날 때 버려서, 3분 뒤 요청에도 새 승인을 요구했다. 보관을 부탁하자 자체 비밀 보관소(볼트)에 저장했고, 3분 30초 뒤 새 승인 없이 같은 연결로 조회했다. 이때 요청에 보관소 항목의 이름을 적어 주었다. 이름 없이도 스스로 찾아 쓰는지는 확인하지 않았다 |

시험에서 나온 설계 조건:

- 토큰 응답과 에이전트 안내에 "만료될 때까지 비밀 보관소에 저장하고 다시 쓴다" 를 적는다. 그래도 버리는 에이전트가 있으므로 작업마다 다시 승인받아도 쓸 만해야 한다. 같은 에이전트의 연결이 여러 개 쌓일 때 목록과 철회를 어떻게 보여 줄지도 정한다.
- 피클의 링크 미리보기(`pickle-link-preview`)가 승인 링크를 사용자보다 먼저 연다. 링크를 여는 것(GET)만으로 승인되거나 코드가 소모되면 안 된다.
- 승인 직후 다른 브라우저가 같은 링크를 다시 연 일이 두 번 있었고 400 이 나왔다. 처리된 링크에는 오류 대신 "이미 처리된 요청" 안내를 보여 준다.

**상세 설계 (2026-12-24, 사용자 확정)**. 근거는 RFC 8628, RFC 10027(BCP 247), Poppy 규격 §4.3·§5.3·§7 원문이다.

#### 18.7.1 흐름

```mermaid
sequenceDiagram
  autonumber
  actor U as 사용자
  participant A as 에이전트
  participant S as agent-quest API
  participant W as 승인 화면 /device
  U->>A: agent-quest 에서 내 잔고 알려줘
  A->>S: POST /api/v1/device/code (client_id, agent_name, scope)
  S-->>A: device_code, user_code, 링크, 600초, 간격 5초
  A-->>U: 링크와 코드
  U->>W: 링크 열기 (여는 것만으로는 아무 일도 없음)
  W-->>U: Google 로그인, 계정이 없으면 가입
  U->>W: 권한과 기간을 고르고 승인
  loop 5초마다
    A->>S: POST /api/v1/device/token (device_code)
    S-->>A: authorization_pending
  end
  A->>S: POST /api/v1/device/token (device_code)
  S-->>A: access_token, expires_in, 보관 안내
  A->>S: GET /api/v1/wallet/balances (Bearer 토큰)
  S-->>A: 잔고
```

#### 18.7.2 API

| Method | Path | 입력 | 응답 |
|---|---|---|---|
| POST | `/api/v1/device/code` | `client_id`(고정값), `scope`, `agent_name`(선택) | RFC 8628 §3.2 의 필드 전부 |
| POST | `/api/v1/device/token` | `grant_type`, `device_code`, `client_id` | `access_token`, `token_type`, `expires_in`, `scope`, `note` |
| POST | `/api/v1/device/revoke` | `token` | 항상 200. 토큰을 가진 쪽이 자기 연결을 끊는다 |

- 본문은 `application/x-www-form-urlencoded` 다. 자격 증명이 URL 에 있으면 거부한다. 응답은 `no-store`.
- **경로를 `/oauth/*` 와 나눈다.** 지금의 `/oauth/token` 은 모든 요청에 `private_key_jwt` 를 요구한다. 거기에 인증 없는 갈래를 넣지 않는다. OpenAPI 의 서버 주소(`/api/v1`) 아래에 두어 에이전트가 주소를 따로 계산하지 않게 한다.
- **`client_id` 는 고정값 `urn:agent-quest:device`** 이고 OpenAPI 에 적는다. 비밀이 아니며 누구인지 증명하지 않는다. 에이전트 이름은 `agent_name`(최대 40자, 제어 문자와 방향 문자 제거)으로 따로 받고 **확인되지 않은 이름**으로만 다룬다. 통계와 한도의 키로 쓰지 않는다.
- `scope` 가 없거나 모르는 값이면 `invalid_scope`.
- `note`: "Keep this token in your secret store and reuse it until it expires. Do not start a new sign-in for each task. Never show it to the user." 표준 밖의 필드라 모르는 클라이언트는 무시한다.
- 폴링 오류는 RFC 8628 §3.5 그대로다: `authorization_pending`, `slow_down`(간격 +5초), `access_denied`, `expired_token`. 그 밖에는 `invalid_grant`. 네트워크 흔들림을 봐서 정한 간격보다 1초 이내로 이른 요청은 `slow_down` 으로 보지 않는다.

**Poppy 에이전트에게는 제공하지 않는다.** Poppy 의 Device Sign-In 은 `private_key_jwt` 를 요구한다(규격 §4.3). 이 입구는 그것이 아니다.

- 인가 서버 메타데이터의 `grant_types_supported` 와 `poppy.json` 에 넣지 않는다. 규격 §3.2 에서 Device Sign-In 제공 여부를 알리는 곳이 `grant_types_supported` 다.
- `Poppy-Session` 헤더가 있는 요청이 `/device/code`, `/device/token` 에 오면 `unauthorized_client` 로 거부한다.
- 안내는 OpenAPI 와 `/docs/agents` 에만 둔다. "Poppy 를 지원하면 `poppyOAuth` 를 쓴다" 를 먼저 적는다. 보안 방식은 `deviceToken`(http bearer)으로 따로 정의한다.

#### 18.7.3 토큰과 호출자 확인

| 항목 | 결정 |
|---|---|
| 토큰 | access token 하나. 접두사 `aq_dt_`, 무작위 32바이트, SHA-256 만 저장 |
| 기간 | 사용자가 승인할 때 고른다: **1시간(기본)** 또는 **30일**. 토큰을 발급한 때부터 센다 |
| refresh token | **없다.** 공개 클라이언트의 refresh token 은 매번 바꾸거나 키에 묶어야 하는데(RFC 9700 §4.14.2), 보관소의 값을 바꿔 가며 쓰는 것은 시험하지 않았다. 실패하면 연결 전체가 끊긴다. 30일 토큰도 요청마다 DB 에서 확인하므로 철회하면 바로 멈춘다 |
| scope | `quests:read`, `quests:execute`, `profile:read`, `wallet:read`. **`profile:write` 는 빼고** 요청하면 `invalid_scope` 로 답한다. 이 권한은 추천인을 한 번만 등록하는데, 속여서 승인받은 사람이 자기 추천 코드를 넣어 이득을 볼 수 있는 유일한 권한이다. 추천 코드는 웹 가입 때 넣는다 |

요청 확인은 `verifyPoppyRequest` 앞에 갈림길 하나를 둔 `verifyAgentRequest` 로 한다.

| 들어온 것 | 처리 |
|---|---|
| `aq_dt_` 토큰 | 기기 연결로 조회한다: 만료 전, 철회 전, `kind = 'device'`. 실패하면 `401 invalid_token` |
| `aq_dt_` 토큰 + `Poppy-Session` | `400 invalid_request`. 두 신원이 섞이면 누구의 요청인지 정할 수 없다 |
| 그 밖의 모든 요청 | **지금 코드 그대로.** `aq_at_` 토큰은 Session 없이 계정 기능을 쓸 수 없다 |

- 접두사만 믿지 않는다. 두 조회 모두 DB 의 `kind` 까지 확인하므로 서로의 토큰을 받을 수 없다.
- 규격 §5.3·§7 은 Session claim 을 쓰지 않는 API 가 OAuth 토큰만으로 계정 접근을 허용하는 것을 인정한다. 기기 연결은 Session claim 을 하나도 쓰지 않는다.
- 결과에 경로(`poppy` 또는 `token`)를 넣어 서비스 함수에 넘긴다(V-04). 허용 scope 는 상수 `DEVICE_SCOPES` 한 곳에서 정하고, 발급할 때와 조회할 때 모두 이 목록과 겹치는 것만 남긴다. 그래서 P9 에서 scope 를 더해도 자동으로 열리지 않는다.
- Session 도 토큰도 없는 계정 요청은 지금처럼 `400 invalid_session` 이다. 설명에 Poppy 를 쓰지 않는 에이전트용 안내 주소를 더한다.

#### 18.7.4 승인 화면 `/{lang}/device`

짧은 주소 `/device` 로 들어오면 지금의 언어 처리(`src/proxy.ts`)가 언어를 붙이고 쿼리를 유지한다.

| 상태 | 화면 |
|---|---|
| 코드 없음 | 코드 입력. 대소문자와 `-` 는 무시 |
| 로그인 전 | 로그인 버튼. 이름과 권한은 로그인한 뒤에 보여 준다 |
| 계정 없음 | 위임 동의와 가입. 끝나면 **같은 승인 화면으로 돌아온다.** 가입과 승인은 버튼을 따로 누른다. 돌아올 때 쓰는 값은 형식을 검사한 코드뿐이고 주소는 받지 않는다 |
| 대기 중 | 아래의 승인 양식 |
| 이미 처리됨 | "이미 처리된 요청입니다. 대화로 돌아가세요." 오류로 보이지 않게 한다 |
| 없거나 만료됨 | "코드를 찾을 수 없습니다. 에이전트에게 새 코드를 요청하세요." |

승인 양식:

- 에이전트가 적은 이름과 "확인되지 않은 이름" 표시, 코드, 요청한 지 몇 분 됐는지, 로그인한 계정.
- 요청한 권한 전부와 체크 상자, 되돌릴 수 없는 권한 표시(지금 동의 화면과 같은 부품), 기간 선택.
- 경고: "다른 사람이 보낸 링크라면 거부하세요. 승인하면 링크를 만든 쪽이 내 계정을 쓰게 됩니다."
- 필수 체크: "방금 내가 직접 에이전트에게 연결을 부탁했습니다."
- 승인과 거부를 같은 크기로 둔다(RFC 10027 §6.1.14).
- 승인한 뒤: "대화로 돌아가세요" 와 연결 관리 링크. 30일을 골랐으면 "이 토큰을 만료될 때까지 비밀 보관소에 저장하고 다시 써 줘" 문장과 복사 버튼을 보여 준다. 피클은 부탁해야 저장했다.

GET 은 아무것도 바꾸지 않는다. 승인과 거부는 Server Action(POST)이고, 매번 세션과 코드를 다시 확인한다. 그래서 링크 미리보기가 먼저 열어도 영향이 없다.

#### 18.7.5 위험 평가 (RFC 10027 §2)

**주된 위험**: 공격자가 연결을 시작하고 링크를 다른 사람에게 보내 승인을 받으면, 공격자가 그 사람 계정의 토큰을 얻는다. 화면의 코드와 공격자가 보낸 코드가 같으므로 **코드 대조로는 막지 못한다.**

| 얻을 수 있는 것 | 크기 |
|---|---|
| 지갑 주소, 잔고, 포인트, 퀘스트 기록 | 개인정보. 이메일과 이름은 API 에 없다 |
| 퀘스트 실행 | 정해진 테스트넷 거래뿐이다. 자산을 옮길 수 없고, 포인트는 피해자에게 쌓인다 |
| 추천인 등록 | 막음 (§18.7.3) |

| 방어 | 적용 |
|---|---|
| 짧고 한 번만 쓰는 코드 (§6.1.2, §6.1.3) | 10분, 1회 |
| 권한 제한, 짧은 토큰 (§6.1.9, §6.1.10) | `DEVICE_SCOPES`, 기본 1시간 |
| 한도 (§6.1.11) | §18.7.7 |
| 사용자 화면 (§6.1.14) | 경고, 필수 체크, 같은 크기의 거부 버튼 |
| 발견과 복구 (§6.1.6) | 연결 목록, 하나씩 또는 모두 해제, 감사 로그, 운영 스위치 |
| 근접 확인 (§6.1.1) | **쓸 수 없다.** RFC 는 이것을 포함하라고 권고(SHOULD)한다. 하지만 시험에서 피클은 미국 서버(`pdx1`)로, 사용자는 한국(`icn1`)으로 들어왔다. 정상 요청도 늘 멀리 떨어져 있다 |

RFC 10027 §6.2.1.5 는 민감하거나 값이 큰 자원에는 device flow 를 피하라고 한다. **지금은 테스트넷이고 자산을 옮길 수 없어서** 위 방어로 받아들인다. 속아서 승인하는 위험은 남는다.

위험이 커지기 전에 **계정에 묶인 연결 코드**를 더한다(RFC 10027 §6.1.15 의 응용). 사용자가 웹에 로그인해 연결 코드를 만들어 에이전트에게 주고, 그 코드로 시작한 요청은 **코드를 만든 계정만** 승인할 수 있다. 공격자가 자기 코드로 시작한 요청은 피해자가 승인할 수 없다. 대신 사용자는 대화 전에 웹에 먼저 들러야 한다. **메인넷 자산을 움직이는 기능(P12)은 이 방어 없이는 기기 연결에 열지 않는다.**

#### 18.7.6 데이터

마이그레이션 `0007`. 기존 행의 뜻은 바뀌지 않으므로 배포 전에 적용해도 지금 코드가 그대로 돈다.

| 테이블 | 변경 |
|---|---|
| `device_authorizations` (새로) | `device_code_hash`(PK), `user_code_hash`(유일), `agent_name`, `scopes`(요청), `created_at`, `expires_at`, `interval_sec`, `last_polled_at`, `decision`(`approved`·`denied`), `decided_at`, `account_id`(계정 삭제 시 함께 삭제), `approved_scopes`, `duration_sec`, `issued_at` |
| `oauth_grants` | `kind`(`poppy` 기본, `device`), `agent_name`, `expires_at` 추가. `kind = 'device'` 일 때만 `expires_at` 이 있다(CHECK). `revoked_reason` 에 `superseded` 추가 |
| `oauth_access_tokens` | 변경 없음 |
| `settings` | 키 `device_sign_in_disabled` 추가 |

- **연결(grant)은 승인할 때가 아니라 토큰을 줄 때 만든다.** 승인만 하고 에이전트가 가져가지 않은 요청이 연결 목록에 남지 않는다. 감사 로그 `agent.connected` 도 이때 남긴다.
- 발급은 한 트랜잭션이다. 요청 행을 잠그고(`FOR UPDATE`) 상태를 확인한 뒤 `issued_at IS NULL` 조건으로 UPDATE 하고, 이긴 요청만 grant 와 토큰을 만든다. 승인과 거부도 `decision IS NULL` 조건부 UPDATE 다.
- 만료 직전에 승인한 경우를 위해 토큰은 `expires_at` 뒤 60초까지 준다. 승인은 `expires_at` 까지만 받는다.
- 사용자 코드는 자음 20자 중 8자(RFC 8628 §6.1)다. 해시가 겹치면 다시 뽑는다.
- cron 이 만료된 뒤 하루가 지난 `device_authorizations` 를 지운다. 그동안은 "이미 처리됨" 과 `expired_token` 을 답할 수 있다.
- `client_id` 가 URN 이라 지금의 연결 목록 코드(`new URL(clientId)`)도 오류를 내지 않는다. 앞 버전으로 되돌려도 화면이 깨지지 않고, `aq_dt_` 토큰은 거부된다.

#### 18.7.7 연결 관리와 한도

`/me/agents` 에 "코드로 연결한 에이전트" 구역을 따로 둔다.

- 작업마다 새로 연결하는 에이전트가 있으므로 여러 줄이 생긴다. **이름으로 묶지 않고 연결마다 한 줄**로 보여 준다. 이름은 누구나 똑같이 적을 수 있어서, 묶으면 낯선 연결이 숨는다. 이름, 권한, 연결 시각, 마지막 사용, 만료 시각을 적고 만료된 연결은 숨긴다.
- 하나씩 해제와 "모두 해제" 가 있다. 해제는 연결 ID 와 로그인한 계정을 함께 조건으로 건다.
- 계정당 유효한 연결은 10개까지다. 넘으면 가장 오래 쓰지 않은 연결을 `superseded` 로 끊는다.
- 에이전트에게 줄 한 줄 요청(OpenAPI 주소 포함)과 복사 버튼을 둔다. Poppy 를 지원하지 않는 에이전트는 주소를 알려 줘야 찾는다.

| 대상 | 키 | 초기값 |
|---|---|---|
| 연결 시작 | IP | 60 회/시간 |
| 토큰 폴링 | IP | 600 회/분 (개별 요청은 `interval` 로 제한) |
| 틀린 사용자 코드 | IP, 로그인했으면 계정도 | 10 회/시간. 맞는 코드는 세지 않는다 |
| 기기 토큰 요청 | 연결 | 60 회/분 |
| 계정 API, 잔고, 참여, 대납 | account | 지금 값을 함께 쓴다. 연결을 늘려도 한도는 늘지 않는다 |

에이전트 서버는 IP 를 여러 사용자가 함께 쓰므로 IP 한도를 넉넉히 둔다. 운영자가 `device_sign_in_disabled` 를 켜면 새 연결, 토큰 발급, 기존 기기 토큰이 모두 멈춘다. Poppy 연결은 영향받지 않는다.

로그에는 `device_code`, 사용자 코드, 토큰을 남기지 않는다. 사용자 코드가 URL 에 있으므로 우리 로그는 경로만 적는다. 코드만으로는 토큰을 얻을 수 없다.

#### 18.7.8 구현 순서

마이그레이션과 토큰 저장 → 호출자 확인 갈림길 → `/device/*` API → 승인 화면과 가입 복귀 → 연결 관리 → OpenAPI·에이전트 안내 → 가짜 에이전트와 E2E → 배포 후 피클로 SC-05 확인.

피클 앱 안에서 연 링크로도 Google 로그인이 된다(2026-12-24 확인). 그래서 기본 브라우저로 여는 안내는 더하지 않는다.

#### 18.7.9 결정 (2026-12-24, 사용자 확정)

| # | 질문 | 결정 | 이유 |
|---|---|---|---|
| 1 | 속아서 승인하는 위험을 어디까지 막는가? | **지금은 §18.7.5 의 방어만 두고, 메인넷 실행 전에 계정에 묶인 연결 코드를 더한다** | 지금은 빼앗길 자산이 없다. 먼저 넣으면 토큰을 버리는 에이전트는 작업마다 웹에서 코드를 새로 받아야 한다 |
| 2 | 연결 기간 | **1시간(기본)과 30일 중 선택** | 속아서 승인해도 기본값이면 1시간 뒤 끝난다. 보관할 줄 아는 에이전트에게는 30일을 고른다 |
| 3 | 추천인 등록 권한 | **기기 연결에서는 뺀다** | §18.7.3. 웹 가입 때 넣을 수 있다 |

### 18.8 테스트와 완료 조건

| ID | 확인 |
|---|---|
| T-07-a | `wallet:read` 없는 토큰은 `403` 과 필요한 scope 를 받는다. 토큰이 없으면 `401` |
| T-07-b | 항상 토큰 계정의 지갑만 조회한다. 두 계정이 연달아 불러도 캐시가 섞이지 않는다 |
| T-07-c | 한 체인이 실패하면 다른 체인은 나오고 실패한 자산은 `unavailable` 이다. 모두 실패하면 `503` + 정수 `Retry-After` |
| T-07-d | 자산 누락, 다른 소수 자릿수, 잘못된 값을 0 으로 바꾸지 않는다 |
| T-07-e | 15초 안에는 외부를 다시 부르지 않고, 지나면 부른다. 실패는 캐시하지 않는다. 한도 초과는 `429` |
| T-07-f | 큰 값(18자리, 2^53 초과)이 정확하다 |
| T-07-g | 실행이 허용된 체인은 Base Sepolia 하나다. 설정을 바꿔도 실행기와 Privy Wallet policy 의 체인은 그대로다 |
| T-07-h | `aq_at_` 토큰은 Session 없이 거부되고, `aq_dt_` 토큰은 Session 과 함께 오면 거부된다. DB 의 `kind` 가 다르면 접두사가 맞아도 거부된다 |
| T-07-i | GET 으로 승인 화면을 여러 번 열어도 상태가 바뀌지 않는다. 로그인, 필수 체크, 권한 하나 이상이 없으면 승인되지 않는다 |
| T-07-j | 승인 전 `authorization_pending`, 빠르면 `slow_down`, 거부 `access_denied`, 만료 `expired_token`. 동시에 온 폴링 두 개 중 하나만 토큰을 받는다 |
| T-07-k | 요청하지 않은 scope, `profile:write`, 고를 수 없는 기간은 발급되지 않는다. 만료·해제·탈퇴·운영 스위치 뒤에는 토큰이 바로 멈춘다 |
| T-07-l | 다른 계정의 연결은 해제할 수 없다. 11번째 연결은 가장 오래 쓰지 않은 것을 끊는다. 이름의 HTML·제어 문자가 화면과 로그를 깨지 않는다 |
| T-07-m | 발견 문서와 인가 서버 메타데이터에 device flow 가 나오지 않는다. `Poppy-Session` 이 있으면 `unauthorized_client` 다 |
| T-07-n | 틀린 코드 한도, 로그에 코드와 토큰이 없음 |
| E2E (기기 연결) | 가짜 에이전트가 시작 → 새 사용자가 가입하고 같은 화면으로 돌아와 승인 → 잔고 조회 → 처리된 링크를 다시 열면 안내 → 해제 뒤 `401` |
| E2E | `/me` 에 잔고가 보이고, 잔고가 실패해도 나머지 화면이 나온다. 가짜 에이전트가 기존 연결 → `403` → 재동의 → 잔고 조회까지 한다 |

**완료 조건 (SC-05)**: 운영에서 실제 에이전트에게 한 줄로 물어 잔고를 답하고, 그 값이 탐색기와 같다. 뮤즈는 잔고 조회를 거절하므로(§18.10) 기기 연결이 배포되면 피클로 확인한다. 0 끼리 비교하면 증명이 안 되므로 **테스트 지갑에 테스트넷 ETH 와 USDC 를 조금 넣고** 확인한다. 2026-12-24 실측에서는 네이티브 잔고가 두 체인 모두 RPC 와 같았지만 값이 0 이었다.

구현 순서: 체인 설정과 상수 정리 → 잔고 서비스 → scope 와 API → 웹 화면 → 문서와 가짜 에이전트. FR-INT-14 의 순서는 §18.7.8 이다.

### 18.9 결정 (2026-12-24, 사용자 확정)

| # | 질문 | 결정 | 이유 |
|---|---|---|---|
| 1 | `wallet:execute` 를 언제 게시하는가? | **P9 에 첫 실행 기능과 함께** | 먼저 게시하면 아무 기능도 없는 "되돌릴 수 없는" 권한에 미리 동의를 받게 된다. 대신 에이전트가 P9 에서 동의를 한 번 더 받는다. 요구사항 FR-INT-12 의 단계도 고쳤다 |
| 2 | 메인넷 잔고도 보여 주는가? | **P7 에서는 뺀다** | 보여 주면 입금해도 된다는 뜻으로 읽히는데, P12 전에는 우리 서비스로 옮길 방법이 없다. 나중에 설정에 체인만 더하면 된다 |
| 3 | 체인 구성 | **Base Sepolia + Arbitrum Sepolia** | §18.2 |

### 18.10 구현 기록 (2026-12-24)

| 항목 | 내용 |
|---|---|
| 코드 | `config/chains.ts`, `config/tokens.ts`, `src/server/wallet/balances.ts`(캐시, 합치기, 값 검사), `src/server/wallet/balance-sources.ts`(Privy, 배지 RPC, 가짜), `src/server/api/wallet.ts`, `src/components/wallet/WalletBalances.tsx` |
| 설계와 다른 점 | **Privy 잔고는 SDK 대신 REST 로 직접 부른다.** `@privy-io/node` 0.43 은 목록을 `asset=eth,usdc` 로 합쳐 보내고 API 는 400 으로 거부한다. `asset=eth&asset=usdc` 는 된다 |
| 한도 | 한 요청이 체인 여러 개를 새로 읽어도 1회로 센다. 동시에 온 같은 요청은 하나의 호출을 함께 쓰고 추가로 세지 않는다 |
| 테스트 | 단위·통합은 `test/unit/wallet`, `test/integration/wallet-balances.test.ts`. E2E 는 `test/e2e/wallet.spec.ts`(기존 연결 → 403 → 재동의 → 조회, 잔고 실패 시 화면). 검증 로직 26곳을 뒤집어 모두 잡히는 것을 확인했다 |
| 실제 연동 | 스파이크 지갑으로 Privy 와 RPC 를 불러 두 체인의 ETH·USDC 와 배지 1개를 읽었다. ETH·USDC 는 모두 0 이라 SC-05 의 증명은 아니다 |
| 뮤즈 시험 (2026-12-24) | **뮤즈는 지갑 잔고 조회를 스스로 거절한다.** 첫 요청 때 우리 API 를 호출한 기록이 없었다. 새 기능(`getWalletBalances`)과 재로그인 가능성을 알려 줘도 "지갑 잔고는 조회하거나 알려드릴 수 없다" 며 명세를 다시 읽지 않았다. 포인트, 순위, 퀘스트 상태는 된다고 답했다. 뮤즈가 설명한 이유: 한국 사용자에게 적용되는 금융 계정 정보 제한으로, 은행·전자지갑·투자 계정의 **잔고와 거래 내역**을 사용자 동의와 관계없이 조회·전달·활용할 수 없고 테스트넷도 예외가 아니다(뮤즈의 답이며 공식 문서로는 확인하지 않았다). 뮤즈의 제한이라 우리 쪽에서 고칠 것은 없고, 표현을 바꿔 우회시키지 않는다 |
| 기기 연결 (FR-INT-14) | **v0.2.1 로 운영 배포 (2026-12-24)**. 배포 뒤 시작, 폴링, 링크 열기, 거부 규칙, Poppy 문서에 나오지 않음을 운영 서버에서 확인했다. 실제 승인과 토큰 사용은 아래 피클 확인에 있다. `src/server/oauth/device.ts`(시작, 폴링, 승인, 연결 관리), `src/server/agents/request.ts`(호출자 확인 갈림길), `src/app/api/v1/device/*`, `src/app/[lang]/device/`, 마이그레이션 `0007_device_sign_in`(운영 적용 완료). 운영자가 멈추려면 `INSERT INTO settings (key, value) VALUES ('device_sign_in_disabled', 'true') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();` |
| 기기 연결 테스트 | T-07-h~n 은 `test/integration/device-sign-in.test.ts`, `device-connections.test.ts`, `test/unit/oauth/device.test.ts`. 브라우저 흐름(가입 → 복귀 → 승인 → 잔고 → 처리된 링크 → 해제, 코드 직접 입력 → 거부)은 `test/e2e/device.spec.ts`. 검증 로직 28곳을 뒤집어 27곳이 잡혔다. 남은 하나는 폴링의 행 잠금이다. 테스트 DB(PGlite)는 연결이 하나라 동시 실행이 실제로 겹치지 않는다. 그래서 발급을 조건부 UPDATE 로도 막았지만, 여러 연결을 쓰는 Postgres 에서 동시 폴링을 시험하지는 않았다 |
| 로그 | 로그 마스킹에 `device_code`, `user_code` 필드와 `aq_xx_` 형태의 값을 더했다 |
| **SC-05 충족** (2026-12-24, 피클, 운영 v0.2.1) | OpenAPI 주소를 넣은 한 문장으로 요청했다. 피클이 연결을 시작했고, 사용자는 피클 앱에서 링크를 열어 Google 로그인한 뒤 30일을 골라 승인했다(quester-YX2M, 시작부터 토큰 발급까지 57초, 07:08:46 UTC). 피클이 답한 잔고는 내 페이지의 잔고와 같았다(사용자 확인). 피클이 조회한 때의 블록에서 온체인 잔고를 따로 읽으니 Base Sepolia 의 USDC 는 20, ETH 는 0 이었다. **0 이 아닌 값으로 확인한 것은 USDC 하나다.** ETH 는 0 끼리의 비교다 |
| 토큰 재사용 (2026-12-24, 피클) | 새 대화에서 새 승인 없이 조회했다(사용자 확인). 운영 DB 에도 연결은 한 건뿐이고 잔고 조회 2회가 모두 성공했다. 보관을 부탁하는 말은 첫 요청에 넣었다 |
| 남은 것 | 0 이 아닌 ETH 잔고 비교(선택), 이미 연결된 에이전트의 재동의 실사용 확인 |

---

## 19. P8 설계: 온체인 조건 퀘스트와 행동 기록

> **상태: 설계 확정 (2026-12-24), 구현 중.** §19.11 의 9개 항목은 사용자가 권장안대로 확정했다.

### 19.1 범위

| 요구사항 | 내용 | 설계 |
|---|---|---|
| FR-QST-03 (Must) | 완료를 온체인 조건으로 판정한다. 누가 어떻게 실행했는지는 보지 않는다 | §19.3, §19.4 |
| FR-QST-08 (Must) | 운영자가 설정만으로 퀘스트를 만든다 | §19.3 |
| FR-QST-09 (Must) | 체인에서 읽은 영수증으로 판정. 같은 거래로 두 번 완료 불가. 테스트넷과 agent-quest 지갑만 | §19.4, §19.6 |
| FR-QST-10 (Should) | "서비스가 대신 실행" 버튼 | §19.7, §19.8 |
| FR-QST-11 (Must) | 달성 방법 표시: 필요 등급, 대신 실행 여부, 가스 부담 | §19.8 |
| §17.5 | 실행 기록을 참여에서 떼어 행동 기록으로 옮긴다 | §19.7, §19.9 |

바뀌지 않는 것: 실행 템플릿 두 개, Privy Wallet policy, 서명자, 가스 대납, scope. 그래서 이미 연결한 에이전트는 다시 동의하지 않아도 된다. 금액 지정, 한도, 이력 API, 통계, 1년 보관은 P9 다.

### 19.2 측정한 사실 (2026-12-24, Base Sepolia)

| 항목 | 결과 | 설계에 주는 영향 |
|---|---|---|
| 블록 간격 | 0.200초. 하루 432,000 블록 | 짧은 시간도 블록 수로는 많다 |
| `sepolia.base.org` 의 로그 조회 | 한 번에 **200 블록(40초)** | 하루치에 2,160번. 로그 찾기에 쓸 수 없다 |
| PublicNode | 한 번에 50,000 블록(약 2.8시간). 하루치 9번을 동시에 불러 약 1.1초 | 로그 찾기에 쓴다 |
| Tenderly 공개 주소 | 한 번에 90,000 블록. 짧은 시간에 몰아 부르면 한도 오류 | 예비로 쓴다 |
| 빠진 로그 | 지난 4.1일의 `Swap` 38건을 위 세 RPC 로 대조했다. 오류 없이 빠뜨린 경우는 없었다 | 오류를 "없음" 으로 읽지만 않으면 된다 |
| 아직 없는 블록을 물었을 때 | 세 곳 모두 빈 결과가 아니라 오류를 준다 | 〃 |
| 지갑 여러 개로 거르기 | 한 번에 1,000개까지 0.2~0.7초 | 모든 사용자를 한 번에 찾는다(§19.5) |
| 거래를 보낸 사람 | 38건 중 32건은 대납이라 거래의 `from` 이 **사용자 지갑이 아니다**. 32건 모두 `UserOperationEvent.sender` 가 사용자 지갑이다 | `from` 만 보면 안 된다(§19.4) |

영수증 하나를 읽는 것은 어느 RPC 에서나 된다. 좁은 것은 로그 범위 조회뿐이다.

### 19.3 퀘스트 설정 (FR-QST-08)

`config/quests.ts` 의 온체인 퀘스트에 다음을 더한다. `pnpm quests:sync` 가 DB 에 넣으므로 **배포 없이** 새 퀘스트가 열린다(SC-06).

```ts
condition: {
  chain: 'base-sepolia',
  contract: { ref: 'mockDex' },          // 또는 '0x…' 주소
  event: 'event Swap(address indexed user, uint256 amountIn, uint256 amountOut)',
  wallet: 'user',                        // 사용자 지갑이 들어가는 필드
  where: [{ field: 'amountIn', op: 'gte', value: '1000000000000000000' }],
},
maxPerAccount: 1,
requiredGrade: 1,
run: 'mock-dex-swap-v1',                 // 없으면 null. 지금의 template 을 바꾼 이름
```

- `where` 는 모두 만족해야 한다. 연산자는 `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` 이다.
- 비교할 수 있는 타입은 정수, 주소, bool, 고정 길이 bytes 다. 정수는 10진 문자열로 쓴다. 문자열, 배열, 구조체는 받지 않는다.
- `ref` 는 동기화할 때 환경 변수의 주소로 바뀌어 저장된다. 로컬 시험 체인에서도 같은 설정을 쓰기 위해서다.
- 기간은 지금의 `startsAt`, `endsAt` 을 그대로 쓴다.

**동기화가 거부하는 설정**

| 검사 | 이유 |
|---|---|
| 메인넷이거나 로그 조회 설정(§19.5)이 없는 체인 | D-23. P8 에서 되는 체인은 Base Sepolia 하나다 |
| 이벤트에 없는 필드, 타입에 맞지 않는 연산자나 값 | 늘 거짓인 조건을 막는다 |
| `wallet` 필드가 `address indexed` 가 아님 | 지갑으로 걸러 찾을 수 없다 |
| `run` 의 결과가 조건을 채우지 못함 | 템플릿이 남기는 이벤트와 값을 코드에 선언해 두고, 그 값으로 조건을 계산해 본다. 값을 알 수 없는 필드가 조건에 있어도 거부한다 |
| `run` 이 있는데 `requiredGrade` 가 템플릿의 등급과 다름 | 달성 방법이 틀리게 표시된다 |
| 완료한 사람이 있는 퀘스트의 조건 변경 | 같은 퀘스트에 다른 기준이 섞인다. 새 ID 로 만든다 |

조건은 DB 의 `quests.condition`(jsonb)에 두고 판정할 때마다 해석한다. 사용자나 에이전트가 보낸 값은 조건에 들어가지 않는다.

**지금 퀘스트 4종**: `mint-badge` 는 `BadgeMinted`(추가 조건 없음), `mock-swap` 은 위 예와 같다. `signup`, `referral` 은 온체인 조건이 없어 그대로다. 지금 `mock-swap` 은 정확히 1e18 일 때만 인정하는데, 요구사항 §4.3 의 예처럼 **1e18 이상**으로 넓힌다.

### 19.4 완료 판정 (FR-QST-03, FR-QST-09)

거래 하나가 다음을 모두 만족하면 완료다. 판정에는 `RPC_URL` 에서 읽은 영수증과 블록 시각만 쓴다.

1. 블록이 최신보다 10개(2초) 이상 뒤에 있다.
2. 조건의 컨트랙트가 낸 조건의 이벤트가 있고 `where` 를 만족한다.
3. 이벤트의 `wallet` 필드가 agent-quest 계정의 지갑이다(D-24).
4. **그 지갑이 보낸 거래다.** 다음 중 하나여야 한다.
   - 직접 보낸 거래: 성공했고 `from` 이 그 지갑이다.
   - 대납 거래: 우리가 아는 EntryPoint 가 낸 `UserOperationEvent` 의 `sender` 가 그 지갑이고 `success` 가 참이다. 이벤트는 그 실행의 로그 구간 안에 있어야 한다.
5. 블록 시각이 퀘스트 기간 안이다. 우리가 대신 실행한 거래는 지금처럼 요청을 받은 때를 기준으로 한다.
6. 그 계정이 이 퀘스트에 이미 쓴 거래가 아니고, 남은 횟수가 있다.

4번이 필요한 까닭은 다른 사람이 만든 이벤트에도 지갑 주소가 들어가기 때문이다. 예를 들어 `Transfer` 의 `to` 를 조건으로 쓰면 누구나 토큰을 보내 남의 퀘스트를 완료시킬 수 있다. 모르는 방식으로 대납된 거래는 인정하지 않는다.

**한 거래는 한 계정의 한 퀘스트에 한 번**만 쓴다. 한 거래에서 스왑을 세 번 해도 1회다. 키에 계정을 넣는 이유는 대납 거래 하나에 여러 사용자의 실행이 함께 묶일 수 있어서다. 이때 거래 해시만으로 막으면 두 번째 사용자가 보상을 받지 못한다. 서로 다른 퀘스트에는 같은 거래를 쓸 수 있다.

보상 한도가 다 찼으면 완료로 기록하지 않고, 찾은 위치도 그 앞에서 멈춘다(§19.5). 운영자가 한도를 올리면 다음 확인 때 지급된다.

### 19.5 외부 거래 찾기

상주 프로세스가 없으므로(원칙 3) 누군가 불러야 찾는다. 세 방법을 비교했다.

| 방법 | 장점 | 단점 | 선택 |
|---|---|---|---|
| "확인" 요청 | 사용자가 원할 때 몇 초 안에 결과를 안다 | 요청하지 않으면 찾지 않는다 | **쓴다** |
| 하루 1회 cron | 확인을 누르지 않은 사용자도 받는다 | 최대 하루 늦다 | **쓴다** |
| 퀘스트를 조회할 때마다 | 버튼이 필요 없다 | 목록 조회가 외부 RPC 속도와 장애에 묶인다 | 쓰지 않는다 |

거래 해시를 직접 받는 방법도 있지만 넣지 않는다. 로그 찾기만으로 2초 뒤면 찾을 수 있고, 지금의 "에이전트는 퀘스트만 고르고 다른 값은 보내지 않는다" 를 지킬 수 있다.

**퀘스트마다 찾은 위치를 하나만 둔다.** 한 사람이 확인을 누르면 모든 agent-quest 지갑의 거래를 함께 찾는다. 사용자별 위치를 두는 것보다 호출이 적고, 다른 사용자도 같이 완료된다.

```mermaid
sequenceDiagram
  participant C as 에이전트·웹·cron
  participant S as 서버
  participant D as DB
  participant L as 로그 RPC
  participant R as RPC_URL
  C->>S: 확인 요청
  S->>D: 퀘스트의 찾기 잠금 (30초)
  Note over S,D: 방금 5초 안에 찾았으면 건너뛰고 DB 로 답한다
  S->>L: 로그 조회 (컨트랙트 + 이벤트 + 지갑 목록)
  L-->>S: 후보 거래
  S->>R: 후보마다 영수증, 블록 시각
  S->>S: 조건 판정 (§19.4)
  S->>D: 완료 기록, 원장, 찾은 위치 전진
  S-->>C: 새로 완료된 것, 어디까지 확인했는지
```

| 항목 | 값 | 이유 |
|---|---|---|
| 시작 위치 | 퀘스트 시작 시각의 블록 | 첫 확인 때 블록 시각으로 이진 탐색한다 |
| 범위 | 마지막 위치 − 300 블록부터 최신 − 10 블록까지 | 1분 겹쳐 읽는다. 같은 거래는 다시 지급되지 않으므로 안전하다 |
| 나누기 | 45,000 블록씩, 동시에 4개, 한 번에 최대 40개(약 4.2일) | 두 RPC 의 제한보다 작다. 남은 구간은 다음 확인이 이어서 한다 |
| 지갑 목록 | 500개씩 | 1,000개까지 확인했다 |
| 실패 | 다음 RPC 로 다시 부르고, 그래도 안 되면 **그 구간 앞에서 멈춘다** | 오류를 "거래 없음" 으로 처리하지 않는다 |
| cron | RPC 순서를 뒤집어 최근 2일을 다시 읽는다 | 한 RPC 가 조용히 빠뜨린 것을 다른 RPC 로 메운다 |

- **로그 RPC 는 찾기에만 쓴다.** 가짜 로그를 주더라도 `RPC_URL` 의 영수증에 없으면 버린다. 영수증이 아직 없으면 위치를 멈추고 다시 시도한다. 하루가 지나도 없으면 오류 로그를 남기고 버린다.
- 설정은 `config/chains.ts` 의 체인에 `logSearch`(주소 목록, 한 번의 블록 수)를 둔다. 키가 있는 RPC 를 쓰게 되면 환경 변수 `LOG_RPC_URLS` 로 앞에 끼운다.
- 두 RPC 는 무료 공개 주소라 가용성 보장이 없다. 둘 다 멈추면 외부 거래의 인정만 늦어지고 "대신 실행" 은 영향을 받지 않는다.
- 로그 RPC 운영사는 우리 지갑 주소 목록을 보게 된다. 주소는 이미 체인에 공개돼 있고 개인정보는 함께 보내지 않는다. 탈퇴한 계정의 지갑은 넣지 않는다.
- 퀘스트가 끝난 뒤 **3일** 동안은 기간 안의 거래를 확인해 준다. 중지(`paused`)된 동안에는 찾지 않고, 다시 열면 멈춘 위치부터 이어 간다.
- 킬스위치는 대신 실행만 멈춘다. 이미 한 거래의 확인은 계속된다.

### 19.6 여러 번 완료하는 퀘스트

참여 행 하나가 **완료 1회**다. `completion_no`(1부터)를 더하고 유일 키를 `(subject, quest)` 에서 `(subject, quest, completion_no)` 로 바꾼다. 완료 근거의 유일 키는 `(quest, subject, chain, tx_hash)` 다. `participations.id` 는 포인트 원장이 가리키므로 바꾸지 않는다.

```mermaid
stateDiagram-v2
  [*] --> requested: 대신 실행 요청
  [*] --> confirmed: 외부 거래 확인
  requested --> submitted: Privy 접수
  requested --> failed: 거부, 만료
  submitted --> confirmed: 조건 충족
  submitted --> failed: 실패 확인
  requested --> confirmed: 외부 거래가 먼저 확인됨
  failed --> requested: 다시 시도 (최대 3회)
  failed --> confirmed: 외부 거래 확인
```

- 완료 처리는 한 함수로 모은다. 퀘스트 행을 잠그고, 이미 쓴 거래인지 보고, 끝나지 않은 가장 앞 번호에 완료를 기록한다. 모두 끝났으면 다음 번호를 만들고, 횟수를 다 썼으면 아무것도 하지 않는다.
- 대신 실행과 외부 거래가 겹쳐도 거래마다 한 번만 센다. 우리 거래를 로그 찾기가 먼저 발견해도 결과는 같다.
- 추천 보상은 외부 거래로 완료해도 같다. 가입 외 퀘스트의 첫 완료면 지급한다(FR-REF-03).

**대신 실행의 멱등 (FR-QST-04)**: 지금은 같은 퀘스트에 다시 요청하면 기존 결과를 준다. 횟수가 여럿이면 "재시도" 와 "두 번째 실행" 을 구별할 수 없다. 그래서 요청에 몇 번째 완료인지를 적는다.

- `POST /quests/{id}/participations` 의 본문에 `{"completion": 2}` 를 허용한다. 생략하면 1 이다.
- 같은 번호로 다시 요청하면 항상 같은 결과를 준다. 앞 번호가 끝나지 않았거나 최대 횟수를 넘으면 거부한다.
- 지금 퀘스트는 모두 1회라 기존 에이전트의 요청은 그대로 동작한다.

### 19.7 행동 기록 (§17.4 의 P8 분)

| `wallet_actions` | 내용 |
|---|---|
| `id`, `account_id` | 계정은 탈퇴하면 NULL. subject 는 두지 않는다 |
| `type`, `grade` | `badge_mint`, `mock_swap`. 등급은 1 |
| `status`, `failure_code` | `ready`, `submitted`, `completed`, `failed` |
| `chain`, `template`, `input` | 1등급의 `input` 은 `{}` |
| `wallet_address` | 탈퇴하면 NULL |
| `budget_key` | 가스를 셀 곳. P8 은 `quest:<id>` |
| `via`, `client_id`, `idempotency_key` | 멱등 키는 `(account_id, idempotency_key)` 로 유일 |
| 시각 | 만든 때, 보낸 때, 끝난 때 |

| `wallet_action_txs` | 내용 |
|---|---|
| `id`, `action_id`, `seq`, `role` | P8 은 행동마다 거래 하나, `role` 은 `main`. 묶음(`batch`)은 P10 에 더한다(§17.9) |
| `chain`, `attempt`, `status` | `attempt` 는 응답을 못 받아 새 키로 다시 보낸 횟수 |
| `privy_transaction_id`, `user_op_hash`, `tx_hash` | 탈퇴하면 NULL |
| `gas_cost_wei`, 리스와 확인 시각 | 지금 `participations` 의 열과 같다 |

`quest_scans` 는 퀘스트별 찾기 상태다: `quest_id`, `next_block`, `checked_until`, `lease_until`.

- **경계**: 행동 서비스는 퀘스트를 모른다. "대신 실행" 은 참여를 만들고 행동을 시작한 뒤 거래 해시만 받는다. 완료는 외부 거래와 같은 규칙(§19.4)으로 판정한다.
- 행동이 끝나면 `budget_key` 의 예산에 가스를 더한다. 지금은 성공한 거래만 세지만, **실패한 거래도 가스 기록이 있으면 센다.** 실패해도 비용은 나가기 때문이다.
- Privy 의 `reference_id` 형식 `{uuid}:{attempt}` 는 그대로 쓴다. uuid 가 참여 ID 에서 `wallet_action_txs.id` 로 바뀐다. 웹훅은 거래 → 행동 → 참여 순서로 찾는다.
- 사용자가 다시 시도하면 새 행동을 만든다. 참여의 `attempt` 는 대신 실행을 시작한 횟수(최대 3)로 남고, 외부 거래만으로 완료하면 0 이다.
- cron 은 끝나지 않은 참여와 함께 끝나지 않은 행동도 확인한다.
- 행동은 성공했는데 조건을 채우지 못하면 새 실패 코드 `condition_not_met` 으로 끝내고 다시 시도하지 않는다. 설정 오류이므로 오류 로그를 남긴다.

**탈퇴 때 지우는 값을 늘린다.** 지금 탈퇴는 참여의 지갑 주소와 tx 해시만 지우고 `user_op_hash` 와 `privy_transaction_id` 를 남긴다. `user_op_hash` 는 체인 이벤트의 검색 항목이라 **이 값으로 지갑 주소를 다시 찾을 수 있다.** FR-ACC-05 의 "연결을 끊는다" 에 맞지 않는다. 운영 DB 에는 탈퇴한 시험 계정 1개의 2행이 해당한다(2026-12-24 확인). P8 에서 두 값과 참여의 `action_id` 까지 지우고, 남은 2행도 이전할 때 비운다.

### 19.8 API 와 화면

**퀘스트 목록·상세에 더하는 필드** (기존 필드의 뜻은 바꾸지 않는다)

| 필드 | 내용 |
|---|---|
| `achievement` | `required_grade`, `service_can_run`, `gas_paid_by`(`service`·`user`), `summary`(영어 한 문장). 온체인이 아니면 `null` |
| `condition` | 체인, 컨트랙트 주소와 탐색기 주소, 이벤트, 지갑 필드, `where`. 에이전트가 외부 실행을 안내할 때 쓴다 |
| `max_completions`, `my_completions` | 최대 횟수, 내가 완료한 횟수(로그인했을 때) |

참여에는 `completion`(몇 번째)과 `executed_by`(`service`·`user`)를 더한다.

**새 API**: `POST /api/v1/quests/{id}/checks`. 본문은 없고 scope 는 `quests:execute` 다.

```json
{
  "quest_id": "mock-swap",
  "new_completions": [],
  "my_completions": 0,
  "max_completions": 1,
  "checked_until": "2026-12-24T09:12:40Z"
}
```

- 못 찾았을 때 "없다" 가 아니라 **"`checked_until` 까지는 없다"** 고 답한다. 밀린 구간이 남았으면 `poll_after_seconds` 를 함께 준다.
- 로그 RPC 가 모두 실패하면 `503 temporarily_unavailable` 과 `Retry-After` 를 준다.
- 한도는 계정당 시간당 30회다. 온체인 조건이 없는 퀘스트는 `400`, 중지된 퀘스트는 `409 quest_not_active` 다.
- 대신 실행이 없는 퀘스트에 참여를 요청하면 `409 quest_not_runnable` 과 함께 확인 API 를 안내한다.

**화면**: 퀘스트 카드와 상세에 달성 방법을 보여 준다. 등급 번호 대신 쉬운 말을 앞에 쓴다.

| 필요 등급 | 대신 실행 있음 | 대신 실행 없음 |
|---|---|---|
| 1 | 자동. 버튼을 누르면 서비스가 실행하고 가스비도 냅니다 | 직접 실행. 가스비는 본인이 냅니다 |
| 2 | 한 번 동의. 정한 범위 안에서 서비스가 실행합니다 (P9) | 〃 |
| 3 | 거래마다 승인, 자산이 움직임 (P10) | 직접 실행, **자산이 움직임**. 가스비는 본인이 냅니다 |

- 버튼은 "서비스가 대신 실행" 과 "직접 했어요, 확인하기" 두 개다. 대신 실행이 없으면 뒤의 것만 나온다.
- 확인 결과는 "N시 N분까지의 거래를 확인했습니다" 처럼 시각을 함께 보여 준다.
- 여러 번 하는 퀘스트는 "1/3회 완료" 로 표시하고 내 페이지에는 완료마다 한 줄이 나온다.
- `/docs/agents` 와 OpenAPI 에 새 필드, 확인 API, 외부 실행 안내를 더한다.

### 19.9 운영 데이터 이전

2026-12-24 의 참여는 23행이고 모두 `confirmed` 다. 가입 9행은 온체인 기록이 없다. 온체인 14행 중 탈퇴한 계정의 2행을 뺀 **12행을 행동 기록으로 복사한다.** 복사한 행동과 거래의 ID 는 참여 ID 와 같게 한다. 다시 돌려도 중복되지 않고 옛 `reference_id` 도 그대로 찾힌다.

운영을 멈추지 않도록 두 번에 나눈다.

| 순서 | 하는 일 | 되돌리기 |
|---|---|---|
| 1 | `0008`: 새 테이블 3개, 새 열, 새 유일 키, CHECK 완화, 12행 복사, 탈퇴 2행의 남은 값 비우기. 지금 열과 옛 유일 키는 남긴다 | v0.2.1 이 그대로 돈다 |
| 2 | `quests:sync` 로 조건을 넣는다 | 옛 코드는 새 열을 읽지 않는다 |
| 3 | v0.3.0 배포, 전환 중에 생긴 행을 다시 복사 | 킬스위치를 켜고 **진행 중인 참여가 0 이 된 뒤** v0.2.1 로 되돌린다. 그냥 되돌리면 옛 코드가 진행 중인 요청을 다시 보낼 수 있다 |
| 4 | 운영에서 며칠 확인 | |
| 5 | `0009` 와 v0.3.1: 옛 유일 키와 참여의 실행 열을 지운다. 이때부터 `maxPerAccount` 2 이상을 허용한다 | v0.2.1 로는 돌아갈 수 없다 |

옛 유일 키를 1단계에서 지우지 않는 이유는 v0.2.1 의 참여 생성이 그 키를 쓰기 때문이다. 단계마다 원장 합계, 참여 수, 원장이 가리키는 참여가 모두 있는지를 전후로 비교한다. 먼저 Neon 의 시험 브랜치에서 돌려 본다.

### 19.10 테스트와 완료 조건

| ID | 확인할 것 |
|---|---|
| T-08-a | 조건 연산자마다 경계값(같음, 1 차이)과 잘못된 설정의 거부 |
| T-08-b | 다른 컨트랙트의 같은 이벤트, 다른 지갑, 기간 밖, 조건 미달은 완료되지 않는다 |
| T-08-c | 지갑이 받기만 한 거래는 완료되지 않는다. 직접 보낸 거래와 대납 거래는 완료된다 |
| T-08-d | 대납 거래 하나에 사용자 둘이 있으면 둘 다 완료되고, 실패한 실행은 완료되지 않는다 |
| T-08-e | 같은 거래를 확인 요청, cron, 대신 실행이 동시에 처리해도 원장은 한 번만 늘어난다 |
| T-08-f | 로그 RPC 가 실패하면 위치가 그 앞에서 멈추고, 다음 확인이 빠짐없이 찾는다. "없음" 으로 답하지 않는다 |
| T-08-g | 로그 RPC 의 가짜 로그는 영수증에 없으면 버린다 |
| T-08-h | 한도가 차서 지급하지 못한 거래는 한도를 올린 뒤 지급된다 |
| T-08-i | 최대 3회 퀘스트: 같은 번호의 재요청은 다시 실행하지 않는다. 네 번째는 거부된다 |
| T-08-j | 외부 거래로 완료해도 추천 보상이 한 번 지급된다 |
| T-08-k | 이전: 운영과 같은 모양의 데이터로 `0008` → 옛 코드 동작 → 새 코드 동작 → `0009`. 원장 합계가 같다 |
| T-08-l | 탈퇴하면 행동·거래·참여에 지갑을 찾을 수 있는 값이 남지 않는다 |
| T-08-m | 옛 형식과 새 형식의 `reference_id` 웹훅이 모두 맞는 거래를 찾는다 |
| E2E | 웹과 가짜 에이전트: 달성 방법 표시 → 시험 체인에 직접 거래 → 확인 → 포인트. 대신 실행이 없는 퀘스트의 화면 |

**완료 조건 (SC-06)**: 배포를 마친 운영에서 `config/quests.ts` 와 `quests:sync` 만으로 새 퀘스트를 연다. 예: 모의 DEX 에서 2개 이상 스왑, 대신 실행 없음. agent-quest 지갑으로 우리 API 를 거치지 않고 거래를 보낸 뒤 완료와 포인트를 확인한다.

이 거래는 사용자가 직접 보내야 한다. 준비물은 지갑 내보내기, 브라우저 지갑 앱, 가스용 테스트넷 ETH 다. 모의 DEX 는 Blockscout 탐색기에 소스가 등록돼 있지 않아(2026-12-24 확인) 지금은 탐색기 화면에서 실행할 수 없다. 소스를 등록하면 탐색기의 실행 화면을 쓸 수 있다.

구현 순서: 조건 해석기와 설정 검사 → `0008` 과 행동 서비스 → 완료 함수와 대신 실행 전환 → 로그 찾기와 확인 API → cron, 웹훅, 탈퇴 → 화면과 문서 → 이전 시험.

### 19.11 결정 (2026-12-24, 사용자 확정)

| # | 질문 | 결정 | 고르지 않은 선택과 그 결과 |
|---|---|---|---|
| 1 | 외부 거래를 언제 찾는가? | **확인 요청 + 하루 1회 cron** | 거래 해시도 받으면 로그 RPC 가 멈춰도 확인할 수 있다. 대신 에이전트가 보내는 값이 생긴다 |
| 2 | 로그 RPC | **PublicNode, 예비로 Tenderly** (무료, 가입 없음). 판정은 `RPC_URL` | 유료 RPC 는 가용성이 보장되지만 비용과 키 관리가 생긴다 |
| 3 | 지갑이 받기만 한 거래도 인정하는가? | **인정하지 않는다** | 인정하면 남이 보낸 거래로 완료된다 |
| 4 | 한 거래의 이벤트가 여러 개면? | **1회** | 이벤트마다 세면 거래 한 번으로 여러 회를 채울 수 있다 |
| 5 | 여러 번 완료의 대신 실행을 어떻게 구별하는가? | **요청에 `completion` 번호** | `Idempotency-Key` 헤더는 표준에 가깝지만 에이전트가 새 키를 만들면 중복 실행된다 |
| 6 | 끝난 퀘스트의 확인 기간 | **종료 뒤 3일**. 거래는 기간 안이어야 한다 | 바로 닫으면 종료 직전의 거래가 빠질 수 있다 |
| 7 | `mock-swap` 의 조건 | **1e18 이상** | 정확히 1e18 로 두면 직접 더 많이 스왑한 사람이 인정받지 못한다 |
| 8 | 모의 DEX 의 소스를 탐색기에 등록하는가? | **등록한다.** SC-06 확인에 쓴다. 소스는 이미 공개 저장소에 있다 | 등록하지 않으면 명령줄에서 거래를 보내야 하고, 내보낸 키를 터미널에서 다루게 된다 |
| 9 | 탈퇴 때 남는 값의 수정 | **P8 에서 함께** 고친다. 남은 행은 시험 계정뿐이고 그 사이 탈퇴한 계정도 `0008` 이 비운다 | v0.2.2 로 먼저 고치면 빨리 끝나지만 배포가 한 번 더 필요하다 |

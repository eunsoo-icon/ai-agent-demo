# agent-quest

개인 AI 에이전트(피클, Meta Muse 등)가 사용자를 대신해 가입하고 퀘스트에 참여하는 퀘스트 플랫폼.
에이전트 연동은 [Personal Agent Protocol (Poppy) 1.0](https://personalagentprotocol.org/docs/1.0/spec) 을 따른다.

설계: [docs/design.md](docs/design.md)

## 실행

```bash
nvm use 22
cp .env.example .env.local
pnpm install
pnpm dev
```

TLS 를 재서명하는 프록시(Cloudflare WARP 등) 뒤에서는 Node 가 그 인증서를 믿지 않아 서버발 HTTPS(Privy 키 조회 등)가 `SELF_SIGNED_CERT_IN_CHAIN` 으로 실패한다. 로그인이 `[auth] identity token rejected` 로 막히면 그 CA 를 붙여 띄운다.

```bash
NODE_EXTRA_CA_CERTS="/Library/Application Support/Cloudflare/installed_cert.pem" pnpm dev
```

## 확인

```bash
pnpm typecheck && pnpm lint && pnpm test
pnpm test:e2e   # 레벨 2: Playwright + next dev(가짜 로그인·지갑) + PGlite + Anvil(Foundry 필요). 처음엔 pnpm exec playwright install chromium
```

## 엔드포인트 (P5 시점)

| 경로 | 설명 |
|---|---|
| `GET /.well-known/poppy.json` | Poppy 발견 문서 (`auth.scopes`·`scope_hints` 포함). `PUBLIC_ORIGIN` 호스트에서만 응답 |
| `GET /.well-known/oauth-protected-resource` | RFC 9728 메타데이터 |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 메타데이터 |
| `GET /oauth/authorize` | Direct Sign-In 시작 → `/{lang}/oauth/consent` |
| `POST /oauth/token` | 코드 교환, refresh (private_key_jwt) |
| `POST /oauth/revoke` | 토큰 폐기 (private_key_jwt) |
| `GET /api/v1/openapi.json` | 에이전트용 OpenAPI (`poppyOAuth` 보안 스킴) |
| `GET /api/v1/quests` | 퀘스트 목록. `quests:read` 토큰이면 `my_status` 포함 |
| `GET /api/v1/quests/{questId}` | 퀘스트 단건 |
| `GET /api/v1/me` | 지갑, 포인트, 추천 코드·링크·프롬프트 (`profile:read`) |
| `GET /api/v1/me/points` | 포인트 이력 (`profile:read`, `?cursor=`) |
| `PUT /api/v1/me/referrer` | 친구 추천 코드 적용 1회 (`profile:write`, 본문 `{"code":"…"}`) |
| `GET /api/v1/leaderboard` | 상위 100 (핸들만). `profile:read` 토큰이면 내 순위 포함 |
| `POST /api/v1/quests/{questId}/participations` | 퀘스트 참여 (`quests:execute`, 본문 없음 또는 `{}`, 멱등). 200 확정·종결, 202 확인 중 |
| `GET /api/v1/participations/{participationId}` | 참여 결과 (`quests:read`) |
| `GET /api/v1/me/participations` | 내 참여 목록 (`quests:read`, `?status=`, `?cursor=`) |
| `POST /api/webhooks/privy` | Privy 거래 웹훅 (svix 서명, `PRIVY_WEBHOOK_SECRET` 없으면 404) |
| `GET /api/cron/reconcile` | 하루 1회 cron: quorum 감시, 미확정 참여 확인, 만료 행 정리 (`Authorization: Bearer $CRON_SECRET`) |
| `POST/DELETE /api/web/session` | 웹 로그인 세션 (Privy 신원 토큰 → 쿠키) |
| `/{ko,en}/…` | 웹 화면 (홈, `/quests/{id}`, `/login`, `/me`, `/me/agents`, `/me/settings`, `/leaderboard`, `/r/{code}`, `/oauth/consent`). 언어가 없는 경로는 `aq_lang` 쿠키(없으면 `ko`)로 307 |
| `/docs/agents` | 에이전트용 영어 안내 |

로컬 `next build` 는 `NODE_ENV=production` 이라 `PUBLIC_ORIGIN` 이 https 여야 한다. 확인용으로는 `PUBLIC_ORIGIN=https://quest.example pnpm build`.

## 운영 스크립트 (설계서 §12.3)

`.env.local` 의 `DATABASE_URL_UNPOOLED`(없으면 `DATABASE_URL`)로 붙는다. WARP 환경에서는 앞에 `NODE_EXTRA_CA_CERTS=...` 를 붙인다.

```bash
pnpm quests:sync --dry-run          # config/quests.ts 와 DB 차이만 보기
pnpm quests:sync                    # 차이를 보여 주고 확인 후 반영 (감사 quest.updated)
pnpm ops:report --since 24h         # 에이전트·subject 별 요청과 오류율, 가스, 추천 건수
pnpm points:adjust --subject <uuid> --delta -10 --reason "duplicate reward"
```

운영 설정(`settings` 테이블)은 SQL 로 바꾼다. 예: 전체 가스 예산 `INSERT INTO settings (key, value) VALUES ('global_gas_budget_wei', '"50000000000000000"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();`, 긴급 중지 해제 `UPDATE settings SET value = 'false' WHERE key = 'execution_kill_switch';` (설계서 §9.2).

## 배포와 가짜 에이전트 레벨 3 (설계서 §13.2, §15 P6)

배포 순서는 [docs/deploy-checklist.md](docs/deploy-checklist.md) 를 따른다. 운영 배포는 `main` 위 커밋에 `v*` 태그를 push 할 때만 일어난다. GitHub Actions 가 셀프체크 후 Vercel 에 배포한다. 새 마이그레이션은 운영 DB 에 먼저 적용하고 태그를 push 한다.

```bash
git tag -a v0.6.0 -m "..." && git push origin v0.6.0
```

```bash
pnpm fake-agent:keys --client-id https://<account>.github.io/aq-fake-agent/agent.json
                                     # 개인 키는 .env.fake-agent, 공개 파일은 test/fake-agent/.pages/
pnpm fake-agent:live --origin https://<domain> --signed-out   # 발견 + 로그인 없는 호출
pnpm fake-agent:live --origin https://<domain>                # + Google 로그인, 퀘스트 1개, 폐기
```

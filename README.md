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

## 확인

```bash
pnpm typecheck && pnpm lint && pnpm test
```

## 엔드포인트 (P1)

| 경로 | 설명 |
|---|---|
| `GET /.well-known/poppy.json` | Poppy 발견 문서 (signed-out 전용) |
| `GET /api/v1/openapi.json` | 에이전트용 OpenAPI |
| `GET /api/v1/quests` | 퀘스트 목록. `Poppy-Session` 이 있으면 검증한다 |

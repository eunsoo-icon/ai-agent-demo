@AGENTS.md

# agent-quest

- 현재 단계: 구현 P5 완료 (2026-12-21), P6 준비(가짜 에이전트 레벨 3, `docs/deploy-checklist.md`)까지 했고 P6 본체는 Privy TEE 이전 후 한 번에 진행 (설계서 §15). Neon 운영 브랜치에 마이그레이션 0000~0006 적용 완료. 퀘스트 수치(Q-08)는 2026-12-21 결정해 `config/quests.ts` 에 반영했다. 실제 Privy 가입 확인은 Privy 앱의 TEE 이전 대기(설계서 §5.5, U-05). 요구사항 `docs/requirements.md` v1.2, 설계서 `docs/design.md` v1.1 이 모두 확정됐고 둘이 기준 문서(SoT)다.
- 구현은 설계서 §15 단계 순서를 따른다. 각 단계는 사용자 지시로 시작하고, 단계가 끝나면 셀프체크와 설계서 해당 절 갱신을 한다.
- `src/` 의 기존 코드는 기술 검증용 시제품이다. 설계서 §14 의 유지·수정·폐기 분류대로 다룬다.
- `.claude/` 하네스(`fullstack-webapp` 스킬, 에이전트 5종)는 파이프라인 전체를 한 번에 돌리지 않는다. 단계별로 필요한 에이전트만 쓰고(예: 설계서 재작성은 `architect` 단독), 산출물은 `_workspace/` 가 아니라 `docs/` 에 둔다.
- Poppy 규격 원문: https://personalagentprotocol.org/docs/1.0/spec — 2차 자료 말고 원문 기준으로 구현한다.
- Node 22 (`nvm use 22`). 셀프체크: `pnpm typecheck && pnpm lint && pnpm test`. 화면·인증 흐름을 바꿨으면 `pnpm test:e2e` 도.
- 새 검증 로직에는 테스트를 붙이고, 로직을 뒤집어 실제로 실패하는지 확인한다.
- 커밋·push 는 사용자가 지시할 때만.

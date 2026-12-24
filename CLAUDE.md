@AGENTS.md

# agent-quest

- 현재 단계: P6 필수 항목 완료 (2026-12-23), v2 착수 전. 처음부터 TEE 인 새 Privy 앱으로 바꿔 운영을 열었다(설계서 §5.5, 옛 앱도 TEE 로 이전됐지만 운영은 새 앱 유지). 퀘스트 4종 공개, 운영 v0.1.4(`/api/version`, 화면 하단에 버전), 뮤즈가 Poppy 로 가입·퀘스트까지 성공. 진행 기록은 설계서 §15 "P6 진행", P6 확인 결과(SC-01, SC-04 충족. 가짜 에이전트 레벨 3 은 뮤즈 실사용으로 대체해 생략. 웹훅 실수신, 지갑 내보내기, 탈퇴 때 signer 해제는 2026-12-23 확인)은 `docs/deploy-checklist.md`. Neon 운영 브랜치에 마이그레이션 0000~0006 적용 완료. 요구사항 `docs/requirements.md` v1.2, 설계서 `docs/design.md` v1.1 이 기준 문서(SoT)다. v2 초안 `docs/requirements-v2-draft.md` 는 결정 완료(D-17~D-30, 2026-12-23), 확정본 정리 전이라 아직 SoT 가 아니다. 착수는 P6 이후.
- 구현은 설계서 §15 단계 순서를 따른다. 각 단계는 사용자 지시로 시작하고, 단계가 끝나면 셀프체크와 설계서 해당 절 갱신을 한다.
- `src/` 의 기존 코드는 기술 검증용 시제품이다. 설계서 §14 의 유지·수정·폐기 분류대로 다룬다.
- `.claude/` 하네스(`fullstack-webapp` 스킬, 에이전트 5종)는 파이프라인 전체를 한 번에 돌리지 않는다. 단계별로 필요한 에이전트만 쓰고(예: 설계서 재작성은 `architect` 단독), 산출물은 `_workspace/` 가 아니라 `docs/` 에 둔다.
- Poppy 규격 원문: https://personalagentprotocol.org/docs/1.0/spec — 2차 자료 말고 원문 기준으로 구현한다.
- Node 22 (`nvm use 22`). 셀프체크: `pnpm typecheck && pnpm lint && pnpm test`. 화면·인증 흐름을 바꿨으면 `pnpm test:e2e` 도.
- 새 검증 로직에는 테스트를 붙이고, 로직을 뒤집어 실제로 실패하는지 확인한다.
- 커밋·push 는 사용자가 지시할 때만.

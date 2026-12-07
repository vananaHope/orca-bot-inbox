# 프로젝트 설정

vstack 플러그인의 관리자와 맡기기(`v-mode`), 지휘(`orchestrate-issues`)가 읽는 이 프로젝트의 설정이다. 이슈 저장소, 병합, UI 작업, 간단한 구현에서 뺄 영역, 등급별 배치, Codex fast, 명세 점검은 지휘만 읽는다.

## 이슈 저장소

- 종류: GitHub 이슈(`vananaHope/orca-bot-inbox`)
- 맡길 이슈: 라벨 `ready-for-agent`
- 선행 관계: GitHub 이슈 의존 관계를 먼저 보고, 없으면 본문의 `## Blocked by` 절
- 완료 기준: 본문의 체크리스트(`## 완료 기준` 또는 `## Acceptance criteria`)

## 병합

- 기본 브랜치: `main`
- 병합 방식: `자동`
- 병합 방법: `squash`
- 병합 위치: `원격`
- PR 생성·검증·CI 확인 및 스쿼시 자동 병합 실행은 QA, PR 담당 봇(`bot:QA, PR 담당`)에 위임한다.
- 메인 폴더의 `main`에 바로 커밋하지 않는다. 브랜치에서 PR을 올려 병합한다.

## 작성 규칙

- 메시지 언어: 한국어(명세·커밋·PR·이슈 댓글 모두). 코드 식별자·파일 경로·기술 용어는 원문 그대로
- PR 서명 줄: 뺌

## 스펙과 먼저 읽을 문서

- `README.md`: 플러그인 기능, 권한·신뢰 경계, 제약 사항, 개발·테스트 명령 요약
- `orca-plugin.json`
- `src/protocol.ts`: 패널(`src/web/`) ↔ 워커(`src/worker.ts`) 요청(`PluginRequests`) 및 이벤트(`PluginPanelEvents`) 계약
- `package.json`, `tsconfig.json`, `.github/workflows/ci.yml`

## 구현 제약

- 기술 스택은 TypeScript, Node.js 22 `trusted-worker`(`src/worker.ts`), 번들된 Preact + htm(`src/vendor/preact.mjs`) 기반 HTML 패널(`src/web/`)을 유지한다.
- 사용자가 설정한 봇별 Action Webhook에만 외부 호출을 허용한다. HTTPS를 사용하고 루프백에만 HTTP를 허용한다. 분석 데이터는 수집하지 않는다.
- 플러그인은 봇 항목을 직접 수정·종료·재할당하지 않는다. 사용자가 누른 동작만 Webhook 자동화에 전달한다.
- 사용자가 명시적으로 보낸 답변만 전송한다. 해당 봇에 Webhook이 설정되어 있으면 Webhook으로, 설정이 없는 로컬 봇에는 `orca orchestration send --type handoff`로 보낸다.
- 답변 전송 전에 항목 상세를 조회한다. 로컬 handoff는 15초 이내의 상세 캐시를 쓸 수 있다. `questionEventId`를 대조해 질문이 바뀌었거나 이미 답한 경우 전송을 막는다.
- Windows와 macOS 호환성을 유지한다.
- 테스트에서는 `orca` CLI·파일시스템 같은 외부 의존을 주입 가능한 인자로 대체해 공개 동작을 검증한다.

## 환경 준비

- `npm install`
- `scripts/orca-types.sh .`

## 테스트

- `npm test`는 CI에서 실행하지 않으므로 로컬에서 반드시 실행한다.
- 포맷·타입 검사: `npm run check`
- 로컬 Orca 실시간 개발 확인: `orca plugin dev watch .`

## UI 작업

`src/web/`의 Preact/htm 패널 UI, 레이아웃, 키보드 단축키 인터랙션, 다국어 문구 등 사용자가 보는 화면을 바꾸는 이슈.

## 간단한 구현에서 뺄 영역

다음 영역을 바꾸는 일은 `hard`다.

- `orca-plugin.json` 매니페스트와 `execution: "trusted-worker"` 설정, `capabilities` 전체(`secrets:own` 포함)
- `src/protocol.ts`의 패널 ↔ 워커 공용 계약
- `src/worker.ts`의 `orca` CLI 실행, 답변 전송(`answerItem`), 채팅 열기(`openChat`), 보안·신뢰 경계
- `storage:own`과 secrets의 저장 포맷
- `src/server/webhooks.ts`의 URL 검증, secret 저장, 외부 POST, setup 명령 생성 및 그 명령의 `pick` 필드와 맞물리는 `actionPayload` 계약
- `src/server/redact.ts`의 URL 가림
- `src/server/exec.ts`·`src/server/avatars.ts`의 OS별 프로세스 실행, 실행 파일 검증, 로컬 경로 탐색

## 등급별 배치

| 등급 | 구현 목록(앞부터) | 검토 목록(앞부터) |
| --- | --- | --- |
| `light` | codex:gpt-6.2-astra@medium → antigravity:gemini-4-neon-high → claude:opus@medium | claude:opus@medium → antigravity:gemini-4-neon-high → codex:gpt-6.2-astra@medium |
| `standard` | codex:gpt-6.2-astra@high → antigravity:gemini-4-neon-high → claude:opus@high | claude:fable@high → antigravity:gemini-4-neon-high → codex:gpt-6.2-astra@high |
| `hard` | codex:gpt-6.2-astra@high → antigravity:gemini-4-neon-high → claude:fable@high | claude:fable@high → antigravity:gemini-4-neon-high → codex:gpt-6.2-astra@high |
| `UI` | claude:opus@high | codex:gpt-6.2-astra@high → antigravity:gemini-4-neon-high → claude:fable@high |

- 2차 의견: 같은 계열 검토일 때만
- 배치 방식: 여유 균형
- UI 작업은 등급과 따로 Claude(`claude:opus@high`)가 구현한다. 위 `hard` 순서는 UI가 아닌 일에만 적용된다.

## 명세 점검 (선택)

- 점검자(앞부터): `claude:opus`

## 추가 완료 조건

- `src/` 또는 `README.md` 변경 이슈는 `npm test`를 통과해야 한다.
- `src/web/` 또는 `src/i18n.ts` UI·문구 변경 이슈: 상태별(빈 상태·항목 다수·긴 텍스트·오류 배너) 표시 및 키보드 단축키(`J`/`K`/`Enter`/화살표/`R`/`C`/`?`) 동작을 확인한다.
- `src/worker.ts`·`src/server/` 변경 이슈: Windows(`win32`)와 macOS 양쪽 경로·오류 케이스를 단위 테스트로 검증한다.

## 맡기기 배치 (선택)

- 구현자: `antigravity:gemini-4-neon-high → claude:fable@high → codex:gpt-6.2-astra@high`
- 검토자: `claude:fable@high → codex:gpt-6.2-astra@high → antigravity:gemini-4-neon-high`
- 배치 방식: `여유 균형`

## 관리자 (선택)

- 관리자 도구: `claude, antigravity`
- 관리자 배치: `여유 균형`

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
- `orca-plugin.json`: Orca 플러그인 매니페스트(`manifestVersion: 2`, `pluginApi: 1`, `execution: "trusted-worker"`, 패널·명령·상태 표시줄·이벤트·설정·`capabilities`)
- `src/protocol.ts`: 패널(`src/web/`) ↔ 워커(`src/worker.ts`) 요청(`PluginRequests`) 및 이벤트(`PluginPanelEvents`) 계약
- `package.json`, `tsconfig.json`, `.github/workflows/ci.yml`: 빌드·포맷·타입 검사·테스트 스크립트 및 CI 구성

## 구현 제약

- 기술 스택은 TypeScript(`strict: true`, `noEmit: true`), Node.js 22 `trusted-worker`(`src/worker.ts`), 번들된 Preact + htm(`src/vendor/preact.mjs`) 기반 HTML 패널(`src/web/`)을 유지한다.
- `.npmrc`의 `bin-links=false`를 유지한다. Orca는 심볼릭 링크가 포함된 플러그인 폴더를 거부하므로 `node_modules` 내 심볼릭 링크를 만들지 않고, 스크립트는 `node node_modules/...`로 직접 실행한다.
- 패널(`src/web/`)과 워커(`src/worker.ts`)의 통신 계약은 `src/protocol.ts` 한 곳에 선언한다. `src/i18n.ts`는 워커(`.ts` 확장자 임포트)와 패널(확장자 없음) 양쪽에서 읽으므로 내부 런타임 임포트를 두지 않는다.
- 신뢰 경계를 지킨다: 외부 네트워크 호출이나 분석 수집을 하지 않고, 봇 항목을 수정·종료·재할당하지 않으며, 사용자가 명시적으로 보낸 답변만 `orca orchestration send --type handoff`로 전송한다. 답변 전송 전에는 항목을 다시 읽어 질문 변경·중복 전송을 막는다.
- OS 호환성(Windows `win32`·macOS)을 지킨다: `src/server/exec.ts`에서 Windows는 검증된 절대 `.exe` 경로와 `windowsHide: true`·`Path`/`PATH` 병합을 사용하고, `src/server/avatars.ts`는 로컬 Orca 설치 경로의 마스코트 SVG를 data URL로 읽는다.
- 코드 스타일은 `.prettierrc`(`singleQuote: true`, `semi: false`, `printWidth: 120`, `trailingComma: "none"`)를 따른다.
- 테스트는 `orca/testing`(`assert`, `test`)으로 작성하고, `orca` CLI·파일시스템 같은 외부 의존은 `runner`·`avatars`·`options` 등 주입 가능한 인자로 대체해 공개 동작을 검증한다.

## 환경 준비

- `npm install` (`.npmrc`의 `bin-links=false` 유지)
- `scripts/orca-types.sh .` (`.orca/types`에 설치된 Orca 버전의 타입 정의 생성. Git Bash 등 bash 환경에서 실행하며, 특정 버전을 지정할 때는 `ORCA_VERSION` 환경 변수를 넘긴다)

## 테스트

- 단위 테스트 실행: `npm test` (`orca plugin test .`)
- 포맷·타입 검사: `npm run check` (`node node_modules/prettier/bin/prettier.cjs --check src README.md && node node_modules/typescript/bin/tsc -p .`)
- 타입 검사만: `npm run typecheck` (`node node_modules/typescript/bin/tsc -p .`)
- 포맷 정리: `npm run format` (`node node_modules/prettier/bin/prettier.cjs --write src README.md`)
- 로컬 Orca 실시간 개발 확인: `orca plugin dev watch .`
- CI(`.github/workflows/ci.yml`)는 PR 및 `main` push마다 `ubuntu-latest`(Node 22)에서 `npm ci`, `stablyai/orca` 최신 릴리스 태그를 자동 조회해 실행하는 `scripts/orca-types.sh .`, `npm run check`만 실행한다. `docs/**`, `.gitignore`, `LICENSE`, `assets/**`만 바뀐 변경에서는 건너뛰며(`README.md` 변경 시에는 실행), `npm test`(`orca plugin test .`)는 CI에 포함되지 않으므로 로컬에서 반드시 실행한다.

## UI 작업

`src/web/`의 Preact/htm 패널 UI, 레이아웃, 키보드 단축키 인터랙션, 다국어 문구 등 사용자가 보는 화면을 바꾸는 이슈.

## 간단한 구현에서 뺄 영역

`orca-plugin.json` 매니페스트·`capabilities`(`workspace:write`, `agent:read`, `storage:own`, `notifications:show`, `settings:own`)·`execution: "trusted-worker"` 설정, `src/protocol.ts`의 패널 ↔ 워커 공용 계약, `src/worker.ts`의 `orca` CLI 실행·답변 전송(`answerItem`)·채팅 열기(`openChat`)·보안/신뢰 경계 및 `storage:own`(`snoozes`, `answers`) 저장 포맷, `src/server/exec.ts`·`src/server/avatars.ts`의 OS별 프로세스 실행·실행 파일 검증·로컬 경로 탐색 코드. 이 영역을 건드리는 일은 `hard`다.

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

- `src/` 또는 `README.md`를 바꾼 이슈: `npm run check`(Prettier + `tsc`)와 `npm test`(`orca plugin test .`)가 모두 통과해야 한다.
- `src/web/` 또는 `src/i18n.ts` UI·문구 변경 이슈: 영어(`en`)·프랑스어(`fr`) 양쪽 문자열, 상태별(빈 상태·항목 다수·긴 텍스트·오류 배너) 표시 및 키보드 단축키(`J`/`K`/`Enter`/화살표/`R`/`C`/`?`) 동작을 확인한다.
- `src/worker.ts`·`src/server/` 변경 이슈: Windows(`win32`)와 macOS 양쪽 경로·오류 케이스를 단위 테스트로 검증한다.

## 맡기기 배치 (선택)

- 구현자: `antigravity:gemini-4-neon-high → claude:fable@high → codex:gpt-6.2-astra@high`
- 검토자: `claude:fable@high → codex:gpt-6.2-astra@high → antigravity:gemini-4-neon-high`
- 배치 방식: `여유 균형`

## 관리자 (선택)

- 관리자 도구: `claude, antigravity`
- 관리자 배치: `여유 균형`

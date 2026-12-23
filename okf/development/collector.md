---
type: Development Convention
title: 실행 기록 수집
description: AWS의 배치 실행을 Supabase에 쌓는 수집기의 흐름, 테이블, 실행 방법과 첫 화면 숫자를 세는 규칙.
tags: [development, conventions, collector, aws, supabase]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-22T09:00:00Z" }
sources:
  - id: design
    resource: 로컬 설계 문서(저장소에 없음) §4, §5, §8
    title: batchman 설계
  - id: migration
    resource: batchman 저장소의 supabase/migrations/*_runs.sql
    title: runs 스크립트
  - id: lanes
    resource: batchman 저장소의 supabase/migrations/*_run_lanes.sql
    title: run_lanes 스크립트
  - id: stop-code
    resource: https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_Task.html
    title: ECS Task의 stopCode
---

`collector/`는 웹과 따로 도는 패키지다. AWS에서는 읽기만 하고, 결과를 Supabase에 쓴다. 웹은 Supabase만 안다.[^design]

# 흐름

환경마다 다음을 한다. 한 환경이 실패해도 나머지는 계속한다.

1. ECS에서 끝난 배치 태스크를 읽어 `runs`에 저장한다. 키가 `env` + `task_id`라 다시 읽어도 두 번 세지 않는다.
2. 처음이거나 마지막 수집에서 50분이 넘게 지났거나 상세를 읽지 못한 태스크가 있으면, CloudWatch 로그로 지난 24시간의 빠진 실행을 채운다. ECS가 끝난 태스크를 약 1시간만 보여 주기 때문이다.
3. 상세를 못 읽은 실행은 로그를 찾기 전에 `UNKNOWN`으로 먼저 남긴다. 로그에서도 못 찾으면 화면이 알리고, 24시간 동안 수집할 때마다 다시 찾는다.
4. `environments`에 수집 시각을 남긴다. 실패하면 `last_error`에 이유를 남긴다.

| 파일 | 역할 |
| --- | --- |
| `collector/src/main.ts` | 한 번 또는 10분마다 실행 |
| `collector/src/collect.ts` | 환경별 수집 순서 |
| `collector/src/runs.ts` | 판정과 변환. AWS나 DB를 부르지 않는 순수 함수 |
| `collector/src/aws.ts`, `store.ts` | AWS 조회, Supabase 저장 |
| `src/lib/runs.ts`, `src/lib/run-summary.ts` | 첫 화면의 조회와 숫자 계산 |
| `src/lib/run-lanes.ts`, `src/app/night.tsx`, `src/app/cells.tsx` | 실행 도표의 칸 계산과 그리기 |

# 실행

`collector/.env.example`을 `collector/.env`로 복사해 값을 채운다. Node.js 24 이상이 필요하다.

| 명령 | 용도 |
| --- | --- |
| `pnpm --filter collector once` | 한 번 수집하고 끝냄 |
| `pnpm --filter collector watch` | 10분마다 반복 |
| `pnpm --filter collector test` | 테스트 |
| `pnpm --filter collector typecheck` | 타입 검사. 루트의 타입 검사에는 들어가지 않는다 |

# 규칙

- 저장소가 공개다. 클러스터·로그 그룹 이름, 계정 번호, ARN, 키, 실제 로그를 코드·문서·테스트에 적지 않는다. secret 키는 접근 규칙을 건너뛰므로 웹에 두지 않는다.
- AWS에는 읽기 명령만 쓴다.
- 상태는 ECS의 중지 코드(`stopCode`)를 먼저 보고, 스스로 끝났을 때만 종료 코드로 정한다. 아래 표를 따른다.
- 종료 코드는 설정에 적은 배치 컨테이너의 것만 본다. 시작한 태스크에 그 컨테이너가 없으면 저장하지 않고 설정 오류로 남긴다.
- 명령 인자는 저장하지 않는다. 비밀 값이 섞일 수 있고 가리는 규칙으로 다 막을 수 없다. 필요해지면 허용한 이름만 저장한다.
- 로그의 `completed`는 성공이 아니다. 뒤의 상태 값이 `COMPLETED`여야 성공이고, 상태 줄 없이 SIGTERM 줄이 있으면 `STOPPED`다. 둘 다 없으면 로그가 늦게 오는 것일 수 있어 `UNKNOWN`으로 두고, 마지막 줄과 끝난 것을 알아챈 시각에서 모두 15분이 넘어도 없으면 `FAILED`로 정한다. 로그로는 사람이 중지했는지 시스템이 종료시켰는지 알 수 없다.
- 예정 시각은 `utcTime()`으로 정리한 값만 저장한다. DB가 거부하는 값이 하나라도 섞이면 묶음 저장이 모두 실패한다.
- 판정에 쓰는 줄을 늘리면 `LOG_FILTER`에도 넣는다.
- 로그로 채운 기록(`source=log`)은 종료 코드, 중지 사유, 커밋이 비어 있다. 이미 있는 기록을 덮어쓰지 않는다.
- 로그 원문은 저장하지 않는다. 고객 정보가 섞여 있어 가리는 단계가 먼저 필요하다.
- 웹에서 `runs`의 행을 받아 세지 않는다. Supabase API는 기본으로 한 번에 1,000행까지만 돌려준다. `run_lanes()`처럼 배치마다 한 행으로 묶어 받는다.[^lanes] `run_counts()`는 이제 웹에서 쓰지 않는다.
- 새 테이블의 접근 규칙은 `is_allowed_user()`를 쓴다.[^migration]

- 수집기는 하나만 돌린다. 동시에 둘을 돌리는 경우는 다루지 않는다.
- 결과를 모르는 실행이 1,000개를 넘는 경우는 다루지 않는다. 다시 찾을 목록이 API의 행 제한에 잘린다.

# 중지 코드와 판정

AWS가 중단시킨 실행은 종료 코드가 0이어도 다 돌았다고 할 수 없어 실패로 본다.[^stop-code]

| `stopCode` | 뜻 | 판정 |
| --- | --- | --- |
| `EssentialContainerExited` 또는 없음 | 컨테이너가 스스로 끝남 | 종료 코드 0이면 `SUCCEEDED`, 아니면 `FAILED` |
| `UserInitiated` | 중지 요청을 받음 | `STOPPED` |
| `TaskFailedToStart` | 시작하지 못함 | `FAILED` |
| `SpotInterruption` | AWS가 Spot 용량을 회수함 | `FAILED` |
| `TerminationNotice` | AWS가 종료를 예고하고 내림 | `FAILED` |
| `InfrastructureHealth` | AWS 기반 시설 문제 | `FAILED` |
| `ServiceSchedulerInitiated` | ECS 서비스가 내림. 배치는 서비스가 아니라 나오지 않아야 한다 | `FAILED` |
| 그 밖의 새 값 | 알 수 없음 | `FAILED` |

# 첫 화면의 숫자

끝난 시각이 지난 24시간 안인 실행을 센다. 멈춘 배치는 실패한 **잡 종류** 수다. 중지된 실행과 결과를 모르는 실행은 전체에도 실패에도 넣지 않고 따로 알린다. 마지막 수집이 30분을 넘으면 수집이 멈췄다고 보인다. 수집이 멈췄거나, 한 번도 끝난 적이 없거나, 결과를 모르는 실행이 있으면, 실패가 없어도 "멈춘 배치가 없습니다"라고 하지 않는다.

# 첫 화면의 실행 도표

지난 24시간을 30분씩 48칸으로 나눠 배치마다 한 줄로 그린다. 실행이 몇 초 만에 끝나 하나씩 그리면 점이 되기 때문이다. 칸은 한국 시간 정각과 30분에 맞추고, 앞쪽 끝에 남는 몇 분은 첫 칸에 합친다. 색과 글꼴은 `docs/design/motion`의 토큰을 쓴다.

| 칸 | 뜻 |
| --- | --- |
| 채움 | 그 30분에 끝난 실행이 있고 실패가 없음 |
| 실패 | 그 30분에 실패가 하나라도 있음. 오래 돈 실행도 끝난 시각의 칸에만 표시 |
| 빈 칸 | 끝까지 수집했고 끝난 실행이 없음 |
| 빗금 | 아직 모름. 실행이 보이지 않는데 끝까지 수집하지 않았거나, 결과를 모르는 실행만 있음 |

- 제목의 숫자와 도표는 `run_lanes()`를 한 번 부른 결과로 함께 만든다. 따로 조회하면 그 사이에 저장된 실행 때문에 실패 줄 수가 제목과 어긋난다. 기준 시각은 초 단위로 맞추고, 그 뒤에 끝난 실행은 `endedBefore()`로 양쪽에서 똑같이 뺀다.
- 배치는 `coalesce(job_name, schedule_name)`으로 나눈다. 둘 다 없으면 "이름을 모르는 배치" 한 줄로 합친다.
- 실패가 있는 배치는 크게 펼쳐 최근에 실패한 것부터 놓고, 나머지는 "정상 배치"로 접어 둔다. 글은 가장 최근 실패의 시각과 종료 정보다.
- 중지됐거나 결과를 모르는 실행은 실패로 치지 않고 횟수에도 넣지 않는다. 몇 번인지는 칸의 설명과 제목 옆에 나오고, 접힌 배치에서는 화면 읽기 프로그램에도 알린다.

[^design]: batchman 설계
[^migration]: runs 스크립트
[^lanes]: run_lanes 스크립트
[^stop-code]: ECS Task의 stopCode

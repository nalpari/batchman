---
type: Development Convention
title: 실행 기록 수집
description: AWS의 배치 실행을 Supabase에 쌓는 수집기의 흐름, 테이블, 터미널과 앱에서 수집하는 방법, 자동 수집과 첫 화면 숫자를 세는 규칙.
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
  - id: app-collect
    resource: batchman 저장소의 supabase/migrations/*_app_collect.sql
    title: 앱 수집 스크립트
  - id: app-server
    resource: batchman 저장소의 src/lib/collect.ts
    title: 앱에서 수집하기
  - id: stop-code
    resource: https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_Task.html
    title: ECS Task의 stopCode
---

`collector/`는 AWS에서 읽기만 하고, 결과를 Supabase에 쓴다.[^design] 터미널에서 따로 돌리거나, 자기 PC에서 켠 앱이 같은 코드를 부른다([앱에서 수집](#앱에서-수집)). 화면은 Supabase만 읽는다.

# 흐름

환경마다 다음을 한다. 한 환경이 실패해도 나머지는 계속한다.

1. ECS에서 끝난 배치 태스크를 읽어 `runs`에 저장한다. 키가 `env` + `task_id`라 다시 읽어도 두 번 세지 않는다.
2. 처음이거나 마지막 수집에서 50분이 넘게 지났거나 상세를 읽지 못한 태스크가 있으면, CloudWatch 로그로 지난 24시간의 빠진 실행을 채운다. ECS가 끝난 태스크를 약 1시간만 보여 주기 때문이다.
3. 상세를 못 읽은 실행은 로그를 찾기 전에 `UNKNOWN`으로 먼저 남긴다. 로그에서도 못 찾으면 화면이 알리고, 24시간 동안 수집할 때마다 다시 찾는다.
4. `environments`에 수집 시각을 남긴다. 터미널 수집기는 실패하면 `last_error`에 이유를 남긴다. 앱은 `collections`에 분류한 이유만 남긴다.

| 파일 | 역할 |
| --- | --- |
| `collector/src/main.ts` | 한 번 또는 10분마다 실행 |
| `collector/src/collect.ts` | 환경별 수집 순서 |
| `collector/src/runs.ts` | 판정과 변환. AWS나 DB를 부르지 않는 순수 함수 |
| `collector/src/aws.ts`, `store.ts` | AWS 조회, Supabase 저장 |
| `src/lib/collect.ts`, `src/app/collect.tsx` | 앱에서 수집하기, 버튼과 자동 수집 |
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

# 앱에서 수집

자기 PC에서 켠 앱에서 AWS에 연결하면 첫 화면 머리글에 "지금 수집" 버튼과 마지막 수집 시각이 나온다. 환경은 QA만이다. AWS는 화면에서 고른 [로그인](aws-connection.md)으로 읽고, Supabase에는 구글로 로그인한 사람의 권한(RLS)으로 쓴다.[^app-server] secret 키는 쓰지 않는다.

준비할 것은 두 가지다. 없으면 버튼 자리에 무엇이 빠졌는지 나오고 자동 수집도 하지 않는다.

1. Supabase의 SQL Editor에서 `supabase/migrations/*_app_collect.sql`을 실행한다.[^app-collect] 이전 버전을 실행했어도 한 번 더 실행한다. 최종 상태는 같다. 이어서 `*_analyses.sql`을 실행한다. 자동 수집의 규칙(`start_collection()`)을 여기서 바꾸므로, `*_app_collect.sql`을 나중에 다시 실행하면 `*_analyses.sql`도 다시 실행한다. 새 Supabase 프로젝트면 `pnpm db:sql`로 모든 SQL을 이은 `supabase/setup.sql`을 만들어 한 번에 실행한다. 끝에 주석으로 적힌 사람 추가는 따로 한다. 비어 있는 데이터베이스에만 쓴다.
2. `.env.local`에 `AWS_REGION`, `BATCH_QA_CLUSTER`, `BATCH_QA_FAMILY`, `BATCH_QA_CONTAINER`, `BATCH_QA_LOG_GROUP`을 넣고 앱을 다시 켠다. `collector/.env`와 이름과 값이 같다. `SUPABASE_SECRET_KEY`는 옮기지 않는다.

버튼을 누르면 이렇게 돈다.

1. 화면이 [`POST /aws`](aws-connection.md#api)에 `collect`와 화면에서 본 AWS 로그인을 보낸다. 서버의 지금 로그인과 다르면 시작하지 않고 화면을 새로 받는다. 같으면 수집을 시작하고 바로 `job`을 답한다. 화면은 2초마다 그 `job`이 끝났는지 `collected`로 묻는다. 첫 수집이 요청 제한 시간(30초)을 넘길 수 있기 때문이다.
2. 서버가 AWS 로그인을 확인하고 `start_collection()`을 부른다. 같은 환경을 누가 수집하는 중이거나 최근 2분 안에 수집했으면 건너뛴다.
3. 터미널 수집기와 같은 `collectEnv()`로 수집하고, `finish_collection()`으로 건수, 결과, 마지막 수집 시각을 한 번에 남긴다. 남기지 못하면 성공이라고 하지 않는다.
4. 화면이 숫자와 도표를 새로 받는다. 실패한 실행이 있으면 뒤에서 [원인을 분석](ai-analysis.md)한다.

자동 수집은 화면이 열려 있는 동안 매시 0분, 10분, 20분, 30분, 40분, 50분에 한다. 화면을 열었거나 AWS에 막 연결됐을 때는 하지 않는다. 그 밖에는 버튼을 눌러야 수집한다. 여러 PC가 한꺼번에 묻지 않게 20초 안에서 조금씩 늦춘다. 숨겨진 탭에서는 하지 않고, 지난 때를 메우지도 않는다. 실패하면 이유를 보이고 다음 때에 다시 한다. 사용자가 연결을 끊었으면 멈춘다. AWS 상태나 실행 기록을 확인하지 못한 것이면 30초, 1분, 2분, 5분, 10분 간격으로 다섯 번까지 화면을 새로 받아 다시 확인한다. 그래도 안 되면 탭을 다시 볼 때까지 멈춘다.

- `start_collection()`은 잠금을 잡고 확인하므로 여러 사람이 동시에 불러도 하나만 시작한다. 자동 수집은 데이터베이스의 시계로 나눈 10분 칸마다 한 번만 성공한다. PC가 몇 대든 같다. 그 칸에서 버튼이나 터미널 수집기가 이미 수집했으면 그것으로 치고, 실패했으면 다른 PC가 다시 할 수 있다. 건너뛸 때는 몇 초 뒤에 다시 물을지 함께 답하고, 화면은 새로 받는다. 버튼은 끝난 지 2분이 지나면 받는다.
- 앱이 도중에 꺼지면 `collections`에 `RUNNING`이 남는다. 시작한 지 10분이 지나면 다음 수집이 `FAILED`로 닫는다. 앱의 수집은 9분이 되면 자격 증명을 기다리는 중이어도 멈추고, 뒤늦게 돌아온 작업은 아무것도 저장하지 못한다.
- 연결을 끊거나 다른 로그인으로 바꾸면 하던 수집을 바로 멈춘다. 더 읽지도 저장하지도 않는다. 그 전에 저장한 실행은 남는다.
- 수집 시각은 PC의 시계가 아니라 데이터베이스가 정한 시작 시각이다. PC마다 시계가 다르면 빠진 구간을 잘못 계산한다. 시계가 빠른 PC의 터미널 수집기가 미래의 시각을 남겼으면 화면, 데이터베이스, 로그로 채울지 정하는 곳에서 모두 언제 수집했는지 모르는 것으로 본다.
- 응답을 보낸 뒤에는 쿠키를 바꿀 수 없다. 수집하는 중에 토큰을 갱신하면 브라우저의 로그인이 풀리므로, 15분 안에 만료될 토큰은 응답하기 전에 갱신하고 수집과 이어지는 원인 분석에는 갱신하지 않는 클라이언트를 쓴다.
- 브라우저, 서버 로그, `collections`에는 건수와 분류한 이유만 남긴다. 오류 원문에는 계정 번호나 ARN이 들어 있을 수 있다. 이유는 AWS의 오류 이름과 수집기가 던지는 문구로 나눈다. 수집기의 문구를 바꾸면 `collect.ts`의 `reasonOf()`도 맞춘다.
- 허용된 사람이 직접 쓰는 테이블은 `runs`뿐이고, `app_collect`가 켜진 환경에 넣고 고치기만 된다. `env`와 `task_id`는 바꿀 수 없다. `collections`와 `environments`는 정해 둔 함수로만 바뀐다. 지우기는 아무도 못 한다.
- 허용된 사람이 Supabase API를 직접 부르면 열린 환경의 `runs` 내용은 고칠 수 있다. 각자 PC에서 자기 권한으로 쓰기로 정했으므로 막지 않는다.

## 다른 환경 열기

처음에는 `qa`만 열려 있다. 관리자가 SQL Editor에서 아래 한 줄을 실행하면 데이터베이스가 그 환경의 앱 수집을 받는다. 라이브는 `prd`다. 닫을 때는 `false`로 바꾼다. 앱 사용자는 이 값을 바꿀 수 없다.

```sql
update public.environments set app_collect = true where code = 'qd';
```

화면은 아직 QA만 본다(`src/lib/runs.ts`의 `ENV`). 다른 환경을 화면에서 수집하려면 환경 스위치를 만들고 `.env.local`에 그 환경의 `BATCH_QD_*` 값도 넣어야 한다.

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
- ECS의 종료 사유는 ARN을 `[ARN]`, 12자리 계정 번호를 `[계정]`으로 가려 저장한다. 가리기 전에 저장된 행은 그대로다.
- 로그 원문은 저장하지 않는다. 고객 정보가 섞여 있다. 원인 분석이 근거로 고른 줄만 [가려서](ai-analysis.md#가리는-규칙) 저장한다.
- 웹에서 `runs`의 행을 받아 세지 않는다. Supabase API는 기본으로 한 번에 1,000행까지만 돌려준다. `run_lanes()`처럼 배치마다 한 행으로 묶어 받는다.[^lanes] `run_counts()`는 이제 웹에서 쓰지 않는다.
- 새 테이블의 접근 규칙은 `is_allowed_user()`를 쓴다.[^migration]

- 터미널 수집기는 하나만 돌린다. `start_collection()`을 거치지 않아 앱의 수집과 겹칠 수 있다. 앱은 터미널 수집기가 남긴 수집 시각은 보지만, 도는 중인지는 모른다.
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
[^app-collect]: 앱 수집 스크립트
[^app-server]: 앱에서 수집하기
[^stop-code]: ECS Task의 stopCode

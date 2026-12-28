---
type: Development Convention
title: AWS 연결 상태와 로그인
description: 앱을 연 사람의 AWS 로그인이 통하는지 첫 화면에 보이고 SSO나 Key로 로그인하는 기능의 켜는 방법, 이 PC에서만 열리는 가드, 상태를 정하는 규칙, 로그인과 연결 끊기, 자격 증명을 찾는 방법.
tags: [development, conventions, aws, security]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-23T08:50:00Z" }
sources:
  - id: guard
    resource: batchman 저장소의 src/lib/local.ts
    title: 이 PC 확인
  - id: status
    resource: batchman 저장소의 src/lib/aws.ts
    title: AWS 상태 확인
  - id: choice
    resource: batchman 저장소의 src/lib/aws-choice.ts
    title: 고른 로그인과 키 보관
  - id: login
    resource: batchman 저장소의 src/lib/aws-login.ts
    title: AWS 로그인과 연결 끊기
  - id: route
    resource: batchman 저장소의 src/app/aws/route.ts
    title: AWS 로그인 API
  - id: next-action-log
    resource: batchman 저장소의 node_modules/next/dist/docs/app/api-reference/config/next-config-js/logging.md
    title: Next.js 서버 함수 로그
  - id: next-forwarded
    resource: batchman 저장소의 node_modules/next/dist/server/base-server.js
    title: Next.js가 x-forwarded-for를 채우는 코드
---

각자 자기 PC에서 앱을 켜고 자기 AWS 로그인을 쓴다. 첫 화면 머리글에 그 로그인이 지금 통하는지 보이고, 거기서 로그인하거나 연결을 끊는다. 이 로그인으로 [앱에서 수집](collector.md#앱에서-수집)한다.

# 켜기

`.env.local`에 넣고 서버를 다시 켠다. 이름은 `.env.example`에 있다.

| 이름 | 값 |
| --- | --- |
| `BATCHMAN_LOCAL` | `1`이면 켠다. 없으면 꺼져 있고 화면에 아무것도 나오지 않는다. 배포한 서버에는 넣지 않는다. |
| `AWS_PROFILE` | 화면에서 아직 아무것도 고르지 않았을 때 쓸 프로필 이름. 비우면 기본 자격 증명을 쓰고 화면에 "기본"으로 보인다. |

# 이 PC에서만 열리는 가드

이 PC의 AWS 로그인을 쓰는 기능은 모두 `isLocalRequest()`를 거친다.[^guard] 세 가지가 모두 맞아야 열린다.

1. `BATCHMAN_LOCAL=1`이다.
2. 요청이 이 PC에서 바로 왔다. 접속한 소켓의 주소가 루프백이고, 프록시를 거쳤다는 헤더가 없어야 한다.
3. `Host`가 `localhost`, `127.0.0.1`, `[::1]` 중 하나다. 포트는 붙어도 된다. 다른 사이트가 자기 도메인을 이 PC의 주소로 돌려놓고(DNS rebinding) 부르는 것을 막는다. hosts 파일의 별칭으로 열면 AWS 상태가 나오지 않는다.

- `Host`나 `x-forwarded-for`만 보고 이 PC라고 판단하지 않는다. 클라이언트가 바꿀 수 있고, Next는 받은 `x-forwarded-for`를 그대로 넘긴다.[^next-forwarded]
- Next의 화면 코드는 소켓을 볼 수 없다. 그래서 `src/instrumentation.ts`가 서버를 켤 때 `markLocalRequests()`를 부르고, 이 함수가 Next보다 먼저 요청을 받아 표시 헤더를 단다. 값은 서버를 켤 때마다 새로 만들고, 밖에서 보낸 같은 이름의 헤더는 지운다.
- `next dev`는 같은 네트워크의 다른 PC에서도 열린다. 다른 PC에서는 화면이 열려도 AWS 상태가 나오지 않는다.

# 상태

`getAwsStatus()`가 STS `GetCallerIdentity`를 한 번 불러 정한다.[^status] 토큰 파일의 만료 시각으로 추측하지 않는다.

| 화면 | 뜻 |
| --- | --- |
| AWS 확인 중 | 답을 기다린다. |
| AWS 연결됨 (SSO · 프로필 이름) | 화면에서 고른 SSO 프로필을 AWS가 받아들였다. |
| AWS 연결됨 (Key · ****끝 4자리) | 저장한 키를 AWS가 받아들였다. |
| AWS 연결됨 (프로필 이름) | 화면에서 고르지 않았고, `AWS_PROFILE`의 자격 증명을 AWS가 받아들였다. |
| AWS 연결 안 됨 | 프로필이나 자격 증명이 없거나, 만료됐거나, 틀렸다. 또는 사용자가 연결을 끊었다. |
| AWS 로그인 중 | 로그인 요청의 답이나, SSO 로그인 창에서 마치기를 기다린다. 뒤의 점이 하나씩 늘어난다. |
| AWS 연결 끊는 중 | 끊는 요청의 답을 기다린다. |
| AWS 확인 실패 | 네트워크 문제, 8초 초과, 계정 번호·ARN·사용자 ID가 빠지거나 공백뿐인 응답 등으로 연결됐는지 알 수 없다. |

- 어느 로그인을 쓸지는 `currentLogin()` 한 곳에서 정한다. 화면에서 고른 것이 있으면 그것을, 없으면 `AWS_PROFILE`을 쓴다.
- 가드가 닫혀 있거나 허용된 사용자가 아니면 AWS를 부르지 않고 `null`을 돌려준다.
- 브라우저에는 상태, 방식, 프로필 이름이나 Access Key ID 끝 4자리, `id`, `keyLeft`만 보낸다. 계정 번호, ARN, 사용자 ID, 키, 오류 원문은 보내지 않고 로그에도 남기지 않는다. 로그에는 오류 이름만 남긴다. 막지 못하는 경우가 하나 있다([알려진 한계](#알려진-한계)).
- SDK는 임시 자격 증명을 갱신하지 못하면 오류 원문을 콘솔에 찍는다. 그래서 `fromIni`에 아무것도 찍지 않는 logger를 넘긴다. SDK의 `NoOpLogger`를 넘기면 SDK가 다시 `console`을 쓰므로 안 된다.
- AWS의 답은 Promise가 아니라 콜백으로 받고, 판정만 Promise로 넘긴다. `next dev`는 화면을 만들며 `await`한 값과 오류를 개발용 웹소켓(`/_next/hmr`)으로 브라우저에 보낸다. `await` 뒤에 값을 버려도 나간다.
- 이 부분을 고치거나 Next를 올리면 가짜 STS로 `next dev`의 웹소켓 내용까지 검사한다. 콜백으로 바꾸기 전에는 서버를 켠 뒤 첫 화면에서 새지 않고 두 번째부터 새는 경우가 많았으므로, 화면을 여러 번 연다.
- 결과를 캐시하지 않는다. 화면을 다시 열면 새로 확인하고, 주기적으로 다시 묻지 않는다. "AWS 확인 실패"일 때만 [정해 둔 횟수](collector.md#앱에서-수집)만큼 다시 확인한다.
- 제목과 도표가 기다리지 않도록 `Suspense` 안에서 확인한다.
- 상태를 주는 API 주소를 따로 두지 않는다. 화면을 만들 때만 확인하므로 다른 사이트가 읽을 수 없다.

# 로그인과 연결 끊기

"AWS 연결 안 됨"이나 "AWS 확인 실패"를 누르면 SSO와 Key 중에서 고른다. 한 번에 한 방식만 쓴다. 고른 방식은 저장소 밖의 `~/.batchman/aws-login.json`에 적는다.[^choice] 비밀이 아닌 방식, 프로필 이름, Access Key ID 끝 4자리, 고를 때마다 새로 만드는 무작위 `id`, 저장한 키가 남아 있을 수 있다는 표시(`keyLeft`)만 들어간다. 임시 파일에 쓴 뒤 이름을 바꾼다.

| 동작 | 하는 일 |
| --- | --- |
| SSO 로그인 | `~/.aws/config`의 SSO 프로필 중 고른 것으로 `aws sso login --profile <이름>`을 실행한다. 성공하면 그 프로필을 SSO로만 쓰고, 쓰던 키가 있으면 지운다. |
| Key 로그인 | 입력한 키로 STS를 불러 성공했을 때만 Windows 자격 증명 관리자나 macOS 키체인에 저장한다. PC의 SSO 로그인은 그대로 둔다. |
| 연결 끊기 | 한 번 확인한 뒤 저장한 키를 지우고 `none`을 적는다. `aws sso logout`은 실행하지 않는다. 다른 도구도 쓰는 PC의 AWS 로그인이 풀리기 때문이다. |

- 연결을 끊으면 `AWS_PROFILE`로 되돌아가지 않는다. 다시 쓰려면 화면에서 로그인한다. `AWS_PROFILE`이 SSO 프로필이 아니면 목록에 없으므로 `~/.batchman/aws-login.json`을 지운다. Key를 쓰던 경우에는 이 파일을 지우기 전에 화면에서 키부터 지운다("연결 끊기", "저장한 키 지우기", "남은 키 지우기" 중 보이는 것). 파일만 지우면 키가 저장소에 남는다. 이 파일이 깨졌거나 값의 모양이 틀려도 끊긴 것으로 본다. 파일이 있는데 읽지 못하면 화면에는 연결 안 됨으로 보이고, 로그인·연결 끊기·키 지우기는 아무것도 바꾸지 않고 실패한다.
- SSO 프로필 목록은 SDK와 같은 파서(`@smithy/core/config`)로 `~/.aws/config`만 읽는다. `credentials`에만 있는 항목과 `sso-session` 같은 다른 섹션은 뺀다. 쓰는 함수는 SDK 내부용으로 표시돼 있어 버전을 올리면 바뀔 수 있다. 그러면 `aws-login.test.ts`의 목록 테스트가 실패한다. 시작 URL과 리전(`sso_session`을 쓰면 그 세션의 것), `sso_account_id`, `sso_role_name`이 모두 있는 것이다. 이름에 공백이 있으면 SDK가 읽지 못해 목록에 없다. SSO 프로필을 원본으로 쓰는 역할 프로필은 목록에 없다. 앱은 프로필을 만들지 않고 `aws configure sso`를 안내한다.
- `aws`에는 셸을 거치지 않고 인자를 배열로 넘긴다.[^login] 프로필 이름은 목록과 정확히 같아야 한다. 출력은 읽지 않고 버린다.
- SSO 로그인은 5분이 지나거나 "그만두기"를 누르면 멈춘다. 그동안 다른 로그인이나 연결 끊기는 받지 않는다. 서버가 꺼지면 `aws`도 끝난다. macOS에서 서버를 `kill -9`로 끄면 남을 수 있다.
- 저장한 키에도 선택 파일과 같은 `id`를 넣는다. `id`나 끝 4자리가 다르거나 저장된 모양이 틀리면 그 키를 쓰지 않고 연결 안 됨으로 본다. 지우기 전에도 같은 조건으로 확인한다. Key 로그인은 선택 파일을 먼저 쓰고 키를 저장하며, 저장하지 못하면 선택 파일을 되돌린다.
- Key에서 다른 방식으로 바꾸거나 끊을 때 키를 지우지 못하면 바꾸지 않고 알린다. 쓰던 키가 없으면 키 저장소가 고장 나도 SSO 로그인과 연결 끊기는 된다.
- 쓰던 키라고 확인되지 않은 키는 저절로 지우지 않는다. 선택 파일이 없거나 깨졌는데 저장소에 키가 있거나 저장소를 읽지 못하면 `keyLeft`를 적고, 화면에 "남은 키 지우기"를 보인다. 누르면 저장소에 있는 키의 끝 4자리를 보여 한 번 확인받고, 지금 연결은 그대로 둔다. 요청에는 그때 저장소에서 읽은 항목의 `tag`를 실어, 확인하는 사이 키가 바뀌었으면 지우지 않는다. `tag`는 서버를 켤 때마다 달라지는 값으로 만들어 키를 알아낼 수 없다.
- 연결 끊기와 키 지우기 요청에는 사용자가 확인한 방식, 이름, `id`를 싣는다. 그사이 바뀌었으면 하지 않고 화면을 새로 받아 다시 확인받는다. 끝 4자리가 같은 다른 키나 같은 프로필의 재로그인도 구분한다.
- 키를 바꾸다 멈춰 저장된 키가 화면의 키와 다르면 지우지 않는다. 저장된 키가 이미 끊은 것일 수 있어 다시 쓰지도 않는다. 연결을 끊고 `keyLeft`를 적어 "남은 키 지우기"로 확인받는다.
- 답을 기다리는 동안 버튼과 머리글에 "로그인 중"으로 보이고, 버튼과 입력 칸을 막고, 머리글을 눌러도 접거나 펴지 않는다. SSO 창을 기다리는 동안은 오래 걸릴 수 있어 접었다 펼 수 있고 "그만두기"를 누를 수 있다. [저장소 연결](ai-analysis.md#저장소-연결)도 같은 모양으로 막는다. 서버도 하나를 처리하는 동안 다른 요청에는 `busy`로 답한다. 요청마다 30초 안에 답이 끝나지 않으면 풀고 새로고침을 안내한다. SSO 로그인은 진행을 나눠 물으므로 이 제한에 걸리지 않는다.
- 키 저장소는 `@napi-rs/keyring`으로 쓴다. 항목 이름은 서비스 `batchman`, 계정 `aws-key`다. 네이티브 모듈이라 import에 `turbopackIgnore`를 달아 묶지 않는다.

## API

동작은 모두 `POST /aws` 하나로 들어온다.[^route] 아래가 모두 맞아야 열리고, 아니면 403이다.

1. `Origin`이 요청의 스킴과 `Host`를 합친 것과 같다. `Origin`이 없어도 거절한다. 다른 사이트나 같은 PC의 다른 포트가 부르지 못한다.
2. [이 PC에서만 열리는 가드](#이-pc에서만-열리는-가드)를 통과한다.
3. 허용된 사용자다.

- 서버 액션으로 바꾸지 않는다. `next dev`가 서버 액션의 인자를 터미널에 찍어 비밀 키가 남는다.[^next-action-log]
- 연결을 끊거나 다른 로그인으로 바꾸면 전의 로그인으로 하던 수집과 [원인 분석](ai-analysis.md)을 멈춘다.
- 수집(`collect`)과 진행 확인(`collected`)도 여기로 들어온다. 하는 일은 [앱에서 수집](collector.md#앱에서-수집)에 있다.
- `repo`와 `repo-off`는 [참조할 저장소](ai-analysis.md#저장소-연결)를 연결하고 끊는다. GitHub 토큰이 실려 오므로 서버 액션으로 바꾸지 않는다.
- `analyzed`는 이 PC의 원인 분석이 도는 중인지와 끝낸 건수만 답한다. `redo`는 고른 실행 하나의 [분석을 다시 받는다](ai-analysis.md#다시-받기). 맡았는지만 답하고 결과는 기다리지 않는다.
- 응답에는 분류한 오류 이름만 넣고, 화면 문구는 `src/app/aws-login.tsx`가 정한다.
- 저장한 키는 SDK에만 넘기고 화면을 만드는 코드에서 `await`하지 않는다. 이유는 [상태](#상태)의 콜백 규칙과 같다.

# 자격 증명을 찾는 방법

- 상태 확인과 수집이 같은 `credentialsFor()`를 쓴다.
- 화면에서 SSO 프로필을 골랐으면 그 프로필의 SSO로만 찾는다(`fromSSO`). `fromIni`는 같은 이름의 고정 키가 있으면 그 키를 먼저 써서, SSO로 보이는데 다른 계정일 수 있다.
- `AWS_PROFILE`로 정했으면 그 프로필로만 찾는다(`fromIni`). 못 찾으면 연결 안 됨이다.
- Key로 로그인했으면 저장한 키만 쓴다.
- 정하지 않았으면 환경변수의 키, `default` 프로필 순서로 찾는다.
- SDK의 기본 체인은 쓰지 않는다. 못 찾으면 서버에 붙은 역할(컨테이너, 인스턴스 메타데이터)로 넘어가기 때문이다. 프로필 설정에 `credential_source`로 그런 역할을 직접 적었다면 그 설정을 따른다.

프로필에서 자격 증명을 얻는 동작은 AWS SDK의 표준을 따르고 `aws` CLI와 같다. 그래서 프로필 설정에 따라 화면을 여는 것만으로 다음 일이 생길 수 있다. 코드로 막지 않기로 정했다.

- 프로필이 `credential_process`로 자격 증명을 얻게 설정된 경우에만 거기 적힌 명령이 실행될 수 있다. 같은 프로필에 고정 키가 있으면 SDK는 키를 먼저 쓴다.
- 프로필이 갱신할 수 있는 SSO 세션(`sso_session`)을 쓰는 경우에만, 토큰이 곧 만료되면 SDK가 갱신을 시도하고 `~/.aws/sso/cache`의 파일이 바뀔 수 있다. `sso_start_url`만 적은 예전 방식은 갱신하지 않는다.
- `aws login`으로 만든 프로필(`login_session`)이면 로그인 토큰이 곧 만료되거나 AWS가 키를 거부할 때 SDK가 갱신을 시도하고, `~/.aws/login/cache`의 파일이 바뀔 수 있다.
- 역할을 맡는 프로필이면 STS `AssumeRole`을, SSO 프로필이면 SSO `GetRoleCredentials`도 부른다.

# 알려진 한계

`mfa_serial`과 `source_profile`이 있는 역할 프로필에서 오류 원문이 나갈 수 있다. 원본 프로필이 고정 키가 아니라 다른 역할이나 `credential_process` 등이고, 거기서 자격 증명을 얻지 못한 경우다.

- 오류 원문은 서버 로그에 남고, `next dev`에서는 브라우저 콘솔에도 나올 수 있다. 계정 번호나 ARN이 들어 있을 수 있고, `credential_process`면 실행한 명령 줄도 들어간다.
- 이 앱은 MFA 코드를 받지 않아 SDK가 원본의 답을 기다리지 않고 끝낸다. 뒤늦은 실패는 아무도 처리하지 않아 Next가 원문을 찍는다. 위의 logger로는 막히지 않는다.
- 원본이 고정 키인 흔한 MFA 프로필과, `mfa_serial`이 없는 SSO 프로필은 해당하지 않는다.

[^guard]: 이 PC 확인
[^status]: AWS 상태 확인
[^choice]: 고른 로그인과 키 보관
[^login]: AWS 로그인과 연결 끊기
[^route]: AWS 로그인 API
[^next-action-log]: Next.js 서버 함수 로그
[^next-forwarded]: Next.js가 x-forwarded-for를 채우는 코드

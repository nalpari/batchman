# Directory Update Log

## 2027-01-01

* **Update**: 잘린 XML 뒤의 오류를 남기는 규칙과, 닫히는 곳을 모르는 본문을 오류 문구에서 끝내는 것, API 키로 로그인한 AI 프로그램을 쓰지 않는 것, 프로그램마다 구분하는 방법과 한계를 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: AWS 로그인을 계정마다 따로 저장하는 것, 연결 끊기와 키 지우기가 보고 있는 환경의 계정에만 적용되는 것, 전에 쓰던 파일과 저장소 항목을 읽는 방법, 새로 생긴 한계를 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영. [실행 기록 수집](development/collector.md)과 [AI 원인 분석](development/ai-analysis.md)도 맞춤.
* **Update**: `main`의 2026-12-29 변경을 합침. 수집을 환경마다 따로 진행하는 규칙은 [실행 기록 수집](development/collector.md)에 살리고, 전용 프로필(`BATCH_<환경>_PROFILE`) 로그인은 계정 번호로 프로필을 찾는 [지금 방식](development/aws-connection.md#환경마다-다른-계정)이 대신함.

## 2026-12-31

* **Update**: 기억한 SSO 프로필이 통하지 않을 때 "다른 프로필로 로그인"으로 다시 고르는 것을 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영.
* **Update**: 배치 설정을 `.env.local`에서 Supabase의 `env` 표로 옮긴 것을 [실행 기록 수집](development/collector.md)에, 계정 번호로 SSO 프로필을 찾고 Key를 계정이 같은 환경에서만 쓰는 것, 개발 서버에서 저절로 켜는 것, `AWS_PROFILE`과 `BATCH_<환경>_PROFILE`을 없앤 것, 프로필 파일을 동기로 읽는 이유를 [AWS 연결 상태와 로그인](development/aws-connection.md)에, `CODE_REPO`와 "코드도 함께 보기"를 [AI 원인 분석](development/ai-analysis.md)에 반영. [로그인과 접근 확인](development/auth.md)과 [batchman](projects/batchman.md)도 맞춤.
* **Update**: `start_collection()`이 환경 행을 잠근 뒤 시각을 다시 읽는 것을 [실행 기록 수집](development/collector.md)에 반영.
* **Update**: AI 설정을 읽지 못했을 때와 화면이 끊은 요청일 때 저장하지 않는 것, "하던 분석"을 AI에 첫 글을 보낸 때부터로 보는 것, 꺾쇠로 쪼갠 지시를 찾는 것, 로그 스트림 하나가 없어진 실행만 건너뛰는 것을 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 배치 인자에 든 문구를 판정에 쓰지 않고, 잡의 시작과 완료를 기록 하나씩 세는 것을 [실행 기록 수집](development/collector.md)에 반영.
* **Update**: 설정 화면과 AI 선택의 리뷰 지적을 고친 것을 반영. 바꾼 항목만 저장하는 것, 막힘을 지금 모델에만 적는 것, 글을 넣기 직전의 확인, Codex의 성공 기준, 꺾쇠 안의 글 검사, 로그를 읽을 수 없는 환경을 쉬게 하는 것, Grok을 `-p -`로 부르는 방법과 남는 위험을 [AI 원인 분석](development/ai-analysis.md)에, 환경을 바꿔도 이어지는 자동 수집과 열렸는지 확인하지 못했을 때를 [실행 기록 수집](development/collector.md)에, `ai-save`가 받는 값을 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영.
* **Update**: 전체 리뷰의 지적을 고친 것을 반영. 로그의 판정이 엇갈리면 성공으로 보지 않는 것, 묶음 저장을 막는 값을 빼는 것, 로그를 읽는 한도, 터미널 수집기가 분류한 이유만 남기는 것, 미래의 수집 시각, `start_collection()`의 잠금을 [실행 기록 수집](development/collector.md)에, `AWS_PROFILE`과 같은 프로필도 환경 전용으로 보는 것과 SSO 로그인을 그만두는 때를 [AWS 연결 상태와 로그인](development/aws-connection.md)에, 잘린 GitHub 목록과 저장소 연결의 차례, 다시 받기와 겹친 자동 분석을 [AI 원인 분석](development/ai-analysis.md)에, 서버 로그에 남기는 것과 틀 안에 띄우기를 막는 헤더를 [로그인과 접근 확인](development/auth.md)에 반영.
* **Update**: 비밀 값이 덜 가려지던 것을 고친 내용을 [AI 원인 분석](development/ai-analysis.md)에 반영. 비밀 값이 끝나는 곳을 정하는 기준, 로그처럼 생긴 줄이 든 여러 줄 값, 라벨 속의 보이지 않는 글자, 시각이 없는 이벤트, 소스에서 이어 쓴 값과 숫자로 적은 값, AI의 답에 적힌 영어 비밀번호, 띄어 쓰거나 한글로 적은 비밀 이름, 어노테이션 다음 줄의 비밀 이름, 여러 줄 글의 뒤나 닫는 줄의 주석에만 있는 비밀 이름, 따옴표가 든 주소의 비밀번호를 다루고, 닫힌 따옴표와 SQL의 자리 표시자, 한 줄 `Failing row` 뒤의 오류 원인을 남기며 남는 한계를 더함.
* **Update**: OpenRouter를 빼고 PC에 로그인된 Claude, GPT, Gemini, Grok으로 분석하는 것, 프로그램마다 기능을 끄는 방법과 남는 위험, 고른 AI가 막혔을 때의 규칙을 [AI 원인 분석](development/ai-analysis.md)에 반영. 설정 창과 내 계정을 더하고 저장소 연결과 수집 버튼을 옮긴 것을 [AWS 연결 상태와 로그인](development/aws-connection.md), [실행 기록 수집](development/collector.md), [로그인과 접근 확인](development/auth.md), [batchman](projects/batchman.md)에 반영.

## 2026-12-29

* **Update**: 전용 프로필로 SSO 로그인하면 그 환경만 바뀌고 함께 쓰는 선택과 저장한 키는 그대로 두는 것, `AWS_PROFILE`과 같은 전용 프로필도 그 환경의 것으로 보는 것, 연결을 끊었으면 기본 자격 증명으로 넘어가지 않는 것을 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영.
* **Update**: 한 환경이 끝나지 않아도 끝난 환경의 결과를 보이고 다시 수집하는 것과, 수집 요청이 통째로 실패한 이유도 환경마다 남겨 새로 연 화면에 보이는 것을 [실행 기록 수집](development/collector.md)에 반영.
* **Update**: 보고 있는 환경에 빠진 것이 있어도 수집 요청이 통째로 실패한 이유를 보이는 것을 [실행 기록 수집](development/collector.md)에 반영.
* **Update**: 틀린 계정 번호와 확인 실패를 막는 것, 화면이 신원을 잊는 때, 고치지 않기로 한 한계를 [AWS 연결 상태와 로그인](development/aws-connection.md)에, 전환하는 동안 머리글을 막는 것을 [실행 기록 수집](development/collector.md)에, `pnpm analyze:try`의 계정 확인을 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 전용 프로필을 공통 선택으로 남기지 않는 것, 전용 환경의 SSO 전용 로그인, 계정 번호 대조, 화면에서 신원을 잠깐 다시 쓰는 규칙을 [AWS 연결 상태와 로그인](development/aws-connection.md)에, 전환할 때의 표시와 나란히 읽기, 고치지 않기로 한 한계를 [실행 기록 수집](development/collector.md)에 반영. [로그인과 접근 확인](development/auth.md)도 맞춤.
* **Update**: 화면에서 QD, QA, 라이브를 바꾸고 설정한 환경을 모두 수집하고 분석하는 것을 [실행 기록 수집](development/collector.md)에, 환경마다 다른 계정을 쓰는 규칙을 [AWS 연결 상태와 로그인](development/aws-connection.md)에, 환경별 한도와 `--env`를 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 리뷰에서 나온 결함을 고친 것을 [AI 원인 분석](development/ai-analysis.md)에 반영. 소스 가리기는 이름이 값보다 뒤에 오는 줄, `= {` 다음의 여러 줄 값, 점으로 이은 이름(`api.key`)을 가린다. 로그 가리기는 비밀 라벨 뒤 문구에 이어진 값을 `***`로 적고, 가린 글자 수를 원래 글자 기준으로 맞추고, 여러 줄 `Failing row`와 한글 이메일 앞부분을 가린다. CodeCommit 폴더 한도는 읽어 둔 폴더까지 넣어 세고, 한도에 걸려 끝까지 보지 못한 파일은 고르지 않는다. 수정 프롬프트 검사는 "실행해 …", "호출해 …", "배치를 돌려 …"처럼 이어지는 지시를 빼고, "실패한 경우 빈 목록을 돌려주세요"는 통과시킨다.

## 2026-12-28

* **Update**: 값을 돌려달라는 말을 막지 않는 기준과, CodeCommit 폴더를 여는 횟수를 실행마다 세는 것을 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 수정 프롬프트의 검사를 다시 엄격하게 하고 통째로 버리는 대신 걸린 문장만 빼는 것과, 고치지 않기로 한 한계를 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 호출이나 재시도가 어떻게 되는지 서술하는 문장을 통과시키는 기준과, `pnpm analyze:try`가 확인한 점을 버린 이유를 보이는 것을 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 코드가 하는 일의 설명과 다시 실행하라는 말을 구분하고, 답 전체 대신 그 문장만 빼는 것과 `pnpm analyze:try`가 이유를 보이는 것을 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 로그인과 저장소 연결을 기다리는 동안 머리글에 하는 중이라고 보이고 누르지 못하게 한 것을 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영.
* **Update**: 다시 받다가 꺼진 실행을 자동 분석이 이어받을 때 표시를 비우는 것과, 다시 받을 때마다 화면을 새로 확인하는 것을 [AI 원인 분석](development/ai-analysis.md)에 반영하고 고치지 않기로 한 한계를 더함.
* **Update**: 실패한 실행 하나의 분석을 버튼으로 다시 받는 기능과 `redo_analysis()`를 [AI 원인 분석](development/ai-analysis.md)에, `redo` 동작을 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영.
* **Update**: 새 Supabase 프로젝트에 한 번에 실행할 SQL을 만드는 `pnpm db:sql`을 [실행 기록 수집](development/collector.md)에 추가.
* **Update**: 소스와 AI의 답에서 비밀 값을 가리는 범위, 수정 프롬프트에 넣지 않는 것과 보류하는 조건, 저장소를 끊었을 때의 분석, 파일을 고르는 규칙, 5분이 다 됐을 때의 횟수, 판정에 쓰는 줄이 없는 로그를 찾는 방법을 [AI 원인 분석](development/ai-analysis.md)에 반영하고 한계를 더함.
* **Update**: CodeCommit이나 GitHub 저장소를 연결해 오류가 난 줄의 소스를 함께 보고, 소스로 확인한 점과 수정 프롬프트를 남기는 기능을 [AI 원인 분석](development/ai-analysis.md)에 반영. [AWS 연결 상태와 로그인](development/aws-connection.md)의 API와 [batchman](projects/batchman.md)의 의존성도 맞춤.
* **Update**: 가린 값을 종류 없이 글자마다 `*`로 적어 길이와 구분 기호를 남기고, 전화번호는 첫 묶음만, 비밀 값은 언제나 `***`로 적도록 바꾼 것을 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 지난 실행 하나로 분석을 시험하는 `pnpm analyze:try`와, 세 번째 리뷰에서 나왔지만 고치지 않기로 한 한계를 [AI 원인 분석](development/ai-analysis.md)에 반영. [batchman](projects/batchman.md)의 명령에도 추가.
* **Update**: 두 번째 리뷰를 반영해 이름표가 붙은 값을 먼저 가리는 것, 본문이 닫히는 곳을 찾는 규칙, 재실행 안내 문구, 403 처리, 환경 행 잠금, 화면을 다시 확인하는 규칙, 고치지 않기로 한 한계를 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 자동 수집을 매시 0분부터 10분마다 한 번으로 바꾼 것을 [실행 기록 수집](development/collector.md)에, 안전한 것만 남기는 가리기, 15,000자 한도, 여러 PC를 합친 분석 한도, 키 확인을 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Update**: 리뷰를 반영해 재실행을 권하는 답을 통째로 보류하는 것, 답의 형식을 엄격히 확인하는 것, AI에 보낸 뒤 멈춘 시도를 횟수에 넣는 것, 배정과 종료 때 다시 확인하는 조건, 진행을 놓치지 않는 규칙을 [AI 원인 분석](development/ai-analysis.md)에 반영.
* **Creation**: 실패한 실행의 원인을 AI로 분석해 저장하고 보이는 기능을 추가하고 [AI 원인 분석](development/ai-analysis.md)을 추가. [실행 기록 수집](development/collector.md)에 수집 뒤에 이어지는 분석과 토큰 갱신 기준을, [AWS 연결 상태와 로그인](development/aws-connection.md)에 API와 연결이 바뀔 때의 처리를, [batchman](projects/batchman.md)에 새 화면을 반영.

## 2026-12-24

* **Update**: 리뷰를 반영해 앱 수집을 열린 환경(`app_collect`)으로 제한하고 여는 방법, 두 함수로만 시작하고 끝내는 것, 연결이 바뀌면 멈추는 것, 10분 간격과 다시 확인하는 규칙, 종료 사유 가리기를 [실행 기록 수집](development/collector.md)에 반영. [AWS 연결 상태와 로그인](development/aws-connection.md)도 맞춤.
* **Update**: 첫 화면에서 직접 수집하는 버튼과 자동 수집을 추가하고, 준비할 것, 흐름, 동시 수집 조정, 쓰기 권한을 [실행 기록 수집](development/collector.md)에 반영. [AWS 연결 상태와 로그인](development/aws-connection.md)의 API와 [batchman](projects/batchman.md)의 개요도 맞춤.
* **Update**: 세 번째 리뷰를 반영해 선택 파일을 읽지 못할 때의 규칙, 지우기 전 확인 조건, 남은 키를 `tag`로 확인하는 것, 키를 바꾸다 멈췄을 때 저장된 키를 다시 쓰지 않는 것을 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영.
* **Update**: 두 번째 리뷰를 반영해 고를 때마다 만드는 `id`로 지울 키를 확인하는 것, 남은 키 지우기, 프로필 목록을 `~/.aws/config`로 제한한 것, 요청 제한 시간을 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영.
* **Update**: 리뷰를 반영해 `Host` 확인, SSO를 골랐을 때 SSO로만 찾는 것, 키를 바꾸거나 지우다 실패했을 때의 규칙, 연결 끊기 전 대상 확인, SDK 파서로 읽는 프로필 목록, 로그인 중 표시를 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영.
* **Update**: 첫 화면에서 SSO나 Key로 AWS에 로그인하고 연결을 끊는 기능을 추가하고, 키 보관, 연결 끊기, `POST /aws`의 가드를 [AWS 연결 상태와 로그인](development/aws-connection.md)에 반영. [batchman](projects/batchman.md)의 기술 구성에 `@napi-rs/keyring`을 추가.
* **Update**: 공백뿐인 신원은 확인 실패로 보는 것, 갱신 실패를 찍지 않는 logger, 명령 실행과 토큰 갱신이 생기는 조건, MFA 역할 프로필의 알려진 한계를 [AWS 연결 상태](development/aws-connection.md)에 반영.

## 2026-12-23

* **Update**: 리뷰를 반영해 개발용 웹소켓으로 계정 정보가 나가지 않게 하는 규칙, 자격 증명을 찾는 순서, 화면을 열 때 생길 수 있는 명령 실행과 토큰 갱신을 [AWS 연결 상태](development/aws-connection.md)에 반영.
* **Creation**: 첫 화면에 AWS 연결 상태를 추가하고 [AWS 연결 상태](development/aws-connection.md)를 추가. [batchman](projects/batchman.md)의 개요와 기술 구성에 반영.
* **Update**: 첫 화면에 실행 도표를 추가하고, 조회 방식과 그리는 규칙을 [실행 기록 수집](development/collector.md)에, 화면 설명을 [batchman](projects/batchman.md)에 반영.
* **Update**: 끝났다는 로그가 없는 실행을 15분 기다린 뒤 실패로 정하는 규칙을 [실행 기록 수집](development/collector.md)에 반영.
* **Update**: DB가 거부하는 예정 시각을 `utcTime()`으로 비우는 규칙을 [실행 기록 수집](development/collector.md)에 반영.
* **Update**: 수집기가 ECS 실행의 잡 이름도 스케줄 이름에서 찾게 고침. 문서 내용은 그대로.

## 2026-12-22

* **Creation**: 수집기와 첫 화면 문구를 만들고 [실행 기록 수집](development/collector.md)을 추가. [batchman](projects/batchman.md)에 테스트 명령과 화면 설명을, [로그인과 접근 확인](development/auth.md)에 공용 접근 확인 함수를 반영.
* **Update**: 리뷰에서 나온 로그아웃 처리 두 가지(갱신 장애 중 통과, 다른 출처로 표시된 요청 거부)와 Google만 켠다는 전제를 [로그인과 접근 확인](development/auth.md)에 반영.
* **Creation**: Supabase Google 로그인을 구현하고 [로그인과 접근 확인](development/auth.md)을 추가. [batchman](projects/batchman.md)의 개요를 지금 화면에 맞춤.
* **Update**: [batchman](projects/batchman.md)의 기술 구성에 Supabase 클라이언트 의존성을 추가.
* **Creation**: zustand와 React Context 사용 기준을 [클라이언트 상태 규칙](development/client-state.md)으로 추가. [batchman](projects/batchman.md)의 상태 관리 절은 링크로 바꿈.
* **Initialization**: OKF v0.3 번들을 만들고 [batchman](projects/batchman.md) 문서를 추가.

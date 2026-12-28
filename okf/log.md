# Directory Update Log

## 2026-12-24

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

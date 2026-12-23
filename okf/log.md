# Directory Update Log

## 2026-12-23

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

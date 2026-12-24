---
okf_version: "0.3"
title: batchman
description: batchman 저장소의 프로젝트 지식. 기술 구성, 명령, 로그인, 실행 기록 수집, AWS 연결 상태, 클라이언트 상태 규칙, 자동 리뷰 설정을 확인할 때 쓴다.
---

# Projects

* [batchman](projects/batchman.md) - batchman Next.js 웹 앱의 기술 구성, 명령, 의존성 정책, PR 자동 리뷰 설정.

# Development

* [로그인과 접근 확인](development/auth.md) - Supabase Google 로그인의 흐름, 파일별 역할, 허용 목록 확인과 세션 규칙.
* [실행 기록 수집](development/collector.md) - AWS의 배치 실행을 Supabase에 쌓는 수집기의 흐름, 실행 방법, 첫 화면 숫자를 세는 규칙.
* [AWS 연결 상태와 로그인](development/aws-connection.md) - 앱을 연 사람의 AWS 로그인 상태를 보이고 SSO나 Key로 로그인하는 기능의 켜는 방법, 이 PC에서만 열리는 가드, 상태를 정하는 규칙, 키 보관과 연결 끊기, 자격 증명을 찾는 방법.
* [클라이언트 상태 규칙](development/client-state.md) - useState, zustand, React Context 중 무엇을 쓸지 고르는 기준과 각각의 작성 규칙.

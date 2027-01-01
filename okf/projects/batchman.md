---
type: Project
title: batchman
description: batchman Next.js 웹 앱의 기술 구성, 명령, 의존성 정책, PR 자동 리뷰 설정.
tags: [nextjs, frontend]
status: draft
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-22T02:05:08Z" }
sources:
  - id: package-json
    resource: batchman 저장소의 package.json
    title: package.json
  - id: next-config
    resource: batchman 저장소의 next.config.ts
    title: Next.js 설정
  - id: pr-agent
    resource: batchman 저장소의 .github/workflows/pr-agent.yml
    title: PR-Agent 워크플로
---

# 개요

배치 실행과 실패 원인을 보는 웹 앱이다. 지금은 로그인(`/login`)과 지난 24시간의 실행 요약, 도표, 멈춘 실행 목록을 보이는 첫 화면(`/`), 실패한 실행의 [AI 원인 분석](../development/ai-analysis.md)을 보이는 상세 화면(`/runs/[task]`)이 있다. 머리글에서 [환경](../development/collector.md#환경)(QD, QA, 라이브)을 바꾼다. 실행 기록은 [수집기](../development/collector.md)가 쌓고, 자기 PC에서 켠 앱의 첫 화면에서도 수집한다. 로그인은 [로그인과 접근 확인](../development/auth.md)을 따른다. 자기 PC에서 켜면 첫 화면에 [AWS 연결 상태](../development/aws-connection.md)도 보인다. 머리글의 설정에서 AI 모델과 코드 저장소를 고르고, 환경마다 빠진 [배치 설정](../development/collector.md#배치-설정)과 버전을 본다. 배치 설정은 관리자가 Supabase에 한 번 적는다. `.env.local`에는 Supabase 주소와 공개용 키만 둔다.

- Next.js 16.5 (App Router, `src/app`), React 19.3, Tailwind CSS v4, TypeScript[^package-json]
- Supabase 클라이언트(`@supabase/ssr`, `@supabase/supabase-js`)를 [로그인](../development/auth.md)에 쓴다.[^package-json]
- AWS SDK(`@aws-sdk/client-sts`, `@aws-sdk/credential-providers`)를 [AWS 연결 상태](../development/aws-connection.md)와 수집에 쓴다. ECS와 로그 클라이언트는 `collector/`의 것을 쓴다.[^package-json]
- `@aws-sdk/client-codecommit`으로 [연결한 저장소](../development/ai-analysis.md#저장소-연결)의 소스를 읽는다. GitHub는 SDK 없이 `fetch`로 읽는다.[^package-json]
- 원인 분석은 이 PC에 로그인된 [AI 프로그램](../development/ai-analysis.md#ai-프로그램)(Claude Code, Codex, Antigravity, Grok)을 자식 프로세스로 실행한다. API 키와 SDK를 쓰지 않는다.
- `@smithy/core`는 테스트에서만 쓴다. AWS 프로필을 SDK와 같게 읽는지 견준다.[^package-json]
- `@napi-rs/keyring`으로 AWS 키를 [OS 자격 증명 저장소](../development/aws-connection.md)에 보관한다.[^package-json]
- React Compiler, Cache Components, Partial Prefetching 활성[^next-config]
- pnpm 워크스페이스. 웹은 루트, 수집기는 `collector/` 패키지다.
- import 별칭: `@/*` → `src/*`
- 색과 글꼴 토큰은 `src/app/globals.css`에 있고, `docs/design/motion/motion.css`에서 옮겼다. SUIT 글꼴과 상세 화면의 D2Coding은 jsDelivr에서 불러온다.

# 명령

패키지 매니저는 pnpm이고 버전은 `package.json`의 `packageManager`로 고정한다.[^package-json] npm이나 yarn으로 설치하지 않는다.

| 명령 | 용도 |
| --- | --- |
| `pnpm install` | 의존성 설치 |
| `pnpm dev` | 개발 서버 |
| `pnpm build` | 프로덕션 빌드(타입 검사 포함) |
| `pnpm lint` | ESLint |
| `pnpm test` | 웹 테스트(Vitest) |
| `pnpm analyze:try <태스크 ID>` | 지난 실행 하나로 [원인 분석 시험](../development/ai-analysis.md#지난-실행으로-시험하기). 부를 때마다 고른 AI의 구독 한도를 쓴다 |

# 상태 관리

zustand를 쓴다.[^package-json] 아직 만든 스토어는 없다. zustand와 React Context를 고르는 기준은 [클라이언트 상태 규칙](../development/client-state.md)을 따른다.

# PR 자동 리뷰

PR을 열거나, 다시 열거나, 초안을 해제하면 PR-Agent가 설명 작성과 리뷰를 실행한다. 저장소 구성원은 PR 댓글에 `/review` 같은 명령을 달아 직접 실행할 수 있다. 포크에서 온 PR은 건너뛴다. 저장소 시크릿 `OPENROUTER_KEY`가 필요하다.[^pr-agent]

[^package-json]: package.json
[^next-config]: Next.js 설정
[^pr-agent]: PR-Agent 워크플로

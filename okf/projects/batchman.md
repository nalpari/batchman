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

`create-next-app`으로 만든 초기 상태의 웹 앱이다. 화면은 기본 페이지(`/`) 하나뿐이고, 서비스 목적과 도메인은 아직 문서화하지 않았다.

- Next.js 16.5 (App Router, `src/app`), React 19.3, Tailwind CSS v4, TypeScript[^package-json]
- Supabase 클라이언트(`@supabase/ssr`, `@supabase/supabase-js`)를 의존성으로 두었다. 아직 쓰는 코드는 없다.[^package-json]
- React Compiler, Cache Components, Partial Prefetching 활성[^next-config]
- import 별칭: `@/*` → `src/*`

# 명령

패키지 매니저는 pnpm이고 버전은 `package.json`의 `packageManager`로 고정한다.[^package-json] npm이나 yarn으로 설치하지 않는다.

| 명령 | 용도 |
| --- | --- |
| `pnpm install` | 의존성 설치 |
| `pnpm dev` | 개발 서버 |
| `pnpm build` | 프로덕션 빌드(타입 검사 포함) |
| `pnpm lint` | ESLint |

# 상태 관리

zustand를 쓴다.[^package-json] 아직 만든 스토어는 없다. zustand와 React Context를 고르는 기준은 [클라이언트 상태 규칙](../development/client-state.md)을 따른다.

# PR 자동 리뷰

PR을 열거나, 다시 열거나, 초안을 해제하면 PR-Agent가 설명 작성과 리뷰를 실행한다. 저장소 구성원은 PR 댓글에 `/review` 같은 명령을 달아 직접 실행할 수 있다. 포크에서 온 PR은 건너뛴다. 저장소 시크릿 `OPENROUTER_KEY`가 필요하다.[^pr-agent]

[^package-json]: package.json
[^next-config]: Next.js 설정
[^pr-agent]: PR-Agent 워크플로

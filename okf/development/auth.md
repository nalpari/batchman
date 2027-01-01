---
type: Development Convention
title: 로그인과 접근 확인
description: Supabase Google 로그인의 흐름, 파일별 역할, 허용 목록 확인과 세션을 다룰 때의 규칙.
tags: [development, conventions, auth, supabase]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-22T07:30:00Z" }
sources:
  - id: design
    resource: batchman 저장소의 docs/superpowers/specs/2026-12-22-batchman-design.md §8, §9
    title: batchman 설계
  - id: supabase-ssr
    resource: https://supabase.com/docs/guides/auth/server-side/creating-a-client
    title: Supabase SSR 클라이언트 가이드
  - id: next-io
    resource: batchman 저장소의 node_modules/next/dist/docs/app/api-reference/functions/io.md
    title: Next.js io 문서
---

각자 Google 계정으로 로그인하고, `allowed_users`에 있는 활성 이메일만 들어온다.[^design]

# 흐름

1. `/login`의 버튼이 Google로 보낸다.
2. Google이 Supabase로, Supabase가 `/auth/callback`으로 돌려보낸다.
3. 콜백이 `code`를 세션 쿠키로 바꾸고 허용 목록을 확인한다. 통과하면 `/`, 아니면 이 기기의 세션을 지우고 `/login?state=denied`로 보낸다. 조회가 실패해도 들여보내지 않는다.

| 파일 | 역할 |
| --- | --- |
| `src/proxy.ts` | 세션 갱신, 로그인하지 않은 요청을 `/login`으로 보냄 |
| `src/lib/supabase/{client,server,proxy}.ts` | 브라우저, 서버, proxy용 Supabase 클라이언트 |
| `src/lib/auth.ts` | `getAllowedUser()`: 로그인과 허용 여부 확인. `leave()`: 세션을 지우고 그 사람이 읽은 [배치 설정](collector.md#배치-설정)을 버림 |
| `src/app/auth/callback/route.ts` | 로그인 마무리, 취소와 오류 처리 |
| `src/app/auth/denied/route.ts` | 허용이 풀린 사람의 세션을 지움 |
| `src/app/account.tsx` | 머리글의 내 계정. 이름, 이메일, 로그아웃 버튼 |
| `src/app/auth/signout/route.ts` | 로그아웃(POST). 브라우저가 다른 출처에서 왔다고 표시한 요청은 403 |
| `supabase/migrations/*_allowed_users.sql` | 허용 목록 테이블과 접근 규칙 |

로그인 화면의 상태는 `/login?state=cancelled|denied|signedout`으로 넘긴다.

# 규칙

- Supabase의 로그인 수단은 Google만 켠다. 허용 여부는 이메일만으로 확인하므로, 다른 수단을 켜면 같은 이메일로 그 수단을 써서 들어올 수 있다. 켜야 한다면 허용 목록의 확인 기준부터 바꾼다.
- 데이터를 읽기 직전에 `getAllowedUser()`를 부른다. 화면 하나를 만드는 동안 여러 번 불러도 한 번만 묻는다(React `cache`). `null`이면 `redirect("/auth/denied")`한다. proxy는 허용 목록을 보지 않는다.
- 로그인한 사람을 `/login`으로 바로 보내지 않는다. proxy가 `/`로 돌려보내 끝없이 돈다.
- 다른 테이블의 접근 규칙(RLS)도 `is_allowed_user()`로 허용 목록을 확인해야 한다. 웹의 확인만으로는 Supabase API를 직접 부르는 것을 막지 못한다.
- 서버에서 사용자는 `getClaims()`로 확인한다. `getSession()`은 쿠키를 검증하지 않는다.[^supabase-ssr]
- 서버 컴포넌트에서 Supabase 인증을 부르기 전에 `await io()`를 둔다. 없으면 `Date.now()` 때문에 사전 렌더링 오류가 난다.[^next-io] `getAllowedUser()`에는 들어 있다.
- proxy는 `/auth/signout`을 건드리지 않고 통과시킨다. 세션 갱신이 실패할 때 `/login`으로 보내면 쿠키가 남아, 장애가 풀린 뒤 다시 로그인된 상태가 된다.
- `/auth/denied`는 허용 여부를 다시 확인한다. 그사이 조회가 복구됐으면 `/`로 돌려보내고, 여전히 실패하면 로그아웃시킨다. 이 주소로 가는 링크는 만들지 않는다.
- 다른 출처의 로그아웃 요청은 `Sec-Fetch-Site`가 `same-site`나 `cross-site`일 때만 거절한다. 헤더가 없으면(오래된 브라우저, 헤더를 지우는 프록시, `localhost`가 아닌 HTTP 주소) 통과시킨다. 피해가 강제 로그아웃뿐이라 이 한계는 그대로 둔다.
- 로그인과 조회의 오류는 코드만 서버 로그에 남긴다. `/auth/callback`은 로그인하지 않은 사람도 아무 글이나 붙여 열 수 있으므로, 주소로 받은 코드는 영어 소문자와 `_`로 된 40자까지만 남기고 설명은 남기지 않는다.
- 다른 사이트가 이 앱을 자기 화면의 틀 안에 띄우지 못하게 `next.config.ts`가 모든 응답에 `Content-Security-Policy: frame-ancestors 'none'`과 `X-Frame-Options: DENY`를 단다. 스크립트와 스타일의 정책은 두지 않는다.
- 로그아웃은 `scope: "local"`로 이 기기만 한다. 기본값은 모든 기기다.

[^design]: batchman 설계
[^supabase-ssr]: Supabase SSR 클라이언트 가이드
[^next-io]: Next.js io 문서

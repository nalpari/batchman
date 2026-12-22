---
type: Development Convention
title: 클라이언트 상태 규칙
description: useState, zustand, React Context 중 무엇을 쓸지 고르는 기준과 각각의 작성 규칙.
tags: [development, conventions, zustand, react-context]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-22T02:05:08Z" }
sources:
  - id: bo-conventions
    resource: hoka-dev-bo 저장소의 okf/development/coding-conventions.md §14
    title: hoka-dev-bo 코딩 컨벤션 §14
  - id: zustand-nextjs
    resource: https://zustand.docs.pmnd.rs/learn/guides/nextjs.html
    title: Zustand Next.js 가이드
  - id: zustand-v5
    resource: https://zustand.docs.pmnd.rs/reference/migrations/migrating-to-v5.html
    title: Zustand v5 마이그레이션 가이드
---

상태를 공유하는 범위로 도구를 고른다. 기준은 hoka-dev-bo와 같다.[^bo-conventions]

# 무엇을 쓸지

위에서부터 처음 맞는 것을 쓴다.

| 상태 | 도구 |
| --- | --- |
| 한 컴포넌트에서 끝나거나 props로 한두 단계만 내리면 되는 상태 | `useState` + props |
| 서버가 요청 때 읽은 값을 여러 클라이언트 컴포넌트가 읽기만 함 | Context |
| 서버가 읽은 값으로 시작하고, 여러 클라이언트 컴포넌트가 바꾸기도 함 | 요청별 스토어(`createStore`) + Context |
| 표·화면처럼 컴포넌트 트리 하나에 묶이고 인스턴스마다 값이 다른 상태 | Context |
| 앱에 하나뿐이고 떨어진 컴포넌트들이 함께 보는 UI 상태(메뉴 열림 등) | zustand 전역 스토어(`create`) |

# zustand

- 스토어는 `src/lib/<도메인>-store.ts`에 두고 훅 이름은 `use<도메인>Store`로 한다. `create<State>()(...)`처럼 타입을 준다.
- 서버 데이터는 전역 스토어에 넣지 않는다. 모듈 전역 스토어는 서버 프로세스에서 요청끼리 공유되어, 서버에서 쓰면 다른 사용자에게 값이 보일 수 있다.[^zustand-nextjs]
- 전역 스토어는 이벤트 핸들러나 effect에서만 바꾼다. 렌더 중에는 바꾸지 않는다.
- 서버 컴포넌트는 스토어를 쓸 수 없다.[^zustand-nextjs] 값은 props로 내린다.
- 셀렉터로 필요한 값만 구독한다. 스토어 전체를 구독하지 않는다.
- 셀렉터가 새 객체나 배열을 만들면 `useShallow`로 감싼다. v5에서는 감싸지 않으면 무한 렌더가 날 수 있다.[^zustand-v5]
- 미들웨어(`persist`, `devtools`)는 필요해질 때 이 문서에 기준을 적고 쓴다.

```ts
// src/lib/menu-store.ts
import { create } from "zustand";

type MenuState = { open: boolean; toggle: () => void };

export const useMenuStore = create<MenuState>()((set) => ({
  open: false,
  toggle: () => set((s) => ({ open: !s.open })),
}));
```

```tsx
const open = useMenuStore((s) => s.open);
```

# Context

- 읽을 때는 `useContext`가 아니라 React 19의 `use(Context)`를 쓴다.
- 앱 전역 UI 상태를 나누려고 Context를 만들지 않는다. zustand를 쓴다.
- Context 객체는 내보내지 않는다. Provider와 읽기용 훅만 내보내고, Provider 밖에서 부르면 훅이 오류를 던진다.
- Provider는 값이 필요한 가장 좁은 범위에 둔다.
- 서버 컴포넌트에서 Provider로 넘기는 값은 직렬화할 수 있는 데이터만 쓴다.

```tsx
"use client";

import { createContext, use, type ReactNode } from "react";

type Member = { name: string };

const MemberContext = createContext<Member | null>(null);

export function MemberProvider({ member, children }: { member: Member; children: ReactNode }) {
  return <MemberContext value={member}>{children}</MemberContext>;
}

export function useMember() {
  const member = use(MemberContext);
  if (!member) throw new Error("useMember는 MemberProvider 안에서만 쓸 수 있습니다.");
  return member;
}
```

# 요청별 스토어

Context에는 값이 아니라 스토어를 넣는다. 스토어는 Provider의 `useState` 초기화 함수에서 한 번만 만든다. 서버가 새 값을 내려도 이미 만든 스토어는 바뀌지 않으므로, 따라가야 하는 값이면 읽기 전용 Context로 둔다.

```tsx
"use client";

import { createContext, use, useState, type ReactNode } from "react";
import { createStore, useStore } from "zustand";

type FilterState = { keyword: string; setKeyword: (keyword: string) => void };

const createFilterStore = (keyword: string) =>
  createStore<FilterState>()((set) => ({
    keyword,
    setKeyword: (next) => set({ keyword: next }),
  }));

const FilterStoreContext = createContext<ReturnType<typeof createFilterStore> | null>(null);

export function FilterStoreProvider({ keyword, children }: { keyword: string; children: ReactNode }) {
  const [store] = useState(() => createFilterStore(keyword));
  return <FilterStoreContext value={store}>{children}</FilterStoreContext>;
}

export function useFilterStore<T>(selector: (state: FilterState) => T): T {
  const store = use(FilterStoreContext);
  if (!store) throw new Error("useFilterStore는 FilterStoreProvider 안에서만 쓸 수 있습니다.");
  return useStore(store, selector);
}
```

[^bo-conventions]: hoka-dev-bo 코딩 컨벤션 §14
[^zustand-nextjs]: Zustand Next.js 가이드
[^zustand-v5]: Zustand v5 마이그레이션 가이드

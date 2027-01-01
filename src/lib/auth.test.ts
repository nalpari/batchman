import { beforeEach, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as callback } from "@/app/auth/callback/route";
import { POST as signOut } from "@/app/auth/signout/route";
import { admit } from "./auth";

// Supabase와 Next의 쿠키만 흉내 내고, 라이브러리와 우리 코드는 실제로 돌린다.
const SESSION = "sb-localhost-auth-token";
const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));

vi.mock("next/cache", () => ({ io: async () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`이동: ${to}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options?: { maxAge?: number }) =>
      options?.maxAge === 0 ? jar.delete(name) : jar.set(name, value),
  }),
}));

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
let allowedUsers: () => Response;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test");
  vi.spyOn(console, "error").mockImplementation(() => {});

  const user = { id: "u1", email: "user@example.com" };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  // HS256 토큰은 서버에 물어 확인하므로 서명 키가 필요 없다.
  const token = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: "u1", email: user.email, exp })}.c2ln`;
  jar.clear();
  jar.set(
    SESSION,
    `base64-${encode({ access_token: token, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: exp, user })}`,
  );

  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    if (pathname === "/auth/v1/token") return Response.json({ code: "bad_code", message: "sample-detail" }, { status: 400 });
    if (pathname === "/auth/v1/user") return Response.json(user);
    if (pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    if (pathname === "/rest/v1/allowed_users") return allowedUsers();
    throw new Error(`예상하지 못한 요청: ${pathname}`);
  });
});

test("허용된 계정은 들여보내고 세션을 유지한다", async () => {
  allowedUsers = () => Response.json([{ name: "홍길동" }]);
  expect(await admit()).toBe("/");
  expect(jar.has(SESSION)).toBe(true);
});

test("목록에 없으면 세션을 지우고 거절한다", async () => {
  allowedUsers = () => Response.json([]);
  expect(await admit()).toBe("/login?state=denied");
  expect(jar.has(SESSION)).toBe(false);
});

test("목록 조회가 실패해도 거절한다", async () => {
  allowedUsers = () => Response.json({ code: "PGRST205", message: "no table" }, { status: 404 });
  expect(await admit()).toBe("/login?state=denied");
  expect(jar.has(SESSION)).toBe(false);
});

test("로그아웃하면 세션 쿠키를 지운다", async () => {
  const response = await signOut(new Request("http://localhost/auth/signout", { method: "POST" }));
  expect(response.headers.get("location")).toBe("/login?state=signedout");
  expect(jar.has(SESSION)).toBe(false);
});

test("다른 사이트가 보낸 로그아웃은 거절한다", async () => {
  const response = await signOut(
    new Request("http://localhost/auth/signout", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    }),
  );
  expect(response.status).toBe(403);
  expect(jar.has(SESSION)).toBe(true);
});

const logs = () => JSON.stringify(vi.mocked(console.error).mock.calls);
const visit = (query: string) => callback(new NextRequest(`http://localhost/auth/callback?${query}`));

test("로그인 주소로 받은 글은 서버 로그에 남기지 않고, 모양이 맞는 오류 코드만 남긴다", async () => {
  await expect(visit(`error=access_denied&error_code=bad_oauth_state&error_description=${"sample-detail".repeat(1000)}`)).rejects.toThrow("이동: /login?state=cancelled");
  expect(logs()).toContain("bad_oauth_state");
  expect(logs()).not.toContain("sample-detail");

  vi.mocked(console.error).mockClear();
  for (const odd of ["x%0a%1b[31mFAKE", "a".repeat(1000), "%EA%B0%80", ""]) await expect(visit(`error=${odd}`)).rejects.toThrow("이동: /login?state=cancelled");
  expect(logs()).not.toMatch(/FAKE|a{41}|가|\\u001b/);
  expect(vi.mocked(console.error)).toHaveBeenCalledTimes(4);
});

test("코드 교환과 목록 조회에 실패해도 오류 원문은 서버 로그에 남기지 않는다", async () => {
  jar.set(`${SESSION}-code-verifier`, `base64-${encode("sample-verifier")}`);
  await expect(visit("code=sample")).rejects.toThrow("이동: /login?state=cancelled");
  expect(logs()).toContain("로그인 코드 교환 실패");
  allowedUsers = () => Response.json({ code: "PGRST205", message: "sample-detail" }, { status: 404 });
  await admit();
  expect(logs()).toContain("PGRST205");
  expect(logs()).not.toContain("sample-detail");
});

import { beforeEach, expect, test, vi } from "vitest";
import { POST as signOut } from "@/app/auth/signout/route";
import { admit } from "./auth";

// Supabase와 Next의 쿠키만 흉내 내고, 라이브러리와 우리 코드는 실제로 돌린다.
const SESSION = "sb-localhost-auth-token";
const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));

vi.mock("next/cache", () => ({ io: async () => {} }));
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

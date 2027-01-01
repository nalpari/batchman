import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST as signOut } from "@/app/auth/signout/route";
import { admit } from "./auth";
import { teamEnv } from "./team-env";

// Supabase의 답과 Next의 쿠키만 흉내 내고, 라이브러리와 우리 코드는 실제로 돌린다.
const SESSION = "sb-localhost-auth-token";
const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/cache", () => ({ io: async () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options?: { maxAge?: number }) => (options?.maxAge === 0 ? jar.delete(name) : jar.set(name, value)),
  }),
}));

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const ACCOUNT = "111111111111";
let allowed: string[];
let rows: () => Response | Promise<Response>;
let reads: string[];
let logged: string;
function login(email: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: email, email, exp })}.c2ln`;
  jar.clear();
  jar.set(SESSION, `base64-${encode({ access_token: token, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: exp, user: { id: email, email } })}`);
}
const emailOf = (init?: RequestInit) => JSON.parse(Buffer.from(new Headers(init?.headers).get("authorization")!.split(".")[1], "base64url").toString()).email as string;

beforeEach(() => {
  globalThis.batchmanTeamEnv = undefined;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test");
  logged = "";
  vi.spyOn(console, "error").mockImplementation((...args) => void (logged += args.join(" ")));
  [allowed, reads] = [["a@example.com", "b@example.com"], []];
  rows = () => Response.json([{ name: "BATCH_QA_ACCOUNT", value: ACCOUNT }]);
  login("a@example.com");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
    if (pathname === "/auth/v1/user") return Response.json({ id: "u", email: emailOf(init) });
    if (pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    if (pathname === "/rest/v1/allowed_users") return Response.json(allowed.includes(searchParams.get("email")!.slice(3)) ? [{ name: "x" }] : []);
    if (pathname !== "/rest/v1/env") throw new Error(`예상하지 못한 요청: ${pathname}`);
    reads.push(emailOf(init));
    return rows();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const account = async () => {
  const team = await teamEnv();
  return "error" in team ? team.error : team.vars("BATCH_QA_ACCOUNT");
};
const out = () => signOut(new Request("http://localhost:3000/auth/signout", { method: "POST" }));

test("허용된 사람의 권한으로 읽고, 잠깐 다시 쓰며, 함께 물으면 한 번만 읽는다", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  expect(await Promise.all([account(), account()])).toEqual([ACCOUNT, ACCOUNT]);
  expect(await account()).toBe(ACCOUNT);
  expect(reads).toEqual(["a@example.com"]);
  vi.setSystemTime(Date.now() + 30_001);
  rows = () => Response.json([]);
  expect(await account()).toBeUndefined();
  expect(reads).toHaveLength(2);
});

test("허용되지 않은 사람과 로그인하지 않은 사람에게는 읽지도, 기억한 것을 주지도 않는다", async () => {
  await account();
  login("c@example.com");
  expect(await account()).toBe("unread");
  jar.clear();
  expect(await account()).toBe("unread");
  expect(reads).toEqual(["a@example.com"]);
});

test("한 사람이 읽은 값을 다른 사람이 쓰지 않는다", async () => {
  await account();
  login("b@example.com");
  rows = () => Response.json([]);
  expect(await account()).toBeUndefined();
  expect(reads).toEqual(["a@example.com", "b@example.com"]);
});

test.each([
  ["로그아웃", out],
  ["허용이 풀림", async () => ((allowed = []), admit())],
])("%s하면 기억한 것을 버리고, 그 값으로 하던 일에 알린다. 다른 사람의 것은 그대로다", async (_, leave) => {
  login("b@example.com");
  const other = await teamEnv();
  login("a@example.com");
  const mine = await teamEnv();
  await leave();
  expect(["left" in mine && mine.left.aborted, "left" in other && other.left.aborted]).toEqual([true, false]);
  allowed = ["a@example.com"];
  login("a@example.com");
  await account();
  expect(reads).toEqual(["b@example.com", "a@example.com", "a@example.com"]);
});

test("읽는 사이에 로그아웃하면 늦게 온 값을 기억하지 않고, 떠났다고 알린다", async () => {
  let answer: (response: Response) => void = () => {};
  rows = () => new Promise<Response>((done) => (answer = done));
  const late = teamEnv();
  await vi.waitFor(() => expect(reads).toHaveLength(1));
  await out();
  answer(Response.json([{ name: "BATCH_QA_ACCOUNT", value: ACCOUNT }]));
  const team = await late;
  expect("left" in team && team.left.aborted).toBe(true);
  login("a@example.com");
  rows = () => Response.json([]);
  expect(await account()).toBeUndefined();
});

test.each([
  ["표가 없음", "sql", () => Response.json({ code: "PGRST205", message: ACCOUNT }, { status: 404 })],
  ["권한 없음", "unread", () => Response.json({ code: "42501", message: ACCOUNT }, { status: 403 })],
  ["네트워크", "unread", () => Promise.reject(new TypeError(`fetch failed ${ACCOUNT}`))],
])("%s: 빈 설정과 구분하고, 기억하지 않고, 값이나 원문을 남기지 않는다", async (_, error, reply) => {
  rows = reply;
  expect(await account()).toBe(error);
  expect(logged).not.toContain(ACCOUNT);
  rows = () => Response.json([]);
  expect(await account()).toBeUndefined();
});

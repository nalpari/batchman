import { beforeEach, expect, test, vi } from "vitest";
import { POST } from "./route";

const { guard, login, collect, analyze, repo } = vi.hoisted(() => ({
  guard: { local: true, user: {} as object | null, wait: undefined as Promise<void> | undefined },
  login: {
    startSso: vi.fn<(env: unknown, profile: unknown, other: unknown) => object>(() => ({ pending: true })),
    ssoProgress: vi.fn(() => ({ pending: true })),
    cancelSso: vi.fn(() => ({ pending: true })),
    loginWithKey: vi.fn(async () => ({ ok: true })),
    disconnect: vi.fn(async () => ({ ok: true })),
    forgetKey: vi.fn(async () => ({ ok: true })),
    leftKey: vi.fn(async () => ({ tag: null })),
  },
  collect: {
    startCollect: vi.fn(async () => ({ pending: true })),
    collectProgress: vi.fn(() => ({ pending: true })),
    startRedo: vi.fn(async () => ({ ok: true })),
  },
  repo: { connectRepo: vi.fn(async () => ({ ok: true })), disconnectRepo: vi.fn(async () => ({ ok: true })), setReadsCode: vi.fn(() => ({ ok: true })), checkRepo: vi.fn(async () => ({ ok: true })) },
  analyze: {
    analyzeProgress: vi.fn(() => ({ running: false, done: 0 })),
    aiSettings: vi.fn(() => ({ choice: null, auto: true, blocked: "nochoice" })),
    saveAi: vi.fn(() => ({ ok: true })),
    recheckAi: vi.fn(async () => ({ state: "ok" })),
  },
}));
vi.mock("@/lib/local", () => ({ isLocalRequest: async () => guard.local }));
vi.mock("@/lib/auth", () => ({ getAllowedUser: async () => (await guard.wait, guard.user) }));
vi.mock("@/lib/aws-login", () => login);
vi.mock("@/lib/collect", () => collect);
vi.mock("@/lib/analyze", () => analyze);
vi.mock("@/lib/repo", () => repo);

beforeEach(() => {
  Object.assign(guard, { local: true, user: {}, wait: undefined });
  vi.clearAllMocks();
});

const SITE = "http://localhost:3000";
const send = (body: unknown, origin: string | null = SITE) =>
  POST(
    new Request(`${SITE}/aws`, {
      method: "POST",
      headers: { host: "localhost:3000", ...(origin !== null && { origin }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
const ACTIONS = ["sso", "progress", "cancel", "key", "disconnect", "left", "forget", "collect", "collected", "analyzed", "repo", "repo-off", "repo-code", "repo-check", "redo", "ai", "ai-save", "ai-check"];

test.each(ACTIONS)("%s: 가드를 모두 통과해야만 연다", async (action) => {
  const closed = async (origin?: string | null) => {
    const response = await send({ action }, origin);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("");
  };
  guard.local = false;
  await closed();
  Object.assign(guard, { local: true, user: null });
  await closed();
  guard.user = {};
  // 다른 사이트, 같은 PC의 다른 포트, 스킴만 다른 출처, 출처를 숨긴 요청
  for (const origin of ["https://evil.example", "http://localhost:4000", "https://localhost:3000", "null", "", null]) await closed(origin);
  for (const call of Object.values({ ...login, ...collect, ...analyze, ...repo })) expect(call).not.toHaveBeenCalled();

  expect((await send({ action })).status).toBe(200);
});

test("받은 값을 넘긴다", async () => {
  await send({ action: "sso", env: "live" });
  await send({ action: "sso", env: "qa", profile: "sample-sso" });
  await send({ action: "sso", env: "qa", other: true });
  await send({ action: "sso", env: "qa", other: "x" });
  expect(login.startSso.mock.calls).toEqual([["live", undefined, false], ["qa", "sample-sso", false], ["qa", undefined, true], ["qa", undefined, false]]);
  await send({ action: "repo-code", on: false });
  expect(repo.setReadsCode).toHaveBeenCalledWith(false);
  await send({ action: "key", accessKeyId: "a", secretAccessKey: "b", env: "live" });
  expect(login.loginWithKey).toHaveBeenCalledWith("a", "b", "live");
  const seen = { env: "live", method: "key", name: "****ABCD", id: "x" };
  await send({ action: "disconnect", ...seen });
  expect(login.disconnect).toHaveBeenCalledWith(expect.objectContaining(seen));
  await send({ action: "forget", ...seen });
  expect(login.forgetKey).toHaveBeenCalledWith(expect.objectContaining(seen));
  await send({ action: "left", env: "live" });
  expect(login.leftKey).toHaveBeenCalledWith("live");
  await send({ action: "collect", login: "x" });
  await send({ action: "collect", auto: true });
  expect(collect.startCollect.mock.calls).toEqual([[false, "x"], [true, undefined]]);
  await send({ action: "repo", kind: "github", address: "a/b", token: "t", id: "x" });
  expect(repo.connectRepo).toHaveBeenCalledWith("github", "a/b", "t", "x");
  await send({ action: "repo-off", id: "x" });
  expect(repo.disconnectRepo).toHaveBeenCalledWith("x");
  await send({ action: "redo", task: "t1", env: "live" });
  expect(collect.startRedo).toHaveBeenCalledWith("t1", "live");
  const choice = { ai: "claude", model: "opus", effort: "low" };
  await send({ action: "ai-save", choice, auto: false });
  expect(analyze.saveAi).toHaveBeenCalledWith(expect.objectContaining({ choice, auto: false }));
  await send({ action: "ai-check", ai: "claude", again: true });
  await send({ action: "ai-check", ai: "claude", again: "x" });
  expect(analyze.recheckAi.mock.calls).toEqual([["claude", true], ["claude", false]]);
  await send({ action: "collected", job: "j" });
  expect(collect.collectProgress).toHaveBeenCalledWith("j");
});

test("브라우저가 끊은 저장은 확인하는 사이에 끊겼어도 쓰지 않는다", async () => {
  const cancel = new AbortController();
  let pass = () => {};
  guard.wait = new Promise<void>((done) => (pass = done));
  const body = JSON.stringify({ action: "ai-save", auto: true });
  const answer = POST(new Request(`${SITE}/aws`, { method: "POST", headers: { host: "localhost:3000", origin: SITE }, body, signal: cancel.signal }));
  cancel.abort();
  pass();
  await answer;
  expect(analyze.saveAi).not.toHaveBeenCalled();
});

test.each(["", "{", "null", "[]", '{"action":"toString"}'])("모르는 요청 %j은 거절한다", async (body) => {
  expect((await send(body)).status).toBe(400);
});

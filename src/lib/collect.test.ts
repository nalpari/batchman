import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { writeChoice } from "./aws-choice";
import { disconnect } from "./aws-login";
import * as analyze from "./analyze";
import { type CollectResult, collectingJob, collectProgress, missingSetup, startCollect, startRedo } from "./collect";

// AWS와 Supabase의 답만 흉내 내고, 수집기와 두 라이브러리는 실제로 돌린다.
const ACCOUNT = "123456789012";
const { fake } = vi.hoisted(() => ({
  fake: {
    state: "connected",
    credentials: async (): Promise<object> => ({}),
    getSession: async (): Promise<object> => ({}),
    refresh: vi.fn(),
    environment: {} as object,
  },
}));
vi.mock("./aws", async (original) => ({
  ...(await original<typeof import("./aws")>()),
  credentialsFor: () => () => fake.credentials(),
  checkAws: async () => fake.state,
}));
vi.mock("@napi-rs/keyring", () => ({ Entry: class { getPassword = () => null; } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getSession: () => fake.getSession(), refreshSession: fake.refresh },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => fake.environment }) }) }),
  }),
}));

type Answer = { status?: number; body?: unknown };
let awsAnswers: Record<string, Answer>;
let awsCalls: string[];
let dbAnswers: Record<string, Answer>;
let dbCalls: { key: string; body: Record<string, unknown>; token: string | null }[];
let logged: string;
let home: string;
/** AWS가 답하기 전에 한 번 부른다. */
let beforeAnswer: () => void | Promise<void>;
let server: Server;

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const name = String(request.headers["x-amz-target"]).split(".")[1];
    awsCalls.push(name);
    await beforeAnswer();
    const { status = 200, body = {} } = awsAnswers[name] ?? {};
    request.resume();
    response.writeHead(status, { "content-type": "application/x-amz-json-1.1" }).end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const task = { taskArn: `arn:aws:ecs:r:${ACCOUNT}:task/c/t1`, startedAt: 1, stoppedAt: 2, containers: [{ name: "app", exitCode: 0 }] };
const sessionFor = (seconds: number) => async () => ({
  data: { session: { access_token: "user-token", expires_at: Date.now() / 1000 + seconds } },
});
const A = { method: "sso", name: "sample-a", id: "11111111-1111-4111-8111-111111111111" } as const;
const B = { method: "sso", name: "sample-b", id: "22222222-2222-4222-8222-222222222222" } as const;
const choose = ({ id, method, name }: typeof A | typeof B) => writeChoice({ id, method, profile: name });

beforeEach(() => {
  globalThis.batchmanCollect = undefined;
  home = mkdtempSync(join(tmpdir(), "batchman-home-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  choose(A);
  beforeAnswer = () => {};
  Object.assign(fake, {
    state: "connected",
    credentials: async () => ({ accessKeyId: "AKIAEXAMPLEEXAMPLE00", secretAccessKey: "sample" }),
    getSession: sessionFor(3600),
    environment: { data: { app_collect: true }, error: null },
  });
  fake.refresh.mockReset().mockResolvedValue({ data: { session: { access_token: "new-token" } } });
  for (const [name, value] of Object.entries({
    AWS_ENDPOINT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:1",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test",
    AWS_REGION: "us-east-1",
    BATCH_QA_CLUSTER: "c",
    BATCH_QA_FAMILY: "f",
    BATCH_QA_CONTAINER: "app",
    BATCH_QA_LOG_GROUP: "g",
  })) vi.stubEnv(name, value);

  awsCalls = [];
  awsAnswers = { ListTasks: { body: { taskArns: [task.taskArn] } }, DescribeTasks: { body: { tasks: [task] } } };
  dbCalls = [];
  dbAnswers = {
    "POST rpc/start_collection": { body: { id: "c1", started_at: "2026-01-02T00:00:00Z" } },
    "POST rpc/finish_collection": { body: true },
    "GET environments": { body: [{ last_collected_at: "2026-01-01T23:50:00Z" }] },
    "GET runs": { body: [] },
  };
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
    const key = `${init.method} ${new URL(input).pathname.replace("/rest/v1/", "")}`;
    dbCalls.push({ key, body: JSON.parse(String(init.body ?? "{}")), token: new Headers(init.headers).get("authorization") });
    init.signal?.throwIfAborted();
    const { status = 200, body } = dbAnswers[key] ?? { status: 204 };
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  });
  logged = "";
  for (const level of ["log", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void (logged += `${args.join(" ")}\n`));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true });
});

const jobOf = (answer: CollectResult) => ("pending" in answer ? answer.job : expect.fail(JSON.stringify(answer)));
async function settle(answer: CollectResult) {
  const job = jobOf(answer);
  await vi.waitFor(() => expect(collectProgress(job)).not.toHaveProperty("pending"), 5_000);
  return collectProgress(job);
}
const run = async (auto = false) => settle(await startCollect(auto, A));
const finished = () => dbCalls.find(({ key }) => key === "POST rpc/finish_collection")?.body;
const DONE = { p_id: "c1", p_error: null, p_saved: 1, p_restored: 0, p_unread: 0 };
const failedWith = (p_error: string) => ({ p_id: "c1", p_error, p_saved: null, p_restored: null, p_unread: null });
/** 부를 때까지 끝나지 않는 Promise. */
function gate() {
  let open = () => {};
  return { opened: new Promise<void>((done) => (open = done)), open: () => open() };
}

test("로그인한 사람의 토큰으로 저장하고, 시작과 끝을 남긴다", async () => {
  expect(await run(true)).toEqual({ ok: true, saved: 1, restored: 0, unread: 0 });
  expect(dbCalls[0]).toMatchObject({ key: "POST rpc/start_collection", body: { p_env: "qa", p_auto: true } });
  expect(dbCalls.map(({ key }) => key)).toContain("POST runs");
  expect(new Set(dbCalls.map(({ token }) => token))).toEqual(new Set(["Bearer user-token"]));
  // 마지막 수집 시각은 `finish_collection()`이 정한다. 앱은 테이블에 직접 쓰지 않는다.
  expect(dbCalls.filter(({ key }) => /^PATCH|collections/.test(key))).toEqual([]);
  expect(finished()).toEqual(DONE);
  expect(new Set(awsCalls)).toEqual(new Set(["ListTasks", "DescribeTasks"]));
});

test("수집이 끝났거나 다른 PC가 수집했으면 원인 분석을 시작하고, 실패했으면 하지 않는다", async () => {
  const start = vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  await run();
  dbAnswers["POST rpc/start_collection"] = { body: { skipped: "recent", retry_in: 60 } };
  await run();
  expect(start).toHaveBeenCalledTimes(2);
  expect(start.mock.calls[0][0]).toEqual({ sso: A.name });
  fake.state = "disconnected";
  await run();
  expect(start).toHaveBeenCalledTimes(2);
});

test("다른 사람이 수집하는 중이거나 방금 수집했으면 AWS를 읽지 않는다", async () => {
  dbAnswers["POST rpc/start_collection"] = { body: { skipped: "running", retry_in: 60 } };
  expect(await run()).toEqual({ skipped: "running", retryIn: 60 });
  expect(awsCalls).toEqual([]);
  expect(dbCalls).toHaveLength(1);
});

test.each([
  ["disconnected", "aws"],
  ["failed", "unreachable"],
])("AWS가 %s이면 시작했다고 남기지 않는다", async (state, error) => {
  fake.state = state;
  expect(await run()).toEqual({ error });
  expect(dbCalls).toEqual([]);
});

const awsError = (type: string) => ({ status: 400, body: { __type: type, message: `arn:aws:iam::${ACCOUNT}:user/x` } });
test.each([
  ["권한 없음", "denied", () => (awsAnswers.ListTasks = awsError("AccessDeniedException"))],
  ["클러스터 없음", "config", () => (awsAnswers.ListTasks = awsError("ClusterNotFoundException"))],
  ["컨테이너 이름이 틀림", "config", () => vi.stubEnv("BATCH_QA_CONTAINER", "other")],
  ["로그인 만료", "aws", () => (awsAnswers.ListTasks = awsError("ExpiredTokenException"))],
  ["모르는 오류", "failed", () => (awsAnswers.ListTasks = awsError("SomethingException"))],
  ["저장 실패", "save", () => (dbAnswers["POST runs"] = { status: 403, body: { code: "42501", message: ACCOUNT } })],
])("%s: 분류한 이름만 남기고 원문은 어디에도 내보내지 않는다", async (_, error, breakIt) => {
  breakIt();
  expect(await run()).toEqual({ error });
  expect(finished()).toEqual(failedWith(error));
  expect(logged).toContain(error);
  expect(logged).not.toMatch(/123456789012|arn:/);
});

test("한 서버에서 두 번 겹쳐 돌지 않는다", async () => {
  const [first, second] = await Promise.all([startCollect(false, A), startCollect(true, A)]);
  expect(second).toEqual(first);
  await settle(first);
  expect(dbCalls.filter(({ key }) => key === "POST rpc/start_collection")).toHaveLength(1);
});

test("토큰이 수집하는 동안 만료될 수 있으면 답하기 전에 갱신한다", async () => {
  fake.getSession = sessionFor(300);
  await startCollect(false, A);
  expect(fake.refresh).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(finished()).toBeDefined(), 5_000);
  expect(new Set(dbCalls.map(({ token }) => token))).toEqual(new Set(["Bearer new-token"]));
});

test("설정이 없거나 SQL을 실행하지 않았으면 무엇을 채울지 알린다", async () => {
  expect(await missingSetup()).toBeNull();
  fake.environment = { data: { app_collect: false }, error: null };
  expect(await missingSetup()).toBe("closed");
  // 이전 버전의 SQL만 실행했으면 열이 없다.
  fake.environment = { data: null, error: { code: "42703" } };
  expect(await missingSetup()).toBe("sql");
  dbAnswers["POST rpc/start_collection"] = { status: 404, body: { code: "PGRST202", message: "" } };
  expect(await run()).toEqual({ error: "setup" });

  vi.stubEnv("BATCH_QA_CLUSTER", " ");
  expect(await missingSetup()).toEqual(["BATCH_QA_CLUSTER"]);
  expect(await startCollect(false, A)).toEqual({ error: "setup" });
});

/** 9분 제한만 손으로 끝낼 수 있게 한다. */
function holdLimit() {
  const { timeout } = AbortSignal;
  const limit = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (ms === 9 * 60_000 ? limit.signal : timeout.call(AbortSignal, ms)));
  return () => limit.abort(new DOMException("", "TimeoutError"));
}

test("자격 증명을 끝없이 기다려도 제한 시간이 지나면 풀리고, 늦게 돌아온 수집은 아무것도 바꾸지 못한다", async () => {
  const expire = holdLimit();
  const late = gate();
  const ready = fake.credentials;
  fake.credentials = vi.fn(async () => (await late.opened, ready()));
  const first = await startCollect(false, A);
  await vi.waitFor(() => expect(fake.credentials).toHaveBeenCalled(), 5_000);
  expire();
  expect(await settle(first)).toEqual({ error: "timeout" });
  expect(finished()).toEqual(failedWith("timeout"));
  expect(collectingJob()).toBeNull();

  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  fake.credentials = ready;
  const second = await run();
  const before = { aws: awsCalls.length, db: dbCalls.length };
  late.open();
  await new Promise((done) => setTimeout(done, 100));
  expect({ aws: awsCalls.length, db: dbCalls.length }).toEqual(before);
  expect(second).toMatchObject({ ok: true });
  expect(collectProgress(jobOf(first))).toEqual({ error: "timeout" });
});

test("토큰을 끝없이 기다려도 답하고 풀린다", async () => {
  const { timeout } = AbortSignal;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout.call(AbortSignal, ms === 15_000 ? 50 : ms));
  fake.getSession = () => new Promise(() => {});
  expect(await run()).toEqual({ error: "save" });
  expect(collectingJob()).toBeNull();
});

test("화면에서 본 로그인이 서버의 것과 다르면 시작하지 않는다", async () => {
  choose(B);
  expect(await startCollect(false, A)).toEqual({ error: "changed" });
  expect(await startCollect(false, { ...B, id: A.id })).toEqual({ error: "changed" });
  expect(await startCollect(false, {})).toEqual({ error: "changed" });
  expect([awsCalls, dbCalls]).toEqual([[], []]);
});

test("수집하는 중에 연결을 끊으면 더 읽지도 저장하지도 않고, 새 로그인은 자기 결과만 받는다", async () => {
  const reading = gate();
  const answer = gate();
  beforeAnswer = () => (reading.open(), answer.opened);
  const first = await startCollect(false, A);
  await reading.opened;
  const before = awsCalls.length;
  expect(await disconnect(A)).toEqual({ ok: true });
  expect(collectingJob()).toBeNull();
  answer.open();
  expect(await settle(first)).toEqual({ error: "cancelled" });
  expect(finished()).toEqual(failedWith("cancelled"));
  await new Promise((done) => setTimeout(done, 100));
  expect(awsCalls).toHaveLength(before);
  expect(dbCalls.map(({ key }) => key)).not.toContain("POST runs");

  choose(B);
  const second = await startCollect(false, B);
  expect(jobOf(second)).not.toBe(jobOf(first));
  expect(await settle(second)).toMatchObject({ ok: true });
  expect(collectProgress(jobOf(first))).toEqual({ error: "cancelled" });
  expect(collectProgress("없는 수집")).toEqual({ error: "failed" });
});

test.each([
  ["거절", { status: 403, body: { code: "42501", message: ACCOUNT } }],
  ["바뀐 행 없음", { body: false }],
])("저장했지만 끝냈다고 남기지 못했으면 성공이라고 하지 않는다: %s", async (_, answer) => {
  dbAnswers["POST rpc/finish_collection"] = answer;
  expect(await run()).toEqual({ error: "unfinished" });
  expect(logged).not.toContain(ACCOUNT);
});

test("분석을 다시 받기 전에 설정, AWS 연결, 로그인을 확인하고 사용자의 토큰으로 맡는다", async () => {
  const redo = vi.spyOn(analyze, "redoAnalyze").mockImplementation(async (_, __, prepare) => {
    const ready = await prepare();
    if ("error" in ready) return ready;
    await ready.db.rpc("redo_analysis", {});
    return { ok: true };
  });
  expect(await startRedo("t1")).toEqual({ ok: true });
  expect(redo.mock.calls[0].slice(0, 2)).toEqual([{ sso: "sample-a" }, "t1"]);
  expect(dbCalls).toEqual([expect.objectContaining({ key: "POST rpc/redo_analysis", token: "Bearer user-token" })]);
  // 곧 만료될 토큰은 응답하기 전에 갱신한다.
  fake.getSession = sessionFor(60);
  await startRedo("t1");
  expect(dbCalls[1].token).toBe("Bearer new-token");
  fake.state = "disconnected";
  expect(await startRedo("t1")).toEqual({ error: "aws" });
  fake.state = "failed";
  expect(await startRedo("t1")).toEqual({ error: "unreachable" });
  redo.mockClear();
  for (const id of [undefined, 3, "", "a b", "../x", "a".repeat(65)]) expect(await startRedo(id)).toEqual({ error: "failed" });
  writeChoice({ id: A.id, method: "none" });
  expect(await startRedo("t1")).toEqual({ error: "aws" });
  vi.stubEnv("AWS_REGION", "");
  expect(await startRedo("t1")).toEqual({ error: "setup" });
  expect(redo).not.toHaveBeenCalled();
});

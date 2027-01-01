import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { type AccountLogin, readChoice, writeChoice } from "./aws-choice";
import { disconnect, loginWithKey } from "./aws-login";
import * as analyze from "./analyze";
import { canCollect, collectFailures, type CollectResult, collectingJob, collectProgress, missingSetup, startCollect, startRedo } from "./collect";
import { varsOf } from "./env-vars";
import { ENVS } from "./envs";

const [QD, QA, LIVE] = ENVS;

// AWS와 Supabase의 답만 흉내 내고, 수집기와 두 라이브러리는 실제로 돌린다.
const ACCOUNT = "123456789012";
const LIVE_ACCOUNT = "222222222222";
const { fake } = vi.hoisted(() => ({
  fake: {
    state: "connected",
    states: new Map<unknown, string>(),
    checked: [] as string[],
    credentials: (async () => ({})) as (source?: unknown) => Promise<object>,
    getSession: async (): Promise<object> => ({}),
    refresh: vi.fn(),
    environment: {} as object,
    /** 설정을 읽지 못했을 때의 답. */
    team: undefined as { error: string } | undefined,
    vault: new Map<string, string>(),
    left: new AbortController(),
  },
}));
vi.mock("./aws", async (original) => ({
  ...(await original<typeof import("./aws")>()),
  credentialsFor: (source: unknown) => () => fake.credentials(source),
  // 어느 계정을 대조하라고 했는지도 남긴다. LIVE로 끝나는 키만 라이브 계정의 것이다.
  checkAws: async (source: { sso: string } | (() => unknown), { account }: { account: string }) => {
    const name = typeof source === "function" ? "key" : source.sso;
    fake.checked.push(`${account} ${name}`);
    if (typeof source === "function") {
      const key = (await Promise.resolve(source()).catch(() => null)) as { accessKeyId: string } | null;
      if (account !== (key?.accessKeyId.endsWith("LIVE") ? "222222222222" : "123456789012")) return "mismatch";
    }
    return fake.states.get(name) ?? fake.state;
  },
}));
vi.mock("./team-env", () => ({ teamEnv: async () => fake.team ?? { vars: varsOf(process.env), left: fake.left.signal } }));
vi.mock("@napi-rs/keyring", () => ({
  Entry: class {
    constructor(
      _: string,
      private name: string,
    ) {}
    getPassword = () => fake.vault.get(this.name) ?? null;
    setPassword = (value: string) => void fake.vault.set(this.name, value);
    deletePassword = () => fake.vault.delete(this.name);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getSession: () => fake.getSession(), refreshSession: fake.refresh },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => fake.environment }) }) }),
  }),
}));

type Answer = { status?: number; body?: unknown };
let awsAnswers: Record<string, Answer>;
let awsCalls: string[];
/** 부른 키와 내용에 따라 답을 다르게 할 때 쓴다. */
let awsFor: ((name: string, key: string | undefined, body: Record<string, unknown>) => Answer | undefined) | undefined;
let dbAnswers: Record<string, Answer>;
let dbCalls: { key: string; body: Record<string, unknown>; token: string | null }[];
let logged: string;
let home: string;
/** AWS가 답하기 전에 한 번 부른다. */
let beforeAnswer: () => void | Promise<void>;
let server: Server;

beforeAll(async () => {
  server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const name = String(request.headers["x-amz-target"]).split(".")[1];
    awsCalls.push(name);
    await beforeAnswer();
    const key = String(request.headers.authorization).match(/Credential=(\w+)/)?.[1];
    const { status = 200, body = {} } = awsFor?.(name, key, JSON.parse(text)) ?? awsAnswers[name] ?? {};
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
/** QA와 QD의 계정에서만 고른 것으로 적는다. */
const pick = (login: AccountLogin, id: string = A.id) => writeChoice({ id, accounts: { [ACCOUNT]: login } });
const choose = ({ id, method, name }: typeof A | typeof B) => pick({ method, profiles: [name] }, id);

beforeEach(() => {
  for (const key of ["QD", "LIVE"]) for (const name of ["CLUSTER", "FAMILY", "CONTAINER", "LOG_GROUP", "ACCOUNT"]) vi.stubEnv(`BATCH_${key}_${name}`, undefined);
  globalThis.batchmanCollect = undefined;
  home = mkdtempSync(join(tmpdir(), "batchman-home-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("AWS_CONFIG_FILE", undefined);
  mkdirSync(join(home, ".aws"));
  const section = (name: string, account: string) => `[profile ${name}]\nsso_start_url = https://sso.example.com/start\nsso_region = us-east-1\nsso_account_id = ${account}\nsso_role_name = Sample\n`;
  // QA와 QD의 계정에는 프로필이 둘이라 고른 것(A나 B)을 쓴다.
  writeFileSync(join(home, ".aws", "config"), [section("sample-a", ACCOUNT), section("sample-b", ACCOUNT), section("sample-live", LIVE_ACCOUNT)].join(""));
  choose(A);
  fake.vault.clear();
  beforeAnswer = () => {};
  Object.assign(fake, {
    state: "connected",
    states: new Map(),
    checked: [],
    credentials: async () => ({ accessKeyId: "AKIAEXAMPLEEXAMPLE00", secretAccessKey: "sample" }),
    getSession: sessionFor(3600),
    environment: { data: { app_collect: true }, error: null },
    team: undefined,
    left: new AbortController(),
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
    BATCH_QA_ACCOUNT: ACCOUNT,
  })) vi.stubEnv(name, value);

  awsCalls = [];
  awsFor = undefined;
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
  return qaOf(collectProgress(job));
}
/** QA만 설정했을 때는 QA의 결과만 본다. */
const qaOf = (result: CollectResult) => ("envs" in result && result.envs.length === 1 ? result.envs[0].result : result);
const run = async (auto = false) => settle(await startCollect(auto, A.id));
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
  expect([start.mock.calls[0][0], start.mock.calls[0][2]]).toEqual([QA, { sso: A.name }]);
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
  const [first, second] = await Promise.all([startCollect(false, A.id), startCollect(true, A.id)]);
  expect(second).toEqual(first);
  await settle(first);
  expect(dbCalls.filter(({ key }) => key === "POST rpc/start_collection")).toHaveLength(1);
});

test("토큰이 수집하는 동안 만료될 수 있으면 답하기 전에 갱신한다", async () => {
  fake.getSession = sessionFor(300);
  await startCollect(false, A.id);
  expect(fake.refresh).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(finished()).toBeDefined(), 5_000);
  expect(new Set(dbCalls.map(({ token }) => token))).toEqual(new Set(["Bearer new-token"]));
});

test("설정이 없거나 SQL을 실행하지 않았으면 무엇을 채울지 알린다", async () => {
  expect(await missingSetup(QA)).toBeNull();
  fake.environment = { data: { app_collect: false }, error: null };
  expect(await missingSetup(QA)).toBe("closed");
  // 이전 버전의 SQL만 실행했으면 열이 없다.
  fake.environment = { data: null, error: { code: "42703" } };
  expect(await missingSetup(QA)).toBe("sql");
  dbAnswers["POST rpc/start_collection"] = { status: 404, body: { code: "PGRST202", message: "" } };
  expect(await run()).toEqual({ error: "setup" });

  vi.stubEnv("BATCH_QA_CLUSTER", " ");
  expect(await missingSetup(QA)).toEqual(["BATCH_QA_CLUSTER"]);
  expect(await startCollect(false, A.id)).toEqual({ error: "setup" });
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
  const first = await startCollect(false, A.id);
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
  expect(qaOf(collectProgress(jobOf(first)))).toEqual({ error: "timeout" });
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
  expect(await startCollect(false, A.id)).toEqual({ error: "changed" });
  for (const seen of [undefined, null, "", A]) expect(await startCollect(false, seen)).toEqual({ error: "changed" });
  expect([awsCalls, dbCalls]).toEqual([[], []]);
});

test("수집하는 중에 연결을 끊으면 더 읽지도 저장하지도 않고, 새 로그인은 자기 결과만 받는다", async () => {
  const reading = gate();
  const answer = gate();
  beforeAnswer = () => (reading.open(), answer.opened);
  const first = await startCollect(false, A.id);
  await reading.opened;
  const before = awsCalls.length;
  expect(await disconnect({ ...A, env: "qa" })).toEqual({ ok: true });
  expect(collectingJob()).toBeNull();
  answer.open();
  expect(await settle(first)).toEqual({ error: "cancelled" });
  expect(finished()).toEqual(failedWith("cancelled"));
  await new Promise((done) => setTimeout(done, 100));
  expect(awsCalls).toHaveLength(before);
  expect(dbCalls.map(({ key }) => key)).not.toContain("POST runs");

  choose(B);
  const second = await startCollect(false, B.id);
  expect(jobOf(second)).not.toBe(jobOf(first));
  expect(await settle(second)).toMatchObject({ ok: true });
  expect(qaOf(collectProgress(jobOf(first)))).toEqual({ error: "cancelled" });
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
  const redo = vi.spyOn(analyze, "redoAnalyze").mockImplementation(async (_, __, ___, ____, prepare) => {
    const ready = await prepare();
    if ("error" in ready) return ready;
    await ready.db.rpc("redo_analysis", {});
    return { ok: true };
  });
  expect(await startRedo("t1", "qa")).toEqual({ ok: true });
  expect([redo.mock.calls[0][0], ...redo.mock.calls[0].slice(2, 4)]).toEqual([QA, { sso: "sample-a" }, "t1"]);
  expect(dbCalls).toEqual([expect.objectContaining({ key: "POST rpc/redo_analysis", token: "Bearer user-token" })]);
  // 곧 만료될 토큰은 응답하기 전에 갱신한다.
  fake.getSession = sessionFor(60);
  await startRedo("t1", "qa");
  expect(dbCalls[1].token).toBe("Bearer new-token");
  fake.state = "disconnected";
  expect(await startRedo("t1", "qa")).toEqual({ error: "aws" });
  fake.state = "failed";
  expect(await startRedo("t1", "qa")).toEqual({ error: "unreachable" });
  redo.mockClear();
  for (const env of [undefined, "prd", "x"]) expect(await startRedo("t1", env)).toEqual({ error: "failed" });
  for (const id of [undefined, 3, "", "a b", "../x", "a".repeat(65)]) expect(await startRedo(id, "qa")).toEqual({ error: "failed" });
  pick({ method: "none" });
  expect(await startRedo("t1", "qa")).toEqual({ error: "aws" });
  vi.stubEnv("AWS_REGION", "");
  expect(await startRedo("t1", "qa")).toEqual({ error: "setup" });
  expect(redo).not.toHaveBeenCalled();
});

const setEnv = (key: string, more: Record<string, string> = {}) => {
  for (const [name, value] of Object.entries({ ACCOUNT, CLUSTER: "c", FAMILY: "f", CONTAINER: "app", LOG_GROUP: "g", ...more })) vi.stubEnv(`BATCH_${key}_${name}`, value);
};
const envsOf = (result: Awaited<ReturnType<typeof run>>) => ("envs" in result ? Object.fromEntries(result.envs.map(({ env, result }) => [env, result])) : expect.fail(JSON.stringify(result)));
const started = () => dbCalls.filter(({ key }) => key === "POST rpc/start_collection").map(({ body }) => body.p_env).sort();

test("설정한 환경을 모두 수집하고, 라이브는 prd로 남긴다", async () => {
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  const start = vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  expect(envsOf(await run())).toEqual({ qa: { ok: true, saved: 1, restored: 0, unread: 0 }, live: { ok: true, saved: 1, restored: 0, unread: 0 } });
  expect(started()).toEqual(["prd", "qa"]);
  // 분석도 환경마다 자기 프로필로 한다.
  expect(new Map(start.mock.calls.map(([env, , source]) => [env.key, source]))).toEqual(new Map([["live", { sso: "sample-live" }], ["qa", { sso: "sample-a" }]]));
  expect(collectFailures()).toEqual([]);
  expect(fake.checked.sort()).toEqual([`${ACCOUNT} sample-a`, `${LIVE_ACCOUNT} sample-live`]);
});

test("한 환경이 실패해도 다른 환경은 수집하고, 어느 환경이 왜 실패했는지 남긴다", async () => {
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  setEnv("QD", { LOG_GROUP: "" });
  fake.states.set("sample-live", "disconnected");
  const start = vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  expect(envsOf(await run())).toEqual({ qd: { error: "setup" }, qa: { ok: true, saved: 1, restored: 0, unread: 0 }, live: { error: "aws" } });
  expect(started()).toEqual(["qa"]);
  expect(start).toHaveBeenCalledOnce();
  expect(collectFailures()).toEqual([{ env: "qd", error: "setup" }, { env: "live", error: "aws" }]);
  // 로그인을 바꾸면 전의 이유는 지난 것이다.
  await disconnect({ ...A, env: "qa" });
  expect(collectFailures()).toEqual([]);
});

/** 라이브의 자격 증명 읽기를 `open()`을 부를 때까지 붙잡고 수집을 시작해, QA가 끝난 때에 돌려준다. */
async function slowLive() {
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  const slow = gate();
  const ready = fake.credentials;
  fake.credentials = async (source) => ((source as { sso: string }).sso === "sample-live" ? (await slow.opened, ready()) : ready());
  const start = vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  const job = await startCollect(false, A.id);
  await vi.waitFor(() => expect(collectProgress(jobOf(job))).toMatchObject({ done: [{ env: "qa" }] }), 5_000);
  await vi.waitFor(() => expect(started()).toEqual(["prd", "qa"]), 5_000);
  return { job, start, open: slow.open };
}
const SAVED = { ok: true, saved: 1, restored: 0, unread: 0 };

test("한 환경이 끝나지 않아도 끝난 환경은 분석을 바로 시작하고, 결과를 주고, 다시 수집한다", async () => {
  const { job: first, start, open } = await slowLive();
  expect(start).toHaveBeenCalledOnce();
  expect(collectProgress(jobOf(first))).toEqual({ pending: true, job: jobOf(first), done: [{ env: "qa", result: SAVED }], running: ["live"] });
  expect(collectingJob()).toBe(jobOf(first));

  const second = await startCollect(false, A.id);
  expect(jobOf(second)).not.toBe(jobOf(first));
  await vi.waitFor(() => expect(collectProgress(jobOf(second))).toMatchObject({ done: [{ env: "qa", result: SAVED }], running: ["live"] }), 5_000);
  // 아직 도는 라이브는 겹쳐 시작하지 않는다.
  expect(started()).toEqual(["prd", "qa", "qa"]);
  open();
  for (const job of [first, second]) expect(envsOf(await settle(job))).toEqual({ qa: SAVED, live: SAVED });
  expect(start).toHaveBeenCalledTimes(3);
  expect(started()).toEqual(["prd", "qa", "qa"]);
  expect(collectingJob()).toBeNull();
});

test("한 환경이 도는 동안 다시 한 요청이 통째로 실패해도 그 환경의 결과를 받는다", async () => {
  const { open } = await slowLive();
  fake.getSession = async () => ({ data: { session: null } });
  const second = await startCollect(false, A.id);
  await vi.waitFor(() => expect(collectProgress(jobOf(second))).toMatchObject({ done: [{ env: "qa", result: { error: "save" } }], running: ["live"] }));
  open();
  expect(envsOf(await settle(second))).toEqual({ qa: { error: "save" }, live: SAVED });
});

test("끝나지 않은 환경만 남았을 때 연결을 끊어도 바로 멈추고, 끝난 환경의 결과는 그대로다", async () => {
  const { job } = await slowLive();
  expect(await disconnect({ ...A, env: "qa" })).toEqual({ ok: true });
  expect(collectingJob()).toBeNull();
  expect(envsOf(await settle(job))).toEqual({ qa: SAVED, live: { error: "cancelled" } });
  expect(collectFailures()).toEqual([]);
});

test("도는 수집은 그 뒤에 여러 번 다시 수집해도 끝까지 물을 수 있다", async () => {
  const { job, open } = await slowLive();
  dbAnswers["POST rpc/start_collection"] = { body: { skipped: "recent", retry_in: 60 } };
  for (let i = 0; i < 11; i++) {
    const next = jobOf(await startCollect(false, A.id));
    await vi.waitFor(() => expect(collectProgress(next)).toMatchObject({ running: ["live"] }));
  }
  expect(collectProgress(jobOf(job))).toHaveProperty("pending");
  open();
  expect(envsOf(await settle(job))).toEqual({ qa: SAVED, live: SAVED });
});

test("요청이 통째로 실패한 이유도 환경이 실패한 이유처럼 남고, 다음 수집이 성공하면 지운다", async () => {
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  const ready = fake.getSession;
  fake.getSession = async () => ({ data: { session: null } });
  expect(await run()).toEqual({ error: "save" });
  expect(collectFailures()).toEqual([{ env: "qa", error: "save" }, { env: "live", error: "save" }]);
  fake.getSession = ready;
  await run();
  expect(collectFailures()).toEqual([]);
});

test("Key로 로그인했으면 계정이 같은 환경은 모두 그 키로, 기록이 없는 계정은 자기 SSO 프로필로 수집하고 분석한다. 닫힌 환경은 하지 않는다", async () => {
  setEnv("QD");
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  const start = vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  pick({ id: A.id, method: "key", last4: "ABCD" });
  expect(envsOf(await run())).toEqual({ qd: SAVED, qa: SAVED, live: SAVED });
  // 같은 계정에 SSO 프로필이 있어도 키만 쓴다.
  expect(start.mock.calls.map(([env, , source]) => [env.key, typeof source]).sort()).toEqual([["live", "object"], ["qa", "function"], ["qd", "function"]]);
  expect(fake.checked.sort()).toEqual([`${ACCOUNT} key`, `${ACCOUNT} key`, `${LIVE_ACCOUNT} sample-live`]);
  expect([await canCollect(QA), await canCollect(QD), await canCollect(LIVE)]).toEqual([true, true, true]);
  choose(A);
  dbAnswers["POST rpc/start_collection"] = { status: 403, body: { code: "42501", message: "" } };
  expect(envsOf(await run())).toEqual({ qd: { error: "closed" }, qa: { error: "closed" }, live: { error: "closed" } });
});

test("QA를 설정하지 않아도 설정한 환경만 수집하고, 아무것도 없으면 알린다", async () => {
  setEnv("QA", { CLUSTER: "", FAMILY: "", CONTAINER: "", LOG_GROUP: "" });
  expect(await startCollect(false, A.id)).toEqual({ error: "setup" });
  setEnv("QD");
  const result = collectProgress(jobOf(await startCollect(false, A.id)));
  expect(result).toHaveProperty("pending");
  await vi.waitFor(() => expect(collectingJob()).toBeNull(), 5_000);
  expect(started()).toEqual(["qd"]);
});

test("환경마다 지금 수집할 수 있는지 안다", async () => {
  expect([await canCollect(QA), await canCollect(QD)]).toEqual([true, false]);
  setEnv("QD");
  expect(await canCollect(QD)).toBe(true);
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  fake.states.set("sample-live", "failed");
  expect(await canCollect(LIVE)).toBe(false);
  fake.environment = { data: { app_collect: false }, error: null };
  expect(await canCollect(QA)).toBe(false);
});

test("열려 있는지 확인하지 못했으면 수집할 수 있다고 하지 않는다", async () => {
  fake.environment = { data: null, error: { code: "57014" } };
  expect(await missingSetup(QA)).toBe("unknown");
  expect(await canCollect(QA)).toBe(false);
});

test("환경의 계정이 아닌 로그인이면 다시 받지 않는다", async () => {
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  // 파일을 손으로 고쳐 다른 계정의 키를 적은 때처럼, 읽기 직전의 확인에서 다르면 멈춘다.
  const key = { id: A.id, method: "key", last4: "0000" } as const;
  writeChoice({ id: A.id, accounts: { [ACCOUNT]: key, [LIVE_ACCOUNT]: key } });
  vi.spyOn(analyze, "redoAnalyze").mockImplementation(async (_, __, ___, ____, prepare) => {
    const ready = await prepare();
    return "error" in ready ? ready : { ok: true };
  });
  expect([await startRedo("t1", "live"), await startRedo("t1", "qa")]).toEqual([{ error: "account" }, { ok: true }]);
});

test("환경마다 자기 계정으로 자기 클러스터를 읽고 자기 이름으로 저장한다", async () => {
  setEnv("QD", { CLUSTER: "qd-c" });
  setEnv("QA", { CLUSTER: "qa-c" });
  setEnv("LIVE", { CLUSTER: "live-c", ACCOUNT: LIVE_ACCOUNT });
  fake.credentials = async (source) => ({ accessKeyId: (source as { sso: string }).sso === "sample-live" ? "AKIALIVE" : "AKIABASE", secretAccessKey: "x" });
  awsFor = (name, key, body) => {
    const id = `${key}-${body.cluster}`;
    if (name === "ListTasks") return { body: { taskArns: [`arn:aws:ecs:r:${ACCOUNT}:task/c/${id}`] } };
    return { body: { tasks: [{ ...task, taskArn: (body.tasks as string[])[0] }] } };
  };
  vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  await run();
  const saved = dbCalls.filter(({ key }) => key === "POST runs").flatMap(({ body }) => body as unknown as { env: string; task_id: string }[]);
  expect(saved.map(({ env, task_id }) => [env, task_id]).sort()).toEqual([["prd", "AKIALIVE-live-c"], ["qa", "AKIABASE-qa-c"], ["qd", "AKIABASE-qd-c"]]);
});

test("정한 계정과 다른 환경은 시작했다고 남기지도 읽지도 않고, 다른 환경은 수집한다", async () => {
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  fake.states.set("sample-live", "mismatch");
  const start = vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  expect(envsOf(await run())).toMatchObject({ qa: { ok: true }, live: { error: "account" } });
  expect(started()).toEqual(["qa"]);
  expect(start).toHaveBeenCalledOnce();
  expect(await canCollect(LIVE)).toBe(false);
  vi.spyOn(analyze, "redoAnalyze").mockImplementation(async (_, __, ___, ____, prepare) => {
    const ready = await prepare();
    return "error" in ready ? ready : { ok: true };
  });
  fake.checked = [];
  expect(await startRedo("t1", "live")).toEqual({ error: "account" });
  await canCollect(LIVE);
  expect(fake.checked).toEqual([`${LIVE_ACCOUNT} sample-live`, `${LIVE_ACCOUNT} sample-live`]);
});

test("AWS가 로그인을 거절하면 화면이 전에 확인한 연결됨을 잊고, 권한만 부족하면 그대로 둔다", async () => {
  const remember = () => void (globalThis.batchmanAwsRecent = new Map([["x", { at: Date.now() }]]));
  const known = () => globalThis.batchmanAwsRecent!.size;
  remember();
  awsAnswers.ListTasks = awsError("AccessDeniedException");
  expect(await run()).toEqual({ error: "denied" });
  expect(known()).toBe(1);
  awsAnswers.ListTasks = awsError("ExpiredTokenException");
  expect(await run()).toEqual({ error: "aws" });
  expect(known()).toBe(0);

  vi.spyOn(analyze, "redoAnalyze").mockImplementation(async (_, __, ___, ____, prepare) => {
    const ready = await prepare();
    return "error" in ready ? ready : { ok: true };
  });
  remember();
  expect(await startRedo("t1", "qa")).toEqual({ ok: true });
  expect(known()).toBe(1);
  fake.state = "disconnected";
  expect(await startRedo("t1", "qa")).toEqual({ error: "aws" });
  expect(known()).toBe(0);
});

test("계정 번호를 틀리게 적은 환경은 AWS에 묻지도 읽지도 않고, 다른 환경은 수집한다", async () => {
  setEnv("LIVE", { ACCOUNT: "---" });
  vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  expect(envsOf(await run())).toMatchObject({ qa: { ok: true }, live: { error: "setup" } });
  expect(fake.checked).toEqual([`${ACCOUNT} sample-a`]);
  expect(await missingSetup(LIVE)).toEqual(["BATCH_LIVE_ACCOUNT"]);
  expect(await startRedo("t1", "live")).toEqual({ error: "setup" });
  expect(await canCollect(LIVE)).toBe(false);
});

test.each([
  ["읽지 못했으면", "unread", "unknown", "unread"],
  ["표가 없으면", "sql", "env-sql", "setup"],
])("배치 설정을 %s 수집도 분석도 하지 않고, 설정이 비었다고 하지 않는다", async (_, error, setup, reason) => {
  fake.team = { error };
  expect(await missingSetup(QA)).toBe(setup);
  expect(await canCollect(QA)).toBe(false);
  expect(await startCollect(false, A.id)).toEqual({ error: reason });
  expect(await startRedo("t1", "qa")).toEqual({ error: reason });
  expect([fake.checked, awsCalls, dbCalls]).toEqual([[], [], []]);
});

test("맞는 프로필이 없는 환경은 다른 프로필로 읽지 않고, 다른 환경은 수집한다", async () => {
  setEnv("QD", { ACCOUNT: "333333333333" });
  vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  expect(envsOf(await run())).toMatchObject({ qd: { error: "aws" }, qa: { ok: true } });
  expect(await startRedo("t1", "qd")).toEqual({ error: "aws" });
  expect(fake.checked).toEqual([`${ACCOUNT} sample-a`]);
});

test("설정을 읽은 사람이 로그아웃하면 그 설정으로 하던 수집과 분석을 멈춘다", async () => {
  const reading = gate();
  const answer = gate();
  beforeAnswer = () => (reading.open(), answer.opened);
  const stop = vi.spyOn(analyze, "cancelAnalyze");
  const first = await startCollect(false, A.id);
  await reading.opened;
  fake.left.abort();
  expect(collectingJob()).toBeNull();
  expect(stop).toHaveBeenCalled();
  answer.open();
  expect(await settle(first)).toEqual({ error: "cancelled" });
  // 읽는 사이에 로그아웃했으면 시작하지 않는다.
  expect(await startCollect(false, A.id)).toEqual({ error: "cancelled" });
  expect(await startRedo("t1", "qa")).toEqual({ error: "cancelled" });
});

test("쓸 로그인이 없는 환경이 있어도, 쓸 로그인이 있는 환경이 하나라도 있으면 수집한다", async () => {
  setEnv("LIVE", { ACCOUNT: LIVE_ACCOUNT });
  vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  writeChoice(null); // QA의 계정에는 프로필이 둘인데 고르지 않았다.
  expect(envsOf(await settle(await startCollect(false, undefined)))).toEqual({ qa: { error: "aws" }, live: SAVED });
  expect(started()).toEqual(["prd"]);
});

const QA_KEY = "AKIAEXAMPLEEXAMPQAQA";
const LIVE_KEY = "AKIAEXAMPLEEXAMPLIVE";
/** 세 환경을 두고, 계정마다 Key로 로그인한다. AWS가 받은 키를 환경마다 남긴다. */
async function keysFor(...envs: ("qa" | "live")[]) {
  for (const key of ["QD", "QA", "LIVE"]) setEnv(key, { CLUSTER: `${key}-c`, ...(key === "LIVE" && { ACCOUNT: LIVE_ACCOUNT }) });
  vi.spyOn(analyze, "startAnalyze").mockReturnValue();
  for (const env of envs) expect(await loginWithKey(env === "qa" ? QA_KEY : LIVE_KEY, "sample", env, async () => "connected")).toEqual({ ok: true });
  fake.credentials = async (source) => (typeof source === "function" ? source() : { accessKeyId: `SSO_${(source as { sso: string }).sso.replace("-", "_")}`, secretAccessKey: "x" });
  const used = new Set<string>();
  awsFor = (_, key, body) => void used.add(`${body.cluster} ${key}`);
  return used;
}
const collectAll = async () => envsOf(await settle(await startCollect(false, readChoice()?.id)));

test("QA와 라이브에서 저마다 Key로 로그인하면 세 환경을 각자의 Key로 수집한다", async () => {
  const used = await keysFor("qa", "live");
  expect(await collectAll()).toMatchObject({ qd: { ok: true }, qa: { ok: true }, live: { ok: true } });
  expect([...used].sort()).toEqual([`LIVE-c ${LIVE_KEY}`, `QA-c ${QA_KEY}`, `QD-c ${QA_KEY}`]);
});

test.each([
  ["QA는 Key, 라이브는 SSO", "qa", ["LIVE-c SSO_sample_live", `QA-c ${QA_KEY}`, `QD-c ${QA_KEY}`]],
  ["QA는 SSO, 라이브는 Key", "live", [`LIVE-c ${LIVE_KEY}`, "QA-c SSO_sample_a", "QD-c SSO_sample_a"]],
] as const)("%s여도 모두 수집한다", async (_, env, expected) => {
  const used = await keysFor(env);
  await collectAll();
  expect([...used].sort()).toEqual(expected);
});

test("라이브만 끊으면 라이브는 읽지 않고 이유를 알리며, 다른 환경은 이어서 수집한다", async () => {
  const used = await keysFor("qa", "live");
  expect(await disconnect({ env: "live", method: "key", name: "****LIVE", id: readChoice()?.id })).toEqual({ ok: true });
  expect(await collectAll()).toMatchObject({ qd: { ok: true }, qa: { ok: true }, live: { error: "aws" } });
  expect([...used].some((one) => one.startsWith("LIVE"))).toBe(false);
  expect(started()).toEqual(["qa", "qd"]);
  expect([await canCollect(QA), await canCollect(LIVE)]).toEqual([true, false]);
});

test("다른 탭에서 다른 계정의 로그인을 바꿨으면, 하던 수집을 멈추고 먼저 연 화면의 수집은 시작하지 않는다", async () => {
  await keysFor("qa");
  const before = readChoice()?.id;
  const reading = gate();
  const answer = gate();
  beforeAnswer = () => (reading.open(), answer.opened);
  const first = await startCollect(false, before);
  await reading.opened;
  expect(await loginWithKey(LIVE_KEY, "sample", "live", async () => "connected")).toEqual({ ok: true });
  answer.open();
  await vi.waitFor(() => expect(envsOf(collectProgress(jobOf(first)))).toEqual({ qd: { error: "cancelled" }, qa: { error: "cancelled" }, live: { error: "cancelled" } }), 5_000);
  expect(await startCollect(false, before)).toEqual({ error: "changed" });
});

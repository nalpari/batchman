import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { ENVS } from "./envs";
import { fakeCodeCommit } from "./fake-codecommit";
import { analyzeBlock, analyzeProgress, cancelAnalyze, redoAnalyze, startAnalyze } from "./analyze";

// AWS, OpenRouter, Supabase의 답만 흉내 내고 나머지는 실제로 돌린다.
vi.mock("./aws", async (original) => ({
  ...(await original<typeof import("./aws")>()),
  credentialsFor: (source: unknown) => async () => ({ accessKeyId: source === "sample-live" ? "AKIALIVE" : "AKIAEXAMPLEEXAMPLE00", secretAccessKey: "sample" }),
}));

const [, QA, LIVE] = ENVS;
const STREAM = "p/app/t1";
const message = (level: string, text: string) => `2026-01-02T14:05:06.123+09:00 ${level} 1 --- [app] [main] c.s.Sample : ${text}`;
type Answer = { status?: number; body: object };
let aws: Record<string, (body: Record<string, unknown>) => Answer>;
let awsCalls: { name: string; key?: string; body: Record<string, unknown> }[];
let sent: string[];
let reply: () => Response | Promise<Response>;
let keyReply: () => Response;
let keyChecks: number;
let started: number;
let queue: object[];
let finished: Record<string, unknown>[];
let logged: string;
let server: Server;

beforeAll(async () => {
  server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const name = String(request.headers["x-amz-target"]).split(".")[1];
    const input = JSON.parse(text);
    awsCalls.push({ name, key: request.headers.authorization?.match(/Credential=(\w+)/)?.[1], body: input });
    const { status = 200, body } = aws[name](input);
    response.writeHead(status, { "content-type": "application/x-amz-json-1.1" }).end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const task = (id: string) => ({ task_id: id, lease: `lease-${id}`, started_at: "2026-01-02T07:00:00Z", stopped_at: "2026-01-02T07:01:00Z", commit: null });
let home: string;
let columns: object | null;
let redo: (args: Record<string, unknown>) => { data?: unknown; error: object | null };
const db = {
  from: () => ({ select: () => ({ limit: async () => ({ error: columns }) }) }),
  rpc: async (name: string, args: Record<string, unknown>) => {
    if (name === "redo_analysis") return redo(args);
    if (name === "start_analysis") return (started++, { data: queue.shift() ?? null, error: null });
    finished.push(args);
    return { data: true, error: null };
  },
} as unknown as SupabaseClient;

beforeEach(() => {
  globalThis.batchmanAnalyze = undefined;
  columns = null;
  home = mkdtempSync(join(tmpdir(), "batchman-analyze-"));
  for (const [name, value] of Object.entries({
    AWS_ENDPOINT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    HOME: home,
    USERPROFILE: home,
    AWS_REGION: "us-east-1",
    BATCH_QA_CLUSTER: "c",
    BATCH_QA_FAMILY: "f",
    BATCH_QA_CONTAINER: "app",
    BATCH_QA_LOG_GROUP: "g",
    OPENROUTER_API_KEY: "test-key",
  })) vi.stubEnv(name, value);
  aws = {
    FilterLogEvents: () => ({ body: { events: [{ logStreamName: "p/other/t1" }, { logStreamName: STREAM }, { logStreamName: "p/app/t2" }] } }),
    GetLogEvents: ({ nextToken }) =>
      nextToken
        ? { body: { events: [], nextForwardToken: "end" } }
        : {
            body: {
              nextForwardToken: "end",
              events: [
                { timestamp: 1, message: message("WARN", "등록 실패: payKey=sample_pay, doc_no=8812, status=500") },
                { timestamp: 2, message: message("ERROR", "1건이 실패했습니다.") },
              ],
            },
          },
  };
  [awsCalls, sent, finished, logged, keyChecks, started] = [[], [], [], "", 0, 0];
  keyReply = () => Response.json({ data: { limit_remaining: null } });
  queue = [task("t1")];
  reply = () =>
    Response.json({
      choices: [{ message: { content: JSON.stringify({ title: "원인", points: [{ text: "설명", lines: [1] }], cause_line: 1, unknowns: [], prompt: "고쳐 주세요." }) } }],
    });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/key")) return (keyChecks++, keyReply());
    sent.push(String(init.body));
    return reply();
  });
  vi.spyOn(console, "error").mockImplementation((...args) => void (logged += `${args.join(" ")}\n`));
});
afterEach(() => {
  rmSync(home, { recursive: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function run() {
  startAnalyze(QA, "sample", db);
  await vi.waitFor(() => expect(analyzeProgress().running).toBe(false), 5_000);
}

test("그 실행의 스트림만 읽고, 가린 로그만 보내고 저장한다", async () => {
  await run();
  expect(awsCalls.map(({ name }) => name)).toEqual(["FilterLogEvents", "GetLogEvents", "GetLogEvents"]);
  expect(awsCalls[0].body).toMatchObject({ startTime: Date.parse("2026-01-02T06:55:00Z"), endTime: Date.parse("2026-01-02T07:06:00Z") });
  expect(awsCalls[1].body).toMatchObject({ logStreamName: STREAM, startFromHead: true });
  expect(finished).toEqual([
    {
      p_env: "qa",
      p_task_id: "t1",
      p_lease: "lease-t1",
      p_error: null,
      p_model: "anthropic/claude-haiku-5.5",
      p_title: "원인",
      p_points: [{ text: "설명", lines: [1] }],
      p_unknowns: [],
      p_evidence: [{ n: 1, time: "09:00:00", level: "WARN", logger: "Sample", text: "등록 실패: payKey=***, doc_no=****, status=500", cause: true }],
      p_prompt: expect.stringMatching(/^고쳐 주세요\.[\s\S]*로그만 보고 쓴 예측/),
      p_confirmed: null,
      p_source_kind: null,
      p_source_repo: null,
      p_source_ref: null,
      p_source_built: null,
    },
  ]);
  expect(sent[0]).toContain("등록 실패");
  expect(JSON.stringify([sent, finished])).not.toMatch(/sample_pay|8812/);
  expect(analyzeProgress()).toMatchObject({ running: false, done: 1 });
});

test("키가 없으면 데이터베이스도 부르지 않는다", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", " ");
  await run();
  expect([queue.length, awsCalls, sent, keyChecks]).toEqual([1, [], [], 0]);
  expect(analyzeBlock()).toBe("nokey");
});

test.each([
  ["key", () => new Response("", { status: 401 })],
  ["credit", () => new Response("", { status: 402 })],
] as const)("키가 거절되면(%s) 실행을 맡지도 로그를 읽지도 않고, 앱을 다시 켤 때까지 그만둔다", async (reason, answer) => {
  keyReply = answer;
  await run();
  await run();
  expect([started, awsCalls, sent, finished, keyChecks]).toEqual([0, [], [], [], 1]);
  expect(analyzeBlock()).toBe(reason);
});

test("키를 확인하지 못했으면 이번에만 건너뛴다", async () => {
  keyReply = () => new Response("", { status: 503 });
  await run();
  expect([started, analyzeBlock()]).toEqual([0, null]);
  keyReply = () => Response.json({ data: {} });
  await run();
  expect(finished).toHaveLength(1);
});

test("확인한 뒤에 키가 거절돼도 앱을 다시 켤 때까지 그만둔다", async () => {
  reply = () => new Response("", { status: 401 });
  await run();
  expect(finished).toEqual([expect.objectContaining({ p_error: "key" })]);
  await run();
  expect([started, keyChecks, analyzeBlock()]).toEqual([1, 1, "key"]);
});

test("한 실행의 글이 거절돼도(403) 다음 실행은 분석한다", async () => {
  queue = [task("t1"), task("t1")];
  const { reply: good } = { reply };
  let first = true;
  reply = () => (first ? ((first = false), new Response("", { status: 403 })) : good());
  await run();
  expect(finished.map(({ p_error }) => p_error)).toEqual(["refused", null]);
  expect(analyzeBlock()).toBeNull();
});

test("여러 줄이 든 이벤트로도 읽는 양의 한도를 넘지 못한다", async () => {
  const events = [{ timestamp: 1, message: "\n".repeat(200_001) }];
  aws.GetLogEvents = () => ({ body: { events, nextForwardToken: "end" } });
  await run();
  queue = [task("t1")];
  events[0].message = "가".repeat(7_000_001);
  await run();
  expect(finished.map(({ p_error }) => p_error)).toEqual(["long", "long"]);
  expect(sent).toEqual([]);
});

test("한 번에 다섯 건까지만 하고, 겹쳐 돌지 않는다", async () => {
  queue = Array.from({ length: 8 }, () => task("t1"));
  startAnalyze(QA, "sample", db);
  await run();
  expect([finished.length, queue.length]).toEqual([5, 3]);
});

test("로그가 없으면 AI를 부르지 않고, 다음 실행으로 넘어간다", async () => {
  queue = [task("none"), task("t1")];
  await run();
  expect(finished.map(({ p_error }) => p_error)).toEqual(["nolog", null]);
  expect(sent).toHaveLength(1);
});

test.each([
  ["AWS 오류", "aws", () => (aws.GetLogEvents = () => ({ status: 400, body: { __type: "AccessDeniedException", message: "arn:aws:iam::123456789012:user/x" } }))],
  ["키 거절", "key", () => (reply = () => new Response("원문", { status: 401 }))],
])("%s: 분류한 이름만 남기고 이번에는 더 하지 않는다", async (_, error, breakIt) => {
  breakIt();
  queue = [task("t1"), task("t1")];
  await run();
  expect(finished).toEqual([expect.objectContaining({ p_error: error, p_title: null, p_evidence: null })]);
  expect(queue).toHaveLength(1);
  expect(logged).toContain(error);
  expect(logged).not.toMatch(/arn:|123456789012|원문/);
});

test("보내기 전에 멈추면 횟수에 넣지 않는 이유를 남긴다", async () => {
  queue = [task("t1"), task("t1")];
  const { GetLogEvents } = aws;
  aws.GetLogEvents = (body) => (cancelAnalyze(), GetLogEvents(body));
  startAnalyze(QA, "sample", db);
  await vi.waitFor(() => expect(finished).toHaveLength(1), 5_000);
  expect(finished[0]).toMatchObject({ p_error: "cancelled" });
  expect([queue.length, sent.length]).toEqual([1, 0]);
});

test("AI에 보낸 뒤에 멈추거나 시간이 다 되면 횟수에 넣는 이유를 남긴다", async () => {
  queue = [task("t1"), task("t1")];
  reply = () => (cancelAnalyze(), Promise.reject(new Error("멈춤")));
  startAnalyze(QA, "sample", db);
  await vi.waitFor(() => expect(finished).toHaveLength(1), 5_000);
  expect(finished[0]).toMatchObject({ p_error: "interrupted" });
  expect(queue).toHaveLength(1);

  const { timeout } = AbortSignal;
  const limit = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (ms === 5 * 60_000 ? limit.signal : timeout.call(AbortSignal, ms)));
  reply = () => (limit.abort(new DOMException("", "TimeoutError")), Promise.reject(limit.signal.reason));
  await run();
  expect(finished[1]).toMatchObject({ p_error: "interrupted" });
});

test("맡는 사이에 멈췄으면 로그도 읽지 않는다", async () => {
  queue = [task("t1")];
  const slow = { ...db, rpc: (name: string, args: object) => (name === "start_analysis" && cancelAnalyze(), db.rpc(name, args)) };
  startAnalyze(QA, "sample", slow as unknown as SupabaseClient);
  await vi.waitFor(() => expect(finished).toHaveLength(1), 5_000);
  expect(finished[0]).toMatchObject({ p_error: "cancelled" });
  expect([awsCalls, sent]).toEqual([[], []]);
});

test("다시 실행하라는 답은 아무것도 저장하지 않고 보류했다고 남긴다", async () => {
  reply = () =>
    Response.json({
      choices: [{ message: { content: JSON.stringify({ title: "한 번 더 실행하세요.", points: [{ text: "설명", lines: [1] }], cause_line: 1, unknowns: [], prompt: "고쳐 주세요." }) } }],
    });
  await run();
  expect(finished).toEqual([expect.objectContaining({ p_error: "withheld", p_title: null, p_points: null, p_unknowns: null, p_evidence: null })]);
});

test("예전 SQL이면 실행을 맡거나 비용을 쓰기 전에 그만두고, SQL을 실행하면 다시 한다", async () => {
  columns = { code: "42703" };
  await run();
  expect([started, awsCalls, sent, analyzeBlock()]).toEqual([0, [], [], "sql"]);
  columns = null;
  await run();
  expect([finished.length, analyzeBlock()]).toEqual([1, null]);
});

/** 이 PC에 저장소를 연결해 두고, 로그에 그 코드의 스택을 넣는다. */
function connectRepo(files: Record<string, string>) {
  mkdirSync(join(home, ".batchman"));
  writeFileSync(join(home, ".batchman", "repo.json"), JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", kind: "codecommit", region: "us-east-1", name: "sample-app" }));
  const reply = fakeCodeCommit({ name: "sample-app", files, refs: { "refs/heads/main": "a".repeat(40), ["a".repeat(40)]: "a".repeat(40), "refs/tags/v7": "b".repeat(40), ["b".repeat(40)]: "b".repeat(40) } });
  for (const name of ["GetRepository", "GetFolder", "GetFile"]) {
    aws[name] = (input) => {
      const [status, body] = reply(name, input as Record<string, string>);
      return { status, body };
    };
  }
  aws.GetLogEvents = ({ nextToken }) => ({
    body: { nextForwardToken: "end", events: nextToken ? [] : [{ timestamp: 1, message: message("ERROR", "실패") }, { timestamp: 1, message: "\tat com.sample.OrderService.save(OrderService.java:3)" }] },
  });
}
const FILE = "src/main/java/com/sample/OrderService.java";
const verified = (line: number) => () =>
  Response.json({
    choices: [{ message: { content: JSON.stringify({ title: "원인", points: [{ text: "설명", lines: [1] }], cause_line: 1, confirmed: [{ text: "확인함", refs: [{ file: FILE, line }] }], prompt: `${FILE}:3을 고쳐 주세요.` }) } }],
  });

test("저장소를 연결했으면 오류가 난 줄의 앞뒤를 가려서 함께 보내고, 확인한 점과 본 커밋을 남긴다", async () => {
  connectRepo({ [FILE]: ["class A {", 'String password = "hunter2";', "save();", "}"].join("\n") });
  queue = [{ ...task("t1"), commit: "v7" }];
  reply = verified(3);
  await run();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("3> save();");
  expect(sent[0]).not.toContain("hunter2");
  expect(finished[0]).toMatchObject({
    p_error: null,
    p_unknowns: [],
    p_confirmed: [{ text: "확인함", refs: [{ file: FILE, line: 3 }] }],
    p_prompt: expect.stringContaining(`CodeCommit · sample-app\n기준: 커밋 ${"b".repeat(40)} (실행한 이미지의 커밋)`),
    p_source_kind: "codecommit",
    p_source_repo: "sample-app",
    p_source_ref: "b".repeat(40),
    p_source_built: true,
  });
});

test("저장소를 읽지 못해도 로그만 보고 분석한다", async () => {
  connectRepo({ [FILE]: "x" });
  aws.GetRepository = () => ({ status: 400, body: { __type: "AccessDeniedException", message: "arn:aws:iam::123456789012:user/x" } });
  await run();
  expect(finished[0]).toMatchObject({ p_error: null, p_confirmed: null, p_source_repo: "sample-app", p_source_ref: null, p_source_built: null });
  expect(sent[0]).not.toContain("source-");
  expect(logged).toContain("denied");
  expect(logged).not.toMatch(/arn:|123456789012/);
});

test("AWS 연결을 끊으면 소스를 읽는 것도 멈추고 AI에 보내지 않는다", async () => {
  connectRepo({ [FILE]: "x" });
  const { GetRepository } = aws;
  aws.GetRepository = (body) => (cancelAnalyze(), GetRepository(body));
  startAnalyze(QA, "sample", db);
  await vi.waitFor(() => expect(finished).toHaveLength(1), 5_000);
  expect(finished[0]).toMatchObject({ p_error: "cancelled" });
  expect([sent, awsCalls.some(({ name }) => name === "GetFile")]).toEqual([[], false]);
});

const plainAnswer = () =>
  Response.json({ choices: [{ message: { content: JSON.stringify({ title: "원인", points: [{ text: "설명", lines: [1] }], cause_line: 1, unknowns: [], prompt: "고쳐 주세요." }) } }] });

test("소스를 읽는 중에 저장소를 끊으면 더 읽지 않고, 읽은 것도 보내지 않은 채 로그만 보고 분석한다", async () => {
  connectRepo({ [FILE]: ["class A {", "", "save();", "}"].join("\n") });
  queue = [task("t1"), task("t2")];
  reply = plainAnswer;
  const { GetFile } = aws;
  aws.GetFile = (body) => (rmSync(join(home, ".batchman", "repo.json")), GetFile(body));
  await run();
  expect(finished).toHaveLength(2);
  for (const one of finished) expect(one).toMatchObject({ p_error: null, p_confirmed: null, p_source_kind: null, p_source_repo: null, p_source_ref: null });
  expect(sent.join()).not.toContain("source-");
  expect(awsCalls.filter(({ name }) => name === "GetFile")).toHaveLength(1);
});

test("분석하는 사이에 저장소를 바꾸면 다음 실행부터 새 저장소를 읽는다", async () => {
  connectRepo({ [FILE]: ["class A {", "", "save();", "}"].join("\n") });
  queue = [task("t1"), task("t2")];
  const state = join(home, ".batchman", "repo.json");
  reply = () => {
    if (sent.length > 1) return verified(3)();
    writeFileSync(state, readFileSync(state, "utf8").replaceAll("1111", "2222"));
    return verified(3)();
  };
  await run();
  expect(finished.map((one) => (one as { p_source_ref: string }).p_source_ref)).toEqual(["a".repeat(40), "a".repeat(40)]);
  expect(sent.every((body) => body.includes("source-"))).toBe(true);
});

/** 5분 제한만 마음대로 끝낼 수 있게 바꾼다. */
function limitOf() {
  const { timeout } = AbortSignal;
  const limit = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (ms === 5 * 60_000 ? limit.signal : timeout.call(AbortSignal, ms)));
  return () => limit.abort(new DOMException("", "TimeoutError"));
}

test.each(["FilterLogEvents", "GetLogEvents", "GetFile"])("AI에 보내기 전에 5분이 다 되면 횟수에 넣는 이유를 남긴다: %s", async (name) => {
  connectRepo({ [FILE]: "x" });
  const expire = limitOf();
  const answer = aws[name];
  aws[name] = (body) => (expire(), answer(body));
  await run();
  expect(finished).toEqual([expect.objectContaining({ p_error: "long" })]);
  expect(sent).toEqual([]);
});

test("로그를 읽자마자 기한이 지나도 횟수에 넣고, 맡는 사이에 지났으면 넣지 않는다", async () => {
  const now = Date.now();
  let late = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now + late);
  const { GetLogEvents } = aws;
  aws.GetLogEvents = (body) => ((late = 5 * 60_000), GetLogEvents(body));
  await run();
  expect(finished[0]).toMatchObject({ p_error: "long" });

  late = 0;
  queue = [task("t1")];
  const expire = limitOf();
  const slow = { ...db, rpc: (name: string, args: object) => (name === "start_analysis" && expire(), db.rpc(name, args)) };
  startAnalyze(QA, "sample", slow as unknown as SupabaseClient);
  await vi.waitFor(() => expect(finished).toHaveLength(2), 5_000);
  expect(finished[1]).toMatchObject({ p_error: "cancelled" });
  expect(sent).toEqual([]);
});

const searches = () => awsCalls.filter(({ name }) => name === "FilterLogEvents").map(({ body }) => body as Record<string, unknown>);

test("판정에 쓰는 줄이 없는 실행도 같은 시간대를 조건 없이 다시 찾아 분석한다", async () => {
  aws.FilterLogEvents = ({ filterPattern, nextToken }) => {
    if (filterPattern) return { body: { events: [{ logStreamName: "p/app/t2" }] } };
    return { body: nextToken ? { events: [{ logStreamName: STREAM }], nextToken: "3" } : { events: [{ logStreamName: "p/other/t1" }], nextToken: "2" } };
  };
  await run();
  expect(finished[0]).toMatchObject({ p_error: null, p_title: "원인" });
  const [first, ...rest] = searches();
  expect(first.filterPattern).toEqual(expect.any(String));
  expect(rest).toHaveLength(2); // 찾으면 다음 쪽을 읽지 않는다.
  for (const one of rest) {
    expect(one).not.toHaveProperty("filterPattern");
    expect(one).toMatchObject({ startTime: first.startTime, endTime: first.endTime });
  }
});

test("조건 없이 찾을 때는 정해 둔 쪽수와 시간까지만 보고, 멈추면 그만둔다", async () => {
  let page = 0;
  const busy = (each = () => {}): (typeof aws)[string] => ({ filterPattern }) => {
    if (filterPattern) return { body: { events: [] } };
    each();
    return { body: { events: [{ logStreamName: "p/app/t2" }], nextToken: String(++page) } };
  };
  aws.FilterLogEvents = busy();
  await run();
  expect([finished[0], searches().length]).toEqual([expect.objectContaining({ p_error: "nolog" }), 1 + 30]);

  awsCalls = [];
  queue = [task("t1")];
  const now = Date.now();
  let late = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now + late);
  aws.FilterLogEvents = busy(() => (late += 40_000));
  await run();
  expect([finished[1], searches().length]).toEqual([expect.objectContaining({ p_error: "nolog" }), 1 + 2]);

  awsCalls = [];
  queue = [task("t1")];
  aws.FilterLogEvents = busy(cancelAnalyze);
  startAnalyze(QA, "sample", db);
  await vi.waitFor(() => expect(finished).toHaveLength(3), 5_000);
  expect([finished[2], searches().length]).toEqual([expect.objectContaining({ p_error: "cancelled" }), 2]);
});

const ready = async () => ({ db });
const idle = () => vi.waitFor(() => expect(analyzeProgress().running).toBe(false), 5_000);

test("고른 실행 하나만 같은 방법으로 다시 분석한다", async () => {
  const asked: object[] = [];
  redo = (args) => (asked.push(args), { data: task("t1"), error: null });
  expect(await redoAnalyze(QA, "sample", "t1", ready)).toEqual({ ok: true });
  expect(analyzeProgress().running).toBe(true);
  await idle();
  expect(asked).toEqual([{ p_env: "qa", p_task_id: "t1" }]);
  expect([started, finished.length, sent.length, analyzeProgress().done]).toEqual([0, 1, 1, 1]);
  expect(finished[0]).toMatchObject({ p_task_id: "t1", p_lease: "lease-t1", p_error: null, p_title: "원인" });
});

test("다시 받다가 실패하면 이유를 남긴다", async () => {
  redo = () => ({ data: task("none"), error: null });
  await redoAnalyze(QA, "sample", "none", ready);
  await idle();
  expect(finished).toEqual([expect.objectContaining({ p_error: "nolog" })]);
});

test("두 번 누르거나 이미 분석하는 중이면 하나만 한다", async () => {
  redo = () => ({ data: task("t1"), error: null });
  expect(await Promise.all([redoAnalyze(QA, "sample", "t1", ready), redoAnalyze(QA, "sample", "t1", ready)])).toEqual([{ ok: true }, { error: "busy" }]);
  startAnalyze(QA, "sample", db);
  await idle();
  expect([finished.length, started]).toEqual([1, 0]);
});

test("맡지 못했으면 로그를 읽거나 AI에 묻지 않고 이유를 돌려준다", async () => {
  const ask = () => redoAnalyze(QA, "sample", "t1", ready);
  redo = () => ({ data: { skipped: "limit", retry_in: 130 }, error: null });
  expect(await ask()).toEqual({ skipped: "limit", retryIn: 130 });
  redo = () => ({ data: { skipped: "running" }, error: null });
  expect(await ask()).toEqual({ skipped: "running" });
  redo = () => ({ error: { code: "PGRST202" } });
  expect(await ask()).toEqual({ error: "sql" });
  redo = () => ({ error: { code: "42501" } });
  expect(await ask()).toEqual({ error: "closed" });
  redo = () => expect.fail("맡으면 안 된다");
  expect(await redoAnalyze(QA, "sample", "t1", async () => ({ error: "aws" }))).toEqual({ error: "aws" });
  // 확인하는 사이에 AWS 연결이 바뀌었다.
  expect(await redoAnalyze(QA, "sample", "t1", async () => (cancelAnalyze(), { db }))).toEqual({ error: "cancelled" });
  keyReply = () => new Response("", { status: 503 });
  expect(await ask()).toEqual({ error: "ai" });
  keyReply = () => new Response("", { status: 401 });
  expect([await ask(), await ask(), analyzeBlock()]).toEqual([{ error: "blocked" }, { error: "blocked" }, "key"]);
  expect([awsCalls, sent, finished, analyzeProgress().running]).toEqual([[], [], [], false]);
});

test("다시 받는 중에 AWS 연결이 바뀌면 멈춘다", async () => {
  redo = () => ({ data: task("t1"), error: null });
  const { GetLogEvents } = aws;
  aws.GetLogEvents = (body) => (cancelAnalyze(), GetLogEvents(body));
  await redoAnalyze(QA, "sample", "t1", ready);
  await vi.waitFor(() => expect(finished).toHaveLength(1), 5_000);
  expect([finished[0].p_error, sent.length]).toEqual(["cancelled", 0]);
});

test("다시 실행하라는 문장만 빼고 저장하며, 뺀 문장은 저장하지도 찍지도 않는다", async () => {
  reply = () =>
    Response.json({
      choices: [{ message: { content: JSON.stringify({ title: "원인", points: [{ text: "설명입니다. 배치를 재실행하세요.", lines: [1] }], cause_line: 1, unknowns: [], prompt: "고쳐 주세요." }) } }],
    });
  await run();
  expect(finished[0]).toMatchObject({ p_error: null, p_points: [{ text: "설명입니다.", lines: [1], dropped: 1 }] });
  expect(JSON.stringify(finished) + logged).not.toContain("재실행");
});

test("환경마다 따로 돌고, 그 환경의 설정과 이름으로 읽고 남긴다", async () => {
  for (const name of ["CLUSTER", "FAMILY", "LOG_GROUP"]) vi.stubEnv(`BATCH_LIVE_${name}`, `live-${name}`);
  vi.stubEnv("BATCH_LIVE_CONTAINER", "app");
  const asked: unknown[] = [];
  const two = { ...db, rpc: (name: string, args: Record<string, unknown>) => (name === "start_analysis" && asked.push(args.p_env), db.rpc(name, args)) } as unknown as SupabaseClient;
  queue = [task("t1"), task("t2")];
  startAnalyze(QA, "sample", two);
  startAnalyze(LIVE, "sample-live", two);
  startAnalyze(LIVE, "sample-live", two); // 같은 환경은 겹치지 않는다.
  await idle();
  expect(new Set(asked)).toEqual(new Set(["qa", "prd"]));
  expect(finished.map(({ p_env }) => p_env).sort()).toEqual(["prd", "qa"]);
  expect(new Set(awsCalls.map(({ body }) => body.logGroupName))).toEqual(new Set(["g", "live-LOG_GROUP"]));
  expect(analyzeProgress()).toMatchObject({ running: false, done: 2 });
});

test("로그인이 바뀌면 모든 환경의 분석을 멈춘다", async () => {
  for (const name of ["CLUSTER", "FAMILY", "CONTAINER", "LOG_GROUP"]) vi.stubEnv(`BATCH_LIVE_${name}`, "x");
  queue = [task("t1"), task("t2")];
  const never = { ...db, from: () => ({ select: () => ({ limit: () => new Promise(() => {}) }) }) } as unknown as SupabaseClient;
  startAnalyze(QA, "sample", never);
  startAnalyze(LIVE, "sample", never);
  expect(analyzeProgress().running).toBe(true);
  cancelAnalyze();
  expect(analyzeProgress().running).toBe(false);
});

test("환경마다 자기 계정, 로그 그룹, 실행을 읽고 그 결과를 자기 이름으로 남긴다", async () => {
  for (const name of ["CLUSTER", "FAMILY"]) vi.stubEnv(`BATCH_LIVE_${name}`, "x");
  vi.stubEnv("BATCH_LIVE_CONTAINER", "app");
  vi.stubEnv("BATCH_LIVE_LOG_GROUP", "live-g");
  const given: Record<string, object | undefined> = { qa: task("qa-1"), prd: task("live-1") };
  const two = {
    ...db,
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name !== "start_analysis") return db.rpc(name, args);
      const one = given[String(args.p_env)];
      delete given[String(args.p_env)];
      return { data: one ?? null, error: null };
    },
  } as unknown as SupabaseClient;
  // 두 그룹에 상대의 실행도 있다. 그룹이나 실행을 바꿔 읽으면 글이 달라진다.
  aws.FilterLogEvents = () => ({ body: { events: [{ logStreamName: "p/app/qa-1" }, { logStreamName: "p/app/live-1" }] } });
  aws.GetLogEvents = ({ logGroupName, logStreamName, nextToken }) => {
    const at = `${logGroupName} ${logStreamName}`;
    const count = at === "g p/app/qa-1" ? 11 : at === "live-g p/app/live-1" ? 22 : 99;
    return { body: { nextForwardToken: "end", events: nextToken ? [] : [{ timestamp: 1, message: message("ERROR", `${count}건이 실패했습니다.`) }] } };
  };
  startAnalyze(QA, "sample", two);
  startAnalyze(LIVE, "sample-live", two);
  await idle();
  expect(new Set(awsCalls.map(({ key, body }) => `${key} ${body.logGroupName}`))).toEqual(new Set(["AKIAEXAMPLEEXAMPLE00 g", "AKIALIVE live-g"]));
  const texts = finished.map(({ p_env, p_task_id, p_lease, p_evidence }) => [p_env, p_task_id, p_lease, (p_evidence as { text: string }[])[0].text]);
  expect(texts.sort()).toEqual([["prd", "live-1", "lease-live-1", "22건이 실패했습니다."], ["qa", "qa-1", "lease-qa-1", "11건이 실패했습니다."]]);
});

test("로그를 읽다가 로그인을 거절당하면 화면이 전에 확인한 연결됨을 잊는다", async () => {
  const remember = () => void (globalThis.batchmanAwsRecent = new Map([["x", { at: Date.now() }]]));
  const known = () => globalThis.batchmanAwsRecent!.size;
  for (const [type, left] of [["AccessDeniedException", 1], ["ExpiredTokenException", 0]] as const) {
    remember();
    queue = [task("t1")];
    aws.GetLogEvents = () => ({ status: 400, body: { __type: type, message: "x" } });
    await run();
    expect([finished.at(-1)?.p_error, known()]).toEqual(["aws", left]);
  }
  // 소스를 읽다가 거절당해도 같다.
  connectRepo({ [FILE]: "x" });
  for (const [type, left] of [["AccessDeniedException", 1], ["ExpiredTokenException", 0]] as const) {
    remember();
    queue = [task("t1")];
    aws.GetRepository = () => ({ status: 400, body: { __type: type, message: "x" } });
    await run();
    expect([finished.at(-1)?.p_error, known()]).toEqual([null, left]);
  }
});

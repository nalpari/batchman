import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { analyzeBlock, analyzeProgress, cancelAnalyze, startAnalyze } from "./analyze";

// AWS, OpenRouter, Supabase의 답만 흉내 내고 나머지는 실제로 돌린다.
vi.mock("./aws", async (original) => ({
  ...(await original<typeof import("./aws")>()),
  credentialsFor: () => async () => ({ accessKeyId: "AKIAEXAMPLEEXAMPLE00", secretAccessKey: "sample" }),
}));

const STREAM = "p/app/t1";
const message = (level: string, text: string) => `2026-01-02T14:05:06.123+09:00 ${level} 1 --- [app] [main] c.s.Sample : ${text}`;
type Answer = { status?: number; body: object };
let aws: Record<string, (body: Record<string, unknown>) => Answer>;
let awsCalls: { name: string; body: Record<string, unknown> }[];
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
    awsCalls.push({ name, body: input });
    const { status = 200, body } = aws[name](input);
    response.writeHead(status, { "content-type": "application/x-amz-json-1.1" }).end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const task = (id: string) => ({ task_id: id, lease: `lease-${id}`, started_at: "2026-01-02T07:00:00Z", stopped_at: "2026-01-02T07:01:00Z" });
const db = {
  rpc: async (name: string, args: Record<string, unknown>) => {
    if (name === "start_analysis") return (started++, { data: queue.shift() ?? null, error: null });
    finished.push(args);
    return { data: true, error: null };
  },
} as unknown as SupabaseClient;

beforeEach(() => {
  globalThis.batchmanAnalyze = undefined;
  for (const [name, value] of Object.entries({
    AWS_ENDPOINT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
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
      choices: [{ message: { content: JSON.stringify({ title: "원인", points: [{ text: "설명", lines: [1] }], cause_line: 1, unknowns: [] }) } }],
    });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/key")) return (keyChecks++, keyReply());
    sent.push(String(init.body));
    return reply();
  });
  vi.spyOn(console, "error").mockImplementation((...args) => void (logged += `${args.join(" ")}\n`));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function run() {
  startAnalyze("sample", db);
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
      p_evidence: [{ n: 1, time: "09:00:00", level: "WARN", logger: "Sample", text: "등록 실패: payKey=[비밀], doc_no=[식별자], status=500", cause: true }],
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
  startAnalyze("sample", db);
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
  startAnalyze("sample", db);
  await vi.waitFor(() => expect(finished).toHaveLength(1), 5_000);
  expect(finished[0]).toMatchObject({ p_error: "cancelled" });
  expect([queue.length, sent.length]).toEqual([1, 0]);
});

test("AI에 보낸 뒤에 멈추거나 시간이 다 되면 횟수에 넣는 이유를 남긴다", async () => {
  queue = [task("t1"), task("t1")];
  reply = () => (cancelAnalyze(), Promise.reject(new Error("멈춤")));
  startAnalyze("sample", db);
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
  const slow = { rpc: (name: string, args: object) => (name === "start_analysis" && cancelAnalyze(), db.rpc(name, args)) };
  startAnalyze("sample", slow as unknown as SupabaseClient);
  await vi.waitFor(() => expect(finished).toHaveLength(1), 5_000);
  expect(finished[0]).toMatchObject({ p_error: "cancelled" });
  expect([awsCalls, sent]).toEqual([[], []]);
});

test("다시 실행하라는 답은 아무것도 저장하지 않고 보류했다고 남긴다", async () => {
  reply = () =>
    Response.json({
      choices: [{ message: { content: JSON.stringify({ title: "한 번 더 실행하세요.", points: [{ text: "설명", lines: [1] }], cause_line: 1, unknowns: [] }) } }],
    });
  await run();
  expect(finished).toEqual([expect.objectContaining({ p_error: "withheld", p_title: null, p_points: null, p_unknowns: null, p_evidence: null })]);
});

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { fakeCodeCommit } from "./fake-codecommit";

// `scripts/analyze-try.mjs`를 실제로 띄운다. AWS와 AI 프로그램의 답만 흉내 낸다.
const TASK = "0123456789abcdef0123456789abcdef";
const message = (level: string, text: string) => `2026-01-02T14:05:06.123+09:00 ${level} 1 --- [app] [main] c.s.SampleClient : ${text}`;
const ANSWER = { title: "외부 API가 503을 돌려줬습니다", points: [{ text: "요청이 실패했습니다.", lines: [1] }], cause_line: 1, unknowns: ["이유는 로그에 없습니다."], prompt: "요청을 만드는 코드가 문제로 보입니다. 살펴보고 고쳐 주세요." };
let server: Server;
let home: string;
let calls: { name: string; body: Record<string, unknown> }[];
/** 로그와 코드를 읽을 때 쓴 키. */
let keys: (string | undefined)[];
let answer: object;
let logStatus: number;
let login: boolean;
/** STS가 정상으로 답하지 않을 때의 상태와 글. */
let stsReply: [number, string] | null;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "batchman-try-"));
  server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const name = String(request.headers["x-amz-target"] ?? request.url).split(".").at(-1)!;
    if (!text.includes("GetCallerIdentity") && !request.url!.includes("/federation/")) keys.push(String(request.headers.authorization).match(/Credential=(\w+)/)?.[1]);
    if (text.includes("GetCallerIdentity")) {
      if (stsReply) return void response.writeHead(stsReply[0]).end(stsReply[1]);
      return void response.end(`<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>arn:aws:iam::111111111111:user/x</Arn><UserId>X</UserId><Account>111111111111</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`);
    }
    if (request.url!.includes("/federation/credentials")) {
      return void response.setHeader("content-type", "application/json").end(JSON.stringify({ roleCredentials: { accessKeyId: "ASIAEXAMPLE", secretAccessKey: "x", sessionToken: "x", expiration: Date.now() + 3_600_000 } }));
    }
    calls.push({ name, body: text ? JSON.parse(text) : {} });
    const events = [
      { timestamp: 1, message: message("WARN", "실패: payKey=sample_pay, doc_no=8812, status=500") },
      { timestamp: 1, message: "\tat com.sample.Client.send(Client.java:2)" },
    ];
    const repo = fakeCodeCommit({
      name: "sample-app",
      files: { "src/main/java/com/sample/Client.java": 'String apiKey = "hunter2";\nsend();' },
      refs: { "refs/heads/main": "a".repeat(40), ["a".repeat(40)]: "a".repeat(40) },
    });
    const known: Record<string, [number, object]> = {
      FilterLogEvents: [logStatus, logStatus === 200 ? { events: [{ logStreamName: `p/app/${TASK}` }] } : { __type: "AccessDeniedException", message: "arn:aws:iam::123456789012:user/x" }],
      GetLogEvents: [200, { events: "nextToken" in calls.at(-1)!.body ? [] : events, nextForwardToken: "end" }],
    };
    const [status, body] = known[name] ?? repo(name, calls.at(-1)!.body as Record<string, string>);
    response.writeHead(status, { "content-type": "application/x-amz-json-1.1" }).end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  // 프로그램을 찾고 띄우는 파일만 바꿔 끼운다. 받은 인자와 글을 `asked`에 적고 `answer`를 돌려준다.
  writeFileSync(
    join(home, "ai-run.mjs"),
    `import { appendFileSync, readFileSync } from "node:fs";
const at = (name) => new URL(name, import.meta.url);
export const findProgram = (name) => name;
export async function runProgram(file, args, input) {
  appendFileSync(at("asked"), JSON.stringify({ file, args, input }) + "\\n");
  if (args[0] === "auth") return { code: 0, stdout: readFileSync(at("login"), "utf8"), stderr: "" };
  return { code: 0, stdout: JSON.stringify({ type: "result", is_error: false, structured_output: JSON.parse(readFileSync(at("answer"), "utf8")) }), stderr: "" };
}`,
  );
  writeFileSync(
    join(home, "keyring.mjs"),
    `import { readFileSync } from "node:fs";
export class Entry {
  constructor(service, name) { this.name = name; }
  getPassword() { return JSON.parse(readFileSync(new URL("vault.json", import.meta.url), "utf8"))[this.name] ?? null; }
}`,
  );
  writeFileSync(
    join(home, "preload.mjs"),
    `import { registerHooks } from "node:module";
const fakes = { "@napi-rs/keyring": "keyring.mjs" };
registerHooks({ resolve: (name, context, next) => (name in fakes ? { url: new URL(fakes[name], import.meta.url).href, shortCircuit: true } : /(?:^|\\/)ai-run(?:\\.ts)?$/.test(name) ? { url: new URL("ai-run.mjs", import.meta.url).href, shortCircuit: true } : next(name, context)) });`,
  );
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true });
});
beforeEach(() => {
  [calls, keys, answer, logStatus, stsReply, login] = [[], [], ANSWER, 200, null, true];
  writeFileSync(join(home, "vault.json"), "{}");
  rmSync(join(home, ".batchman"), { recursive: true, force: true });
  rmSync(join(home, "asked"), { force: true });
  mkdirSync(join(home, ".batchman"));
  mkdirSync(join(home, ".aws", "sso", "cache"), { recursive: true });
  const START = "https://sso.example.com/start";
  writeFileSync(join(home, ".aws", "config"), `[profile sample]\nsso_start_url = ${START}\nsso_region = us-east-1\nsso_account_id = 111111111111\nsso_role_name = Sample\n[profile other]\nsso_start_url = ${START}\nsso_region = us-east-1\nsso_account_id = 222222222222\nsso_role_name = Sample\n`);
  writeFileSync(join(home, ".aws", "sso", "cache", `${createHash("sha1").update(START).digest("hex")}.json`), JSON.stringify({ accessToken: "x", expiresAt: new Date(Date.now() + 3_600_000).toISOString() }));
  writeFileSync(join(home, ".batchman", "ai.json"), JSON.stringify({ choice: { ai: "claude", model: "opus", effort: "low" }, auto: false }));
});
/** AI 프로그램에 넘긴 것. */
const asked = () => (existsSync(join(home, "asked")) ? readFileSync(join(home, "asked"), "utf8").trim().split("\n").map((line): { file: string; args: string[]; input: string } => JSON.parse(line)) : []);

/** 이 PC의 설정과 로그인을 읽지 않도록 환경을 비우고 시작한다. */
function run(args: string[], env: Record<string, string> = {}) {
  writeFileSync(join(home, "answer"), JSON.stringify(answer));
  writeFileSync(join(home, "login"), JSON.stringify({ loggedIn: login }));
  return new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, [`--import=${pathToFileURL(join(home, "preload.mjs"))}`, "scripts/analyze-try.mjs", ...args], {
      env: { NODE_ENV: "test", SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, HOME: home, USERPROFILE: home, ...env },
    });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (out += chunk));
    child.once("close", (code) => done({ code, out }));
  });
}
const READY = () => ({
  AWS_ENDPOINT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  AWS_REGION: "us-east-1",
  BATCH_QA_CLUSTER: "c",
  BATCH_QA_FAMILY: "f",
  BATCH_QA_CONTAINER: "app",
  BATCH_QA_LOG_GROUP: "secret-group",
  BATCH_QA_ACCOUNT: "111111111111",
});
const names = () => calls.map(({ name }) => name);

test.each([
  ["태스크 ID가 없음", []],
  ["태스크 ID의 모양이 틀림", ["a/b"]],
  ["시각이 틀림", [TASK, "--at", "어제"]],
  ["모르는 옵션", [TASK, "--all"]],
  ["모르는 환경", [TASK, "--env", "prd"]],
  ["ID가 둘", [TASK, TASK]],
])("%s: 사용법만 보이고 아무것도 부르지 않는다", async (_, args) => {
  const { code, out } = await run(args, READY());
  expect(code).toBe(1);
  expect(out).toContain("pnpm analyze:try <태스크 ID>");
  expect(calls).toEqual([]);
}, 20_000);

test("설정이 없으면 빠진 이름만 알리고 끝난다", async () => {
  const { code, out } = await run([TASK], { AWS_REGION: "us-east-1" });
  expect(code).toBe(1);
  expect(out).toContain("BATCH_QA_LOG_GROUP");
  expect(out).not.toMatch(/us-east-1|at .*\.ts/);
  expect(calls).toEqual([]);
}, 20_000);

test("AI에 보낸 그대로의 가린 로그와 확인한 답, 모델을 보이고 원문과 비밀 값은 보이지 않는다", async () => {
  const { code, out } = await run([TASK, "--at", "2026-01-02T16:01:00+09:00"], READY());
  expect(out).toContain("실패: payKey=***, doc_no=****, status=500");
  expect(code).toBe(0);
  expect(names()).toEqual(["FilterLogEvents", "GetLogEvents", "GetLogEvents"]);
  expect(calls[0].body).toMatchObject({ startTime: Date.parse("2026-01-02T04:56:00Z"), endTime: Date.parse("2026-01-02T07:06:00Z") });

  expect(asked().map(({ file, args }) => [file, args[0]])).toEqual([["claude", "auth"], ["claude", "-p"]]);
  const sent = asked()[1].input;
  expect(out).toContain(sent.split("\n").slice(1, -1).join("\n"));
  for (const part of [ANSWER.title, "요청이 실패했습니다. (근거 1번 줄)", "이유는 로그에 없습니다.", "요청을 만드는 코드가 문제로 보입니다.", "보는 저장소가 없습니다", "모델: Claude Opus", "걸린 시간"]) expect(out).toContain(part);
  expect(out).not.toMatch(/sample_pay|8812|secret-group|AKIA/);
}, 20_000);

test("저장소를 연결해 뒀으면 보내는 소스, 확인한 점, 수정 프롬프트도 보이고 소스의 비밀 값은 보이지 않는다", async () => {
  const FILE = "src/main/java/com/sample/Client.java";
  answer = { ...ANSWER, unknowns: undefined, confirmed: [{ text: "응답을 보지 않습니다.", refs: [{ file: FILE, line: 2 }] }], prompt: `${FILE}:2를 고쳐 주세요.` };
  writeFileSync(join(home, ".batchman", "repo.json"), JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", kind: "codecommit", region: "us-east-1", name: "sample-app" }));
  const { code, out } = await run([TASK], READY());
  expect(code).toBe(0);
  for (const part of ["저장소: CodeCommit · sample-app", "2> send();", `응답을 보지 않습니다. (${FILE}:2)`, `${FILE}:2를 고쳐 주세요.`, "배치를 실행하지 말고"]) expect(out).toContain(part);
  expect(out).not.toMatch(/hunter2|로그로 확인하지 못한 점|버린 확인한 점/);
  answer = { ...answer, confirmed: [{ text: "password=demo_pass 를 씁니다.", refs: [{ file: FILE, line: 9 }] }] };
  const removed = (await run([TASK], READY())).out;
  expect(removed).toContain("근거 파일이나 줄이 보낸 소스에 없음: 1건 (모델이 준 것 1건)");
  expect(removed).toContain(`- password=*** 를 씁니다. → ${FILE}:9 (보낸 범위 밖의 줄)`);
  answer = { ...answer, confirmed: [] };
  expect((await run([TASK], READY())).out).toContain("모델이 확인한 점을 주지 않음");
}, 20_000);

test("--env로 고른 환경의 설정과 로그 그룹을 쓴다", async () => {
  const missing = await run([TASK, "--env", "live"], READY());
  expect(missing.out).toContain("BATCH_LIVE_LOG_GROUP");
  expect(calls).toEqual([]);
  const { code, out } = await run([TASK, "--env", "live"], { ...READY(), BATCH_LIVE_CLUSTER: "c", BATCH_LIVE_FAMILY: "f", BATCH_LIVE_CONTAINER: "app", BATCH_LIVE_LOG_GROUP: "live-group", BATCH_LIVE_ACCOUNT: "111111111111" });
  expect(code).toBe(0);
  expect(out).toContain("라이브");
  expect(calls[0].body).toMatchObject({ logGroupName: "live-group" });
}, 20_000);

test("시각을 주지 않으면 지난 14일에서 찾는다", async () => {
  await run([TASK], READY());
  const { startTime, endTime } = calls[0].body as { startTime: number; endTime: number };
  expect((endTime - startTime) / 86_400_000).toBeCloseTo(14, 1);
}, 20_000);

test.each([
  ["AI를 고르지 않았으면", () => rmSync(join(home, ".batchman", "ai.json")), "AI를 고르지 않아", 0],
  ["로그인이 풀렸으면", () => void (login = false), "Claude에 구독 계정으로 로그인되어 있지 않습니다. API 키로 로그인한 것은 쓰지 않습니다", 1],
])("%s 가린 로그까지만 보이고 AI에는 보내지 않는다", async (_, change, expected, times) => {
  change();
  const { code, out } = await run([TASK], READY());
  expect(code).toBe(1);
  expect(out).toContain("payKey=***");
  expect(out).toContain(expected);
  expect(asked()).toHaveLength(times);
  expect(JSON.stringify(asked())).not.toContain("payKey");
}, 20_000);

test("답이 보류되면 이유와 걸린 문장, 규칙을 보이고 비밀 값은 가린다", async () => {
  answer = { ...ANSWER, title: "password=demo_pass 로 한 번 더 실행하세요." };
  const { code, out } = await run([TASK], READY());
  expect(code).toBe(1);
  expect(out).toContain("다시 실행하라는 말이 있어 보류");
  expect(out).toMatch(/제목: password=\*\*\* 로 한 번 더 실행하세요\. \(규칙: .+\)/);
  expect(out).not.toContain("demo_pass");
}, 20_000);

test("문장을 뺐으면 나머지를 보이고 뺀 문장과 규칙도 보인다", async () => {
  answer = { ...ANSWER, unknowns: ["이유는 로그에 없습니다. 배치를 재실행하세요."] };
  const { code, out } = await run([TASK], READY());
  expect(code).toBe(0);
  expect(out).toMatch(/확인하지 못한 점: 배치를 재실행하세요\. \(규칙: .+\)/);
  expect(out).toContain("- 이유는 로그에 없습니다.\n");
}, 20_000);

test("AWS가 거절하면 오류 원문 없이 이유를 알린다", async () => {
  logStatus = 400;
  const { code, out } = await run([TASK], READY());
  expect(code).toBe(1);
  expect(out).toContain("AccessDeniedException");
  expect(out).not.toMatch(/arn:|123456789012/);
  expect(names()).toEqual(["FilterLogEvents"]);
}, 20_000);

test("정한 계정과 다르면 로그를 읽지 않고, 계정 번호는 찍지 않는다", async () => {
  const { code, out } = await run([TASK], { ...READY(), BATCH_QA_ACCOUNT: "222222222222" });
  expect(code).toBe(1);
  expect(out).toContain("다른 AWS 계정");
  expect(out).not.toMatch(/\d{12}(?!\d|[a-f])/);
  expect(names()).not.toContain("FilterLogEvents");
  expect((await run([TASK], { ...READY(), BATCH_QA_ACCOUNT: "111111111111" })).code).toBe(0);
}, 20_000);

const refused = (code: string) => `<ErrorResponse><Error><Code>${code}</Code><Message>arn:aws:iam::111111111111:user/x</Message></Error></ErrorResponse>`;
test.each([
  ["만료", [403, refused("ExpiredToken")], "로그인이 없거나 풀렸습니다"],
  ["리전 비활성", [403, refused("RegionDisabledException")], "계정을 확인하지 못했습니다"],
  ["신원이 없는 200", [200, "<html><body>점검 중</body></html>"], "계정을 확인하지 못했습니다"],
] as const)("계정을 정했는데 확인하지 못하면 로그를 읽지 않고 멈춘다: %s", async (_, reply, expected) => {
  stsReply = [...reply];
  const { code, out } = await run([TASK], { ...READY(), BATCH_QA_ACCOUNT: "111111111111" });
  expect(code).toBe(1);
  expect(out).toContain(expected);
  expect(out).not.toMatch(/1{12}|arn:/);
  expect(names()).toEqual([]);
}, 30_000);

test("맞는 프로필이 없으면 다른 프로필로 읽지 않고 멈춘다", async () => {
  const { code, out } = await run([TASK], { ...READY(), BATCH_QA_ACCOUNT: "333333333333" });
  expect(code).toBe(1);
  expect(out).toContain("맞는 SSO 프로필");
  expect(out).toContain("Key로 로그인");
  expect(names()).toEqual([]);
}, 20_000);

test("맞는 프로필이 여러 개면 고른 것으로 읽고, 고른 적이 없으면 멈춘다", async () => {
  const config = join(home, ".aws", "config");
  writeFileSync(config, readFileSync(config, "utf8").replaceAll("222222222222", "111111111111"));
  const { code, out } = await run([TASK], READY());
  expect(code).toBe(1);
  expect(out).toContain("여러 개입니다");
  expect(names()).toEqual([]);
  writeFileSync(join(home, ".batchman", "aws-login.json"), JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", method: "sso", profiles: ["other"] }));
  const picked = await run([TASK], READY());
  expect(picked.out).not.toContain("여러 개입니다");
  expect(picked.code).toBe(0);
  expect(names()).toContain("GetLogEvents");
}, 20_000);

test("그 계정의 로그인을 쓴다: Key로 로그인했으면 로그도 코드도 그 키로 읽고, 끊었으면 SSO 프로필이 있어도 멈춘다", async () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  const QA = { id: ID, method: "key", last4: "QAQA" };
  const pick = (accounts: object) => writeFileSync(join(home, ".batchman", "aws-login.json"), JSON.stringify({ id: ID, accounts }));
  const env = { ...READY(), CODE_REPO: "arn:aws:codecommit:us-east-1:111111111111:sample-app" };
  const saved = (accessKeyId: string) => JSON.stringify({ id: ID, accessKeyId, secretAccessKey: "x" });
  writeFileSync(join(home, "vault.json"), JSON.stringify({ "aws-key-111111111111": saved("AKIAEXAMPLEEXAMPQAQA"), "aws-key-222222222222": saved("AKIAEXAMPLEEXAMPLIVE") }));
  pick({ 111111111111: QA, 222222222222: { ...QA, last4: "LIVE" } });
  const { out } = await run([TASK], env);
  expect(new Set(keys)).toEqual(new Set(["AKIAEXAMPLEEXAMPQAQA"]));
  expect(names()).toContain("GetFolder");
  expect(out).not.toMatch(/\d{12}(?!\d|[a-f])|AKIA/);

  calls = [];
  pick({ 111111111111: { method: "none" }, 222222222222: { ...QA, last4: "LIVE" } });
  const off = await run([TASK], env);
  expect([off.code, names()]).toEqual([1, []]);
  expect(off.out).toContain("이 환경의 AWS 연결을 끊어 두었습니다");
}, 30_000);

test("CODE_REPO만 있어도 코드를 보고, 앱에서 코드 보기를 껐으면 보지 않는다", async () => {
  const env = { ...READY(), CODE_REPO: "arn:aws:codecommit:us-east-1:111111111111:sample-app" };
  expect((await run([TASK], env)).out).toContain("저장소: CodeCommit · sample-app");
  writeFileSync(join(home, ".batchman", "code.json"), '{"on":false}');
  calls = [];
  expect((await run([TASK], env)).out).toContain("보는 저장소가 없습니다");
  expect(names()).not.toContain("GetFolder");
}, 30_000);

test("계정 번호를 틀리게 적었으면 변수 이름만 알리고 멈춘다", async () => {
  const { code, out } = await run([TASK], { ...READY(), BATCH_QA_ACCOUNT: "1234-" });
  expect(code).toBe(1);
  expect(out).toContain("BATCH_QA_ACCOUNT");
  expect(out).not.toContain("1234-");
  expect(names()).toEqual([]);
}, 20_000);

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AiChoice, AiId } from "./ai-models";
import { askAi, checkAi } from "./ai-programs";

// 설치된 프로그램 대신 Node로 가짜 프로그램을 띄운다. 띄우고 끝내는 것은 실제 코드다.
const fake = vi.hoisted(() => ({ file: "", missing: false, looked: [] as string[] }));
vi.mock("./ai-run", async (original) => {
  const real = await original<typeof import("./ai-run")>();
  return {
    findProgram: (name: string) => (fake.looked.push(name), fake.missing ? null : name),
    runProgram: (name: string, args: string[], ...rest: [string, Parameters<typeof real.runProgram>[3]]) => real.runProgram(process.execPath, [fake.file, name, ...args], ...rest),
  };
});

let folder: string;
type Call = { name: string; args: string[]; input: string; env: Record<string, string>; cwd: string; files: Record<string, string>; read: Record<string, string> };
/** 가짜 프로그램이 받은 것. 정리하느라 부른 것도 들어 있다. */
const calls = () => (existsSync(join(folder, "calls")) ? readFileSync(join(folder, "calls"), "utf8").trim().split("\n").map((line): Call => JSON.parse(line)) : []);
/** `behavior`는 표준 입력을 다 읽은 뒤에 도는 코드. `say`는 JSON 한 줄을 내보낸다. */
function program(behavior: string) {
  writeFileSync(
    fake.file,
    `const fs = require("node:fs"), path = require("node:path");
const [name, ...args] = process.argv.slice(2);
const say = (...all) => all.forEach((one) => console.log(JSON.stringify(one)));
const walk = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => [path.relative(dir, path.join(one.parentPath, one.name)).replaceAll("\\\\", "/"), fs.readFileSync(path.join(one.parentPath, one.name), "utf8")]));
const record = (input) => fs.appendFileSync(path.join(__dirname, "calls"), JSON.stringify({ name, args, input, env: process.env, cwd: process.cwd(), files: walk(process.cwd()), read: walk(path.dirname(process.cwd())) }) + "\\n");
let input = "";
process.stdin.setEncoding("utf8").on("data", (d) => (input += d)).on("end", () => { record(input); ${behavior} });`,
  );
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "batchman-ai-programs-"));
  Object.assign(fake, { file: join(folder, "fake.cjs"), missing: false, looked: [] });
  vi.stubEnv("HOME", join(folder, "home"));
  vi.stubEnv("USERPROFILE", join(folder, "home"));
  vi.stubEnv("TEMP", folder);
  vi.stubEnv("TMPDIR", folder);
  vi.stubEnv("TMP", folder);
  for (const name of ["AWS_ACCESS_KEY_ID", "AWS_PROFILE", "SUPABASE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "NODE_OPTIONS_SAMPLE"]) vi.stubEnv(name, "sample-secret");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, maxRetries: 10, retryDelay: 100 });
});

const never = new AbortController().signal;
const CHOICE: Record<AiId, AiChoice> = {
  claude: { ai: "claude", model: "opus", effort: "medium" },
  gpt: { ai: "gpt", model: "gpt-6-luna", effort: "high" },
  gemini: { ai: "gemini", model: "gemini-4-neon", effort: "low" },
  grok: { ai: "grok", model: "grok-4.7", effort: null },
};
const LOG = "<log-1>\n가린 로그 & 표시\n</log-1>";
const ask = (ai: AiId, signal = never, before = () => {}) => askAi(CHOICE[ai], "규칙 글", { type: "object", title: "형식" }, LOG, signal, before);
const after = (args: string[], name: string) => args[args.indexOf(name) + 1];

const GOOD = {
  claude: `say({ type: "system", subtype: "init" }, { type: "result", subtype: "success", is_error: false, result: "글", structured_output: { a: 1 } });`,
  gpt: `say({ type: "thread.started" }, { type: "item.completed", item: { type: "error", message: "Code Mode is unavailable" } }, { type: "item.completed", item: { type: "agent_message", text: '{"a":1}' } }, { type: "turn.completed" });`,
  gemini: `if (args[0] !== "conversations") say({ event: "init", conversation_id: "0f42bfb7-37f6-4835-96d8-3121f8bdbe78" }, { event: "result", result: { status: "SUCCESS", response: '{"a":1}\\n' } });`,
  grok: `if (args[0] !== "sessions") console.log(JSON.stringify({ type: "result", text: '{"a":1}', stopReason: "end_turn", modelUsage: { "grok-4.7": {} } }, null, 2));`,
};
test.each(["claude", "gpt", "gemini", "grok"] as const)("%s: 로그는 표준 입력에만 넣고, 빈 폴더에서, 허용한 환경 변수만 넘겨 실행한 뒤 폴더를 지운다", async (ai) => {
  program(GOOD[ai]);
  expect(JSON.parse(await ask(ai))).toEqual({ a: 1 });
  const [{ args, input, env, cwd, files, read }] = calls();
  expect(input).toContain("가린 로그 & 표시");
  expect(JSON.stringify([args, read])).not.toContain("가린 로그");
  expect(JSON.stringify([args, read, input])).toContain("규칙 글");
  expect(Object.keys(files)).toEqual(ai === "gemini" ? [".agents/agents/answer-only.md"] : []);
  expect(JSON.stringify(env)).not.toContain("sample-secret");
  expect(Object.keys(env).map((name) => name.toUpperCase()).filter((name) => /AWS|SUPABASE|KEY|TOKEN|SECRET/.test(name))).toEqual([]);
  expect(existsSync(cwd)).toBe(false);
  expect(readdirSync(folder).sort()).toEqual(["calls", "fake.cjs"]);
  expect(args.filter((one) => /dangerously|always-approve|yolo|bypass/.test(one))).toEqual([]);
  expect(fake.looked).toEqual([{ claude: "claude", gpt: "codex", gemini: "agy", grok: "grok" }[ai]]);
});

test("Claude: 시험에서 확인한 옵션으로 도구를 모두 끈다", async () => {
  program(GOOD.claude);
  await ask("claude");
  const [{ args, env }] = calls();
  expect([after(args, "--tools"), after(args, "--model"), after(args, "--effort"), after(args, "--system-prompt")]).toEqual(["", "opus", "medium", "규칙 글"]);
  expect(JSON.parse(after(args, "--json-schema"))).toMatchObject({ title: "형식" });
  for (const one of ["--restricted", "--safe-mode", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) expect(args).toContain(one);
  expect(env.DISABLE_AUTOUPDATER).toBe("1");
});

test("Codex: 실행기를 끄고, 파일 읽기를 막은 프로필을 쓴다", async () => {
  program(GOOD.gpt);
  await ask("gpt");
  const [{ args, read }] = calls();
  const disabled = args.filter((_, i) => args[i - 1] === "--disable");
  for (const one of ["code_mode_host", "shell_tool", "unified_exec", "hooks", "plugins", "apps"]) expect(disabled).toContain(one);
  // `--sandbox`를 함께 주면 프로필보다 앞서 파일을 다시 읽을 수 있다.
  expect(args).not.toContain("--sandbox");
  for (const one of ['default_permissions="locked"', 'permissions.locked={filesystem={":root"="deny"},network={enabled=false}}', 'web_search="disabled"', "agents.enabled=false", 'model_reasoning_effort="high"']) expect(args).toContain(one);
  expect(after(args, "-m")).toBe("gpt-6-luna");
  for (const one of ["--ephemeral", "--ignore-user-config"]) expect(args).toContain(one);
  expect(Object.values(read)).toContain("규칙 글");
});

test("Antigravity: 도구가 빈 에이전트에 형식까지 적고, 끝나면 자기 대화 기록만 지운다", async () => {
  program(GOOD.gemini);
  // `conversations clean`은 여기에 적힌 전체 글을 지우지 않는다.
  const brain = join(folder, "home", ".gemini", "antigravity-cli", "brain");
  for (const id of ["0f42bfb7-37f6-4835-96d8-3121f8bdbe78", "other"]) {
    mkdirSync(join(brain, id), { recursive: true });
    writeFileSync(join(brain, id, "transcript.jsonl"), "");
  }
  await ask("gemini");
  expect(readdirSync(brain)).toEqual(["other"]);
  const [first, second, ...rest] = calls();
  expect([after(first.args, "--model"), after(first.args, "--agent")]).toEqual(["gemini-4-neon-low", "answer-only"]);
  const agent = first.files[".agents/agents/answer-only.md"];
  expect(agent).toMatch(/tools: \[\]\nexcludeDefaultComponents: true/);
  expect(agent).toContain('"title":"형식"');
  expect(first.args).not.toContain("--json-schema");
  expect(JSON.parse(after(first.args, "--settings")).permissions.deny).toEqual(expect.arrayContaining(["read_file(*)", "command(*)", "mcp(*)"]));
  expect(JSON.parse(first.input)).toEqual({ event: "user", message: { content: LOG } });
  expect(second.args).toEqual(["conversations", "clean", "--yes", "0f42bfb7-37f6-4835-96d8-3121f8bdbe78"]);
  expect(rest).toEqual([]);
  // 실행 로그도 끝나면 지우는 폴더에 쓴다.
  expect(join(after(first.args, "--log-file"), "..")).toBe(join(first.cwd, ".."));
});

test("Antigravity: 실패해도 대화 기록을 지우고, 모양이 이상한 ID는 넘기지 않는다", async () => {
  program(`if (args[0] !== "conversations") { say({ event: "init", conversation_id: "0f42bfb7-37f6-4835-96d8-3121f8bdbe78" }); process.exitCode = 1; }`);
  await expect(ask("gemini")).rejects.toMatchObject({ reason: "ai" });
  expect(calls().map(({ args }) => args[0])).toEqual(["--input-format", "conversations"]);
  rmSync(join(folder, "calls"));
  program(`say({ event: "init", conversation_id: "--all" }, { event: "result", result: { status: "SUCCESS", response: "x" } });`);
  await ask("gemini");
  expect(calls()).toHaveLength(1);
});

test("Antigravity: 대화를 지우는 명령이 실패로 끝나면 알리고, 남은 폴더는 그래도 지운다", async () => {
  const id = "0f42bfb7-37f6-4835-96d8-3121f8bdbe78";
  const brain = join(folder, "home", ".gemini", "antigravity-cli", "brain", id);
  mkdirSync(brain, { recursive: true });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  program(`if (args[0] === "conversations") { process.stderr.write("원문"); process.exitCode = 1; } else { ${GOOD.gemini} }`);
  expect(JSON.parse(await ask("gemini"))).toEqual({ a: 1 });
  expect(logged.mock.calls).toEqual([["AI 대화 기록을 지우지 못함", "gemini"]]);
  expect(existsSync(brain)).toBe(false);
  logged.mockRestore();
});

test("Antigravity: 첫 줄을 내보낸 뒤 오래 걸려도 끝까지 기다린다", async () => {
  program(`if (args[0] !== "conversations") { say({ event: "init" }); setTimeout(() => say({ event: "result", result: { status: "SUCCESS", response: "늦은 답" } }), 3000); }`);
  expect(await ask("gemini")).toBe("늦은 답");
}, 15_000);

test("Grok: 도구를 모두 빼는 옵션과 빈 사용자 폴더로 부르고, 끝나면 이번 대화의 기록만 지운다", async () => {
  // `sessions delete`는 보낸 글이 적힌 이 폴더를 남긴다. 가짜 프로그램이 받은 GROK_HOME 아래에 만든다.
  program(`const home = path.join(process.env.GROK_HOME, "sessions");
if (args[0] !== "sessions") for (const one of [encodeURIComponent(process.cwd()), "other"]) { fs.mkdirSync(path.join(home, one), { recursive: true }); fs.writeFileSync(path.join(home, one, "prompt_history.jsonl"), input); }
${GOOD.grok}`);
  await ask("grok");
  const [first, second, ...rest] = calls();
  const home = join(folder, "home", ".grok");
  expect(first.input).toMatch(/^규칙 글[\s\S]*"title":"형식"[\s\S]*가린 로그/);
  // 하나만 허용하고 그것까지 빼야 도구가 0개가 된다. 비워 두면 모두 남는다.
  expect([after(first.args, "--tools"), after(first.args, "--disallowed-tools").split(",")[0], after(first.args, "-m"), after(first.args, "-p")]).toEqual(["todo_write", "todo_write", "grok-4.7", "-"]);
  expect(first.args).not.toContain("--sandbox");
  expect(first.env.GROK_HOME).toBe(home);
  expect(first.env.USERPROFILE).toBe(join(first.cwd, "..", "home"));
  expect(first.env.HOME).toBe(first.env.USERPROFILE);
  expect(first.env.GROK_CLAUDE_HOOKS_ENABLED).toBe("0");
  expect(second.args).toEqual(["sessions", "delete", after(first.args, "-s")]);
  expect(second.env.GROK_HOME).toBe(home);
  expect(rest).toEqual([]);
  expect(readdirSync(join(home, "sessions"))).toEqual(["other"]);
});

test("Grok: 임시 폴더의 경로가 짧은 이름이나 링크여도 실제 경로로 적힌 기록을 지운다", async () => {
  // Windows의 TEMP는 `NAME~1`처럼 짧은 이름일 수 있고, Grok은 실제 경로로 폴더를 만든다.
  mkdirSync(join(folder, "real"));
  symlinkSync(join(folder, "real"), join(folder, "link"), "junction");
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, join(folder, "link"));
  program(`if (args[0] !== "sessions") fs.mkdirSync(path.join(process.env.GROK_HOME, "sessions", encodeURIComponent(fs.realpathSync.native(process.cwd()))), { recursive: true });
${GOOD.grok}`);
  await ask("grok");
  expect(readdirSync(join(folder, "home", ".grok", "sessions"))).toEqual([]);
});

test("Grok: GROK_HOME을 따로 쓰면 그것을 쓰고, 도중에 멈춰도 기록을 지운다", async () => {
  vi.stubEnv("GROK_HOME", join(folder, "mine"));
  const made = join(folder, "mine", "sessions");
  program(`if (args[0] !== "sessions") { fs.mkdirSync(path.join(process.env.GROK_HOME, "sessions", encodeURIComponent(process.cwd())), { recursive: true }); setInterval(() => {}, 1000); }`);
  const cancel = new AbortController();
  const failed = expect(ask("grok", cancel.signal)).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(readdirSync(made)).toHaveLength(1), 5_000);
  cancel.abort();
  await failed;
  expect(calls().map(({ args }) => args[0] === "sessions")).toEqual([false, true]);
  expect(readdirSync(made)).toEqual([]);
}, 15_000);

const LIMIT = "You've hit your session limit · resets 3:45pm";
test.each<[string, AiId, string, string]>([
  ["0으로 끝나도 오류인 답", "claude", `say({ type: "result", subtype: "success", is_error: true, result: "API Error" });`, "ai"],
  ["로그인 풀림", "claude", `say({ type: "assistant", error: "authentication_failed", message: { content: [] } }, { type: "result", subtype: "success", is_error: true, result: "Not logged in" }); process.exitCode = 1;`, "key"],
  ["한도 초과", "claude", `say({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } }, { type: "result", subtype: "success", is_error: true, result: ${JSON.stringify(LIMIT)} }); process.exitCode = 1;`, "credit"],
  ["한도 문구만 있음", "claude", `say({ type: "result", is_error: true, result: ${JSON.stringify(LIMIT)} });`, "credit"],
  ["잠깐의 요청 제한은 한도가 아님", "claude", `say({ type: "assistant", error: "rate_limit", message: { content: [] } }, { type: "result", is_error: true, result: "Request rejected (429)" });`, "ai"],
  ["글을 거절", "claude", `say({ type: "result", is_error: false, stop_reason: "refusal", result: "" });`, "refused"],
  ["결과가 없음", "claude", ``, "ai"],
  ["로그인 풀림", "gpt", `process.stderr.write("Error: Not logged in. Run codex login"); process.exitCode = 1;`, "key"],
  ["한도 초과", "gpt", `say({ type: "turn.failed", error: { message: "You've hit your usage limit." } }); process.exitCode = 1;`, "credit"],
  ["답을 쓰다가 실패", "gpt", `say({ type: "item.completed", item: { type: "agent_message", text: "{}" } }, { type: "turn.failed", error: { message: "stream closed" } });`, "ai"],
  ["로그인 풀림", "gemini", `if (args[0] !== "conversations") { process.stderr.write("Error: authentication required."); say({ event: "result", result: { status: "ERROR", error: "authentication failed or timed out" } }); process.exitCode = 1; }`, "key"],
  ["한도 초과", "gemini", `say({ event: "result", result: { status: "ERROR", error: "You have exhausted your quota on this model." } }); process.exitCode = 3;`, "credit"],
  ["로그인 풀림", "grok", `say({ type: "error", message: "Not signed in. Run grok login" }); process.exitCode = 1;`, "key"],
  ["한도 초과", "grok", `say({ type: "error", message: "You've hit the credit limit for your plan" }); process.exitCode = 1;`, "credit"],
  ["쓰기로 한 금액을 다 씀", "grok", `say({ type: "error", message: "You've hit your spending cap" }); process.exitCode = 1;`, "credit"],
  ["글을 거절", "grok", `say({ type: "result", text: "", stopReason: "refusal" });`, "refused"],
  ["답을 마치지 못함", "grok", `say({ type: "result", text: "{}", stopReason: "max_tokens" });`, "ai"],
  ["다른 모델이 답함", "grok", `say({ type: "result", text: "{}", stopReason: "end_turn", modelUsage: { other: {} } });`, "ai"],
  ["안전 필터", "gemini", `say({ event: "result", result: { status: "ERROR", error: "A response attempt was blocked by content safety filters" } }); process.exitCode = 3;`, "refused"],
])("%s(%s)이면 이유만 남긴다", async (_, ai, behavior, reason) => {
  program(behavior);
  await expect(ask(ai)).rejects.toMatchObject({ reason, message: reason, rejected: reason === "key" || reason === "credit" ? reason : null });
}, 15_000);

test("답에 적힌 글로는 로그인이나 한도 문제라고 보지 않는다", async () => {
  program(`say({ type: "result", is_error: false, result: "Not logged in. usage limit" });`);
  expect(await ask("claude")).toBe("Not logged in. usage limit");
});

const MESSAGE = `{ type: "item.completed", item: { type: "agent_message", text: "{}" } }`;
test.each([
  ["답 뒤에 오류만 있음", `say(${MESSAGE}, { type: "error", message: "Not logged in" });`, "key"],
  ["끝났다는 말이 없음", `say(${MESSAGE});`, "ai"],
  ["끝난 뒤에 오류", `say(${MESSAGE}, { type: "turn.completed" }, { type: "error", message: "stream closed" });`, "ai"],
])("Codex: 0으로 끝나도 답을 마쳤다고 하지 않았으면 실패다: %s", async (_, behavior, reason) => {
  program(behavior);
  await expect(ask("gpt")).rejects.toMatchObject({ reason });
});

test("Codex: 잠깐의 오류 뒤에 답을 마쳤으면 쓴다", async () => {
  program(`say({ type: "error", message: "Reconnecting... 1/5" }, ${MESSAGE}, { type: "turn.completed" });`);
  expect(await ask("gpt")).toBe("{}");
});

test("준비를 마치고 띄우기 직전에 한 번 묻고, 안 된다고 하면 띄우지 않는다", async () => {
  program(GOOD.gpt);
  const before = vi.fn(() => void expect(readdirSync(folder).some((one) => existsSync(join(folder, one, "schema.json")))).toBe(true));
  await ask("gpt", never, before);
  expect([before.mock.calls.length, calls().length]).toEqual([1, 1]);
  const no = new Error("안 됨");
  await expect(ask("gpt", never, () => { throw no; })).rejects.toBe(no);
  expect(calls()).toHaveLength(1);
  expect(readdirSync(folder).sort()).toEqual(["calls", "fake.cjs"]);
});

test("큰 출력이면 끝내고 실패로 본다", async () => {
  program(`setInterval(() => process.stdout.write("x".repeat(100000)), 1);`);
  await expect(ask("claude")).rejects.toMatchObject({ reason: "ai" });
  expect(readdirSync(folder).sort()).toEqual(["calls", "fake.cjs"]);
});

test("취소하면 멈추고 폴더를 지운다", async () => {
  program(`setInterval(() => {}, 1000);`);
  const cancel = new AbortController();
  const failed = expect(ask("gpt", cancel.signal)).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(calls()).toHaveLength(1), 5_000);
  cancel.abort();
  await failed;
  expect(readdirSync(folder).sort()).toEqual(["calls", "fake.cjs"]);
}, 15_000);

test("설치돼 있지 않으면 아무것도 실행하지 않는다", async () => {
  program("");
  fake.missing = true;
  await expect(ask("claude")).rejects.toMatchObject({ reason: "key" });
  expect(await checkAi("claude", never)).toBe("install");
  expect(calls()).toEqual([]);
});

test.each<[AiId, string, string]>([
  ["claude", `console.log(JSON.stringify({ loggedIn: true, email: "user@example.com" }, null, 2));`, "ok"],
  ["claude", `console.log(JSON.stringify({ loggedIn: false }, null, 2)); process.exitCode = 1;`, "login"],
  ["claude", `console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }, null, 2));`, "ok"],
  // 사용한 만큼 요금이 나가는 로그인은 쓰지 않는다.
  ...["api_key", "api_key_helper", "third_party"].map((method): [AiId, string, string] => ["claude", `console.log(JSON.stringify({ loggedIn: true, authMethod: "${method}" }, null, 2));`, "login"]),
  ["claude", `process.exitCode = 1;`, "unknown"],
  ["gpt", `console.log("Logged in using ChatGPT");`, "ok"],
  ["gpt", `console.error("WARNING: API key configured elsewhere"); console.error("Logged in using ChatGPT");`, "ok"],
  ["gpt", `console.log("API key configured - sk-fake-***00000\\nAuthentication is checked when you send a request.");`, "login"],
  ["gpt", `console.error("Logged in using an API key - sk-fake-***00000");`, "login"],
  ["gpt", `console.log("Logged in using Amazon Bedrock API key");`, "login"],
  ["gpt", `console.log("Logged in using access token");`, "ok"],
  ["gpt", `console.error("Not logged in"); process.exitCode = 1;`, "login"],
  ["gpt", `console.error("config error"); process.exitCode = 1;`, "unknown"],
  ["gemini", `console.log("gemini-4-neon-low");`, "ok"],
  ["gemini", `console.error("Error: Please sign in to view available models."); process.exitCode = 1;`, "login"],
  ["gemini", `console.error("dial tcp: no such host"); process.exitCode = 1;`, "unknown"],
  ["grok", `console.log("You are logged in with example.com.\\n\\nDefault model: grok-4.7\\n\\nAvailable models:\\n  * grok-4.7 (default)");`, "ok"],
  ["grok", `console.log("You are not authenticated.\\n\\nDefault model: default\\n\\nAvailable models:\\n  * default (default)");`, "login"],
  ["grok", `console.log("You are using XAI_API_KEY.\\n\\nDefault model: grok-4.7\\n\\nAvailable models:\\n  * grok-4.7 (default)");`, "login"],
  // 없는 모델을 부르면 다른 모델이 조용히 답한다.
  ["grok", `console.log("You are logged in with example.com.\\n\\nDefault model: grok-4.70\\n\\nAvailable models:\\n  * grok-4.70 (default)");`, "unknown"],
  ["grok", `console.log("알 수 없는 출력");`, "unknown"],
])("%s: 로그를 보내지 않고 설치와 로그인을 확인한다 (%#)", async (ai, behavior, state) => {
  program(behavior);
  expect(await checkAi(ai, never)).toBe(state);
  for (const { input } of calls()) expect(input).not.toContain("로그");
}, 15_000);

test("확인하다 멈추면 모른다고 한다", async () => {
  program(`setInterval(() => {}, 1000);`);
  expect(await checkAi("gpt", AbortSignal.timeout(500))).toBe("unknown");
}, 15_000);

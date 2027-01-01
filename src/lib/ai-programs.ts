import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { AiChoice, AiId } from "./ai-models";
import { findProgram, runProgram } from "./ai-run";
import { DiagnoseError } from "./diagnose-error";

/** 한 번 묻는 데 기다리는 시간. */
const ASK_TIMEOUT = 150_000;
const CHECK_TIMEOUT = 20_000;
/** 끝난 뒤 대화 기록을 지우는 데 기다리는 시간. */
const CLEAN_TIMEOUT = 15_000;

/**
 * 프로그램에 넘기는 환경 변수. 실행과 로그인에 필요한 이름만 적는다.
 * AWS와 Supabase의 값, 각 회사의 API 키는 넘기지 않는다. 키가 있으면 구독이 아니라 키로 과금된다.
 */
const PASSED = ["SystemRoot", "USERPROFILE", "HOME", "USER", "PATH", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR"];
const envOf = (home: string | null, more: Record<string, string> = {}) => ({
  ...Object.fromEntries([...PASSED, ...(home ? [home] : [])].flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : []))),
  ...more,
});

type Event = Record<string, unknown> & { type?: string; event?: string };
type Output = Awaited<ReturnType<typeof runProgram>>;
/** 줄마다 JSON이 하나인 출력. JSON이 아닌 줄은 버린다. */
const eventsOf = (stdout: string) =>
  stdout.split("\n").flatMap((line): Event[] => {
    try {
      const value = JSON.parse(line);
      return value && typeof value === "object" ? [value] : [];
    } catch {
      return [];
    }
  });

const LIMIT = /usage limit|hit your .{0,30}limit|hit the (?:credit|rate) limit|hit your spending cap|exhausted your quota|RESOURCE_EXHAUSTED|out of credits/i;
const LOGIN = /not (?:logged|signed) in|(?:sign|log) ?in (?:again|to)|please (?:sign|log) ?in|authentication (?:required|failed)|unauthorized/i;
const SAFETY = /safety filter|content policy|usage policy/i;
/** 프로그램이 준 오류 글을 이유로 바꾼다. 모델이 쓴 답은 넣지 않는다. 원문은 여기서 버린다. */
const failureOf = (text: string) => new DiagnoseError(LIMIT.test(text) ? "credit" : SAFETY.test(text) ? "refused" : LOGIN.test(text) ? "key" : "ai");

/** 형식을 옵션으로 받지 않는 프로그램에는 규칙 글에 적는다. 받은 답은 어차피 `readAnswer()`가 다시 확인한다. */
const withSchema = (rules: string, schema: object) =>
  `${rules}\n\n답은 다음 JSON Schema를 지키는 JSON 하나만 쓴다. 다른 글이나 코드 블록 표시를 붙이지 않는다.\n${JSON.stringify(schema)}`;

type Request = { choice: AiChoice; rules: string; schema: object; input: string };
type Plan = {
  args: string[];
  input: string;
  watch?: (line: string) => void;
  /** 답의 글. 실패했으면 던진다. */
  read: (output: Output) => string;
  /** 이 프로그램이 저장한 대화를 지우는 인자와, 그래도 남는 폴더. 저장하지 않았으면 null. */
  clean?: () => { args: string[]; left?: string } | null;
};
type Program = {
  find: () => string | null;
  /** `home`은 이번 실행의 빈 폴더. */
  env: (home: string) => Record<string, string>;
  /** 한 번 묻는 데 기다리는 시간. 없으면 `ASK_TIMEOUT`. */
  timeout?: number;
  /** `folder`에는 규칙과 형식처럼 비밀이 아닌 것만 쓴다. `cwd`는 그 안의 빈 폴더다. */
  plan: (request: Request, folder: string, cwd: string) => Plan | Promise<Plan>;
  /** 로그를 보내지 않고 로그인을 확인한다. 쓴 만큼 요금이 나가는 로그인(API 키, 클라우드)이 확인되면 `login`이다. 구독만 쓴다. */
  check: { args: string[]; read: (output: Output) => "ok" | "login" | "unknown" };
};

const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);
const appData = (...path: string[]) => (process.env.APPDATA ? [join(process.env.APPDATA, ...path)] : []);

const CLAUDE_PACKAGE = "node_modules/@anthropic-ai/claude-code/bin/claude.exe";
const claude: Program = {
  find: () => findProgram("claude", [join(homedir(), ".local", "bin", exe("claude")), ...appData("npm", CLAUDE_PACKAGE)], [CLAUDE_PACKAGE]),
  env: () => envOf("CLAUDE_CONFIG_DIR", { DISABLE_AUTOUPDATER: "1" }),
  plan: ({ choice, rules, schema, input }) => ({
    args: [
      ...["-p", "--output-format", "stream-json", "--verbose", "--model", choice.model, ...(choice.effort ? ["--effort", choice.effort] : [])],
      // 도구, MCP, 훅, 플러그인, 지침 파일, 스킬을 모두 끈다.
      ...["--tools", "", "--disallowedTools", "mcp__*", "--strict-mcp-config", "--restricted", "--safe-mode", "--disable-slash-commands", "--no-chrome"],
      ...["--permission-mode", "dontAsk", "--permission-prompts", "none", "--no-session-persistence"],
      ...["--system-prompt", rules, "--json-schema", JSON.stringify(schema)],
    ],
    input,
    read({ code, stdout }) {
      const events = eventsOf(stdout);
      const result = events.findLast(({ type }) => type === "result");
      // 0으로 끝나고 `subtype`이 `success`여도 오류일 수 있다.
      if (code === 0 && result?.is_error === false) {
        if (result.stop_reason === "refusal") throw new DiagnoseError("refused");
        return result.structured_output ? JSON.stringify(result.structured_output) : String(result.result ?? "");
      }
      const kinds = events.map(({ error }) => error);
      const rejected = events.some(({ rate_limit_info }) => (rate_limit_info as { status?: string } | undefined)?.status === "rejected");
      if (rejected || kinds.includes("billing_error")) throw new DiagnoseError("credit");
      if (["authentication_failed", "oauth_org_not_allowed", "account_on_hold"].some((kind) => kinds.includes(kind))) throw new DiagnoseError("key");
      throw failureOf(String(result?.result ?? ""));
    },
  }),
  check: {
    args: ["auth", "status"],
    read({ stdout }) {
      const state = stdout.match(/"loggedIn":\s*(true|false)/)?.[1];
      const method = stdout.match(/"authMethod":\s*"([^"]*)"/)?.[1] ?? "claude.ai"; // 적지 않는 버전도 있다.
      return state === "true" && method === "claude.ai" ? "ok" : state ? "login" : "unknown";
    },
  },
};

/** npm의 `codex.cmd`는 셸이 있어야 돌아, 꾸러미 안의 실제 실행 파일을 쓴다. */
const CODEX_PACKAGES = [
  ["win32-x64", "x86_64-pc-windows-msvc"],
  ["win32-arm64", "aarch64-pc-windows-msvc"],
].flatMap(([name, target]) => ["node_modules/@openai/codex/node_modules", "node_modules"].map((root) => `${root}/@openai/codex-${name}/vendor/${target}/bin/codex.exe`));
/** `codex features list`에 있는 이름. `code_mode_host`를 꺼야 모든 도구가 거치는 `exec`가 막힌다. `shell_tool`만 끄면 파일을 고치는 도구가 남는다. */
const CODEX_OFF = [
  ...["code_mode_host", "shell_tool", "unified_exec", "unified_exec_tty", "shell_snapshot", "view_image", "image_generation", "sleep_tool", "goals", "multi_agent", "memories"],
  ...["apps", "plugins", "remote_plugin", "plugin_sharing", "hooks", "tool_suggest", "skill_mcp_dependency_install", "workspace_dependencies", "auth_elicitation", "tool_call_mcp_elicitation"],
  ...["browser_use", "browser_use_external", "browser_use_full_cdp_access", "in_app_browser", "in_app_local_automation", "computer_use", "guardian_approval", "daemon_auto_start"],
];
const codex: Program = {
  find: () => findProgram("codex", CODEX_PACKAGES.flatMap((path) => appData("npm", path)), CODEX_PACKAGES),
  env: () => envOf("CODEX_HOME"),
  async plan({ choice, rules, schema, input }, folder, cwd) {
    const [rulesFile, schemaFile] = [join(folder, "rules.md"), join(folder, "schema.json")];
    await Promise.all([writeFile(rulesFile, rules), writeFile(schemaFile, JSON.stringify(schema))]);
    const config = [
      ...(choice.effort ? [`model_reasoning_effort="${choice.effort}"`] : []),
      ...['web_search="disabled"', 'approval_policy="never"', "agents.enabled=false", "project_doc_max_bytes=0", "skills.include_instructions=false", "skills.bundled.enabled=false", 'history.persistence="none"'],
      // 파일을 읽지도 못하게 한다. `--sandbox`를 함께 주면 이 프로필을 쓰지 않으므로 주지 않는다.
      ...['default_permissions="locked"', 'permissions.locked={filesystem={":root"="deny"},network={enabled=false}}'],
      `model_instructions_file=${JSON.stringify(rulesFile)}`,
    ];
    return {
      args: [
        ...["exec", "-", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--strict-config", "--skip-git-repo-check", "-C", cwd, "-m", choice.model],
        ...config.flatMap((one) => ["-c", one]),
        ...CODEX_OFF.flatMap((name) => ["--disable", name]),
        ...["--output-schema", schemaFile],
      ],
      input,
      read({ code, stdout, stderr }) {
        const events = eventsOf(stdout);
        const ends = events.filter(({ type }) => type === "turn.completed" || type === "turn.failed" || type === "error");
        const answer = events.map(({ item }) => item as { type?: string; text?: string } | undefined).findLast((item) => item?.type === "agent_message")?.text;
        // 답을 쓴 뒤에 끊겨도 0으로 끝날 수 있다. 잠깐의 오류는 그 뒤에 답을 마쳤으면 괜찮다.
        if (code === 0 && ends.at(-1)?.type === "turn.completed" && answer !== undefined) return answer;
        throw failureOf(`${JSON.stringify(ends)} ${stderr}`);
      },
    };
  },
  check: {
    args: ["login", "status"],
    read({ code, stdout, stderr }) {
      const said = `${stdout}\n${stderr}`;
      // API 키여도 0으로 끝난다.
      if (code === 0) return /^(?:API key configured|Logged in using (?:an API key|Amazon Bedrock))/im.test(said) ? "login" : "ok";
      return /not logged in/i.test(said) ? "login" : "unknown";
    },
  },
};

const AGENT = "answer-only";
/** 웹 검색은 권한으로 막을 수 없어, 도구가 빈 에이전트를 함께 쓴다. */
const AGY_SETTINGS = {
  permissions: { allow: [], ask: [], deny: ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"] },
  toolPermission: "strict",
  agentMode: "",
};
const antigravity: Program = {
  find: () => findProgram("agy", [...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe")] : []), join(homedir(), ".local", "bin", exe("agy"))]),
  env: () => envOf(null),
  async plan({ choice, rules, schema, input }, folder, cwd) {
    await mkdir(join(cwd, ".agents", "agents"), { recursive: true });
    // `--json-schema`는 도구가 빈 에이전트에서 듣지 않는다.
    const head = ["name: " + AGENT, "description: 로그를 읽고 원인을 설명한다.", "tools: []", "excludeDefaultComponents: true", "mainAgent: true", "subagent: false", 'commandExecutionPolicy: "off"'];
    await writeFile(join(cwd, ".agents", "agents", `${AGENT}.md`), `---\n${head.join("\n")}\n---\n${withSchema(rules, schema)}\n`);
    let id: unknown;
    return {
      args: [
        ...["--input-format", "stream-json", "--output-format", "stream-json", "--model", choice.effort ? `${choice.model}-${choice.effort}` : choice.model, "--agent", AGENT],
        ...["--no-server", "--sandbox", "--disable-slash-commands", "--settings", JSON.stringify(AGY_SETTINGS), "--log-file", join(folder, "agy.log")],
      ],
      input: `${JSON.stringify({ event: "user", message: { content: input } })}\n`,
      // 도중에 멈춰도 지울 수 있게 대화의 ID를 받아 둔다.
      watch: (line) => void (id ??= eventsOf(line)[0]?.conversation_id),
      read({ code, stdout, stderr }) {
        const result = eventsOf(stdout).findLast(({ event }) => event === "result")?.result as { status?: string; response?: string; error?: string } | undefined;
        if (code === 0 && result?.status === "SUCCESS") return result.response ?? "";
        throw failureOf(`${result?.error ?? ""} ${stderr}`);
      },
      clean() {
        if (typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(id)) return null;
        // `clean`은 주고받은 글이 그대로 적힌 `brain`의 폴더를 남긴다.
        return { args: ["conversations", "clean", "--yes", id], left: join(homedir(), ".gemini", "antigravity-cli", "brain", id) };
      },
    };
  },
  check: {
    args: ["models"],
    read: ({ code, stdout, stderr }) => (code === 0 ? "ok" : LOGIN.test(stdout + stderr) ? "login" : "unknown"),
  },
};

const grokHome = () => resolve(process.env.GROK_HOME || join(homedir(), ".grok"));
/** 하나만 허용하고 그것까지 빼야 도구가 0개가 된다. `--tools`를 비우거나 없는 이름을 주면 모든 도구가 남는다. `--sandbox`는 Windows에서 막지 않고 대화를 다른 곳에 남긴다. */
const GROK_ARGS = [
  ...["--no-auto-update", "--tools", "todo_write", "--disallowed-tools", "todo_write,search_tool,use_tool,CallMcpTool,GetMcpTools,ListMcpResources,FetchMcpResource,Agent"],
  ...["--disable-web-search", "--no-subagents", "--no-memory", "--no-plan", "--permission-mode", "dontAsk"],
  ...["Bash", "Edit", "Write", "Read", "Grep", "MCPTool", "WebFetch", "WebSearch"].flatMap((tool) => ["--deny", tool]),
];
const GROK_OFF = [
  ...["SUBAGENTS", "MEMORY", "GOAL", "WRITE_FILE", "WEB_FETCH", "WORKFLOWS", "LSP_TOOLS", "TELEMETRY_ENABLED", "TELEMETRY_TRACE_UPLOAD"],
  ...["CLAUDE", "CURSOR"].flatMap((from) => ["SKILLS", "RULES", "AGENTS", "MCPS", "HOOKS"].map((what) => `${from}_${what}_ENABLED`)),
];
const grok: Program = {
  find: () => findProgram("grok", [join(grokHome(), "bin", exe("grok"))]),
  // 사용자 폴더를 비워 Claude, Cursor, Codex의 지침과 훅이 섞이지 않게 한다. 로그인은 `GROK_HOME`에 있다.
  env: (home) => envOf(null, { USERPROFILE: home, HOME: home, GROK_HOME: grokHome(), GROK_DISABLE_AUTOUPDATER: "1", ...Object.fromEntries(GROK_OFF.map((name) => [`GROK_${name}`, "0"])) }),
  timeout: 240_000, // 짧은 로그에도 105초까지 걸렸다.
  plan({ choice, rules, schema, input }, _, cwd) {
    const id = randomUUID(); // 미리 정해 두면 도중에 멈춰도 지울 수 있다.
    return {
      args: ["-m", choice.model, ...GROK_ARGS, "-s", id, "--output-format", "json", "-p", "-"],
      // 규칙과 형식을 받는 옵션은 구독 로그인에서 듣지 않는다.
      input: `${withSchema(rules, schema)}\n\n${input}`,
      read({ code, stdout, stderr }) {
        let answer: { type?: string; text?: string; stopReason?: string; message?: string; modelUsage?: object } = {};
        try {
          answer = JSON.parse(stdout) ?? {};
        } catch {} // 아래에서 실패로 본다.
        if (answer.stopReason === "refusal") throw new DiagnoseError("refused");
        const models = Object.keys(answer.modelUsage ?? {});
        // 없는 모델을 부르면 다른 모델이 조용히 답한다.
        const other = models.length > 0 && !models.includes(choice.model);
        if (code === 0 && answer.type !== "error" && answer.stopReason === "end_turn" && !other) return answer.text ?? "";
        throw failureOf(`${answer.message ?? ""} ${stderr}`);
      },
      clean() {
        // `delete`는 보낸 글이 그대로 적힌 이 폴더를 남긴다. 이름은 실행한 폴더의 경로다.
        const sessions = join(grokHome(), "sessions");
        const name = encodeURIComponent(cwd);
        const left = join(sessions, name);
        return { args: ["sessions", "delete", id], ...(dirname(left) === sessions && basename(left) === name && { left }) };
      },
    };
  },
  check: {
    args: ["--no-auto-update", "models"],
    // 로그인하지 않아도 0으로 끝난다.
    read({ stdout }) {
      if (/not authenticated|you are using XAI_API_KEY/i.test(stdout)) return "login";
      return /you are logged in/i.test(stdout) && /^[\s*]*grok-4\.7(?:\s|$)/m.test(stdout) ? "ok" : "unknown";
    },
  },
};

const PROGRAMS: Record<AiId, Program> = { claude, gpt: codex, gemini: antigravity, grok };

/** 방금 끝낸 프로그램이 폴더를 잠시 붙잡고 있을 수 있어 여러 번 해 본다. */
const remove = (folder: string) => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** 새 빈 폴더에서 하고, 끝나면 그 폴더만 지운다. `cwd`와 `home`은 그 안의 빈 폴더다. */
async function inFolder<T>(job: (folder: string, cwd: string, home: string) => Promise<T>) {
  // 프로그램이 기록에 적는 것은 실제 경로다. TEMP가 `NAME~1` 같은 짧은 이름이면 지울 폴더의 이름이 어긋난다.
  const folder = await realpath(await mkdtemp(join(tmpdir(), "batchman-ai-")));
  try {
    const [cwd, home] = [join(folder, "work"), join(folder, "home")];
    await Promise.all([mkdir(cwd), mkdir(home)]);
    return await job(folder, cwd, home);
  } finally {
    await remove(folder).catch((error) => console.error("임시 폴더를 지우지 못함", error?.code ?? ""));
  }
}

export type AiState = "ok" | "install" | "login" | "unknown";

/** 설치와 로그인을 확인한다. 로그를 보내지 않고 한도도 쓰지 않는다. 확인하지 못했으면 `unknown`. */
export async function checkAi(ai: AiId, signal: AbortSignal): Promise<AiState> {
  const { find, env, check } = PROGRAMS[ai];
  const file = find();
  if (!file) return "install";
  try {
    return await inFolder(async (_, cwd, home) => check.read(await runProgram(file, check.args, "", { cwd, env: env(home), signal, timeout: CHECK_TIMEOUT })));
  } catch (error) {
    console.error("AI 확인 실패", ai, error instanceof Error ? error.name : "");
    return "unknown";
  }
}

/**
 * 고른 AI에 한 번 묻고 JSON 글을 받는다. 다른 AI로 넘기지 않는다. 멈춘 것이 아닌 실패는 `DiagnoseError`로 던진다.
 * `before`는 준비를 마치고 글을 넣기 직전에 부른다. 던지면 프로그램을 띄우지 않고 그대로 던진다.
 */
export async function askAi(choice: AiChoice, rules: string, schema: object, input: string, signal: AbortSignal, before: () => void): Promise<string> {
  const { find, env, plan, timeout = ASK_TIMEOUT } = PROGRAMS[choice.ai];
  const file = find();
  if (!file) throw new DiagnoseError("key");
  return inFolder(async (folder, cwd, home) => {
    const { args, input: text, watch, read, clean } = await plan({ choice, rules, schema, input }, folder, cwd);
    before();
    let output;
    try {
      output = await runProgram(file, args, text, { cwd, env: env(home), signal, timeout, watch });
    } catch (error) {
      signal.throwIfAborted();
      console.error("AI 실행 실패", choice.ai, error instanceof Error ? error.name : "");
      throw new DiagnoseError("ai");
    } finally {
      const saved = clean?.();
      if (saved) {
        const failed = () => console.error("AI 대화 기록을 지우지 못함", choice.ai);
        await runProgram(file, saved.args, "", { cwd, env: env(home), signal: AbortSignal.timeout(CLEAN_TIMEOUT), timeout: CLEAN_TIMEOUT }).then(({ code }) => code !== 0 && failed(), failed);
        if (saved.left) await remove(saved.left).catch(failed);
      }
    }
    return read(output);
  });
}

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openCodeCommit } from "./codecommit";
import { fakeCodeCommit } from "./fake-codecommit";
import { openGithub } from "./github";
import type { RepoClient } from "./repo-client";
import { createSourceReader, MAX_SOURCE_CHARS, maskSecrets, maskSource, sourceText } from "./source";

const SHA = "a".repeat(40);
const BUILT = "b".repeat(40);
const body = (name: string, lines = 100) => Array.from({ length: lines }, (_, i) => `${name} code ${i + 1}`).join("\n");
let files: Record<string, string>;
let refs: Record<string, string>;
let calls: string[];
let deny: string | null;
let client: RepoClient;

// SDK 대신 가짜 CodeCommit에 바로 묻는다. SDK를 거치는 것은 repo.test.ts와 analyze.test.ts가 본다.
vi.mock("@aws-sdk/client-codecommit", () => {
  const command = (action: string) => class { action = action; constructor(public input: Record<string, string>) {} };
  return {
    CodeCommitClient: class {
      async send({ action, input }: { action: string; input: Record<string, string> }) {
        calls.push([action, input.filePath ?? input.folderPath, input.commitSpecifier].filter((value) => value !== undefined).join(" "));
        const [status, reply] = action === deny ? [400, { __type: "AccessDeniedException" }] : fakeCodeCommit({ name: "sample-app", files, refs })(action, input);
        if (status !== 200) throw Object.assign(new Error("원문"), { name: (reply as { __type: string }).__type });
        const { fileContent, ...rest } = reply as { fileContent?: string };
        return { ...rest, ...(fileContent !== undefined && { fileContent: Buffer.from(fileContent, "base64") }) };
      }
    },
    GetRepositoryCommand: command("GetRepository"),
    GetFolderCommand: command("GetFolder"),
    GetFileCommand: command("GetFile"),
  };
});

const connect = async () => {
  client = await openCodeCommit({ region: "us-east-1", name: "sample-app" }, async () => ({ accessKeyId: "x", secretAccessKey: "x" }));
};
beforeEach(async () => {
  files = {
    "src/main/java/com/sample/OrderService.java": body("OrderService"),
    "src/main/java/com/sample/OrderJob.java": body("OrderJob"),
    "src/main/java/com/sample/deep/Client.java": body("Client"),
    "docs/OrderService.java": "다른 곳",
    "README.md": "비밀",
  };
  refs = { "refs/heads/main": SHA, [SHA]: SHA, [BUILT]: BUILT, "refs/tags/v1.2": BUILT };
  calls = [];
  deny = null;
  await connect();
});
afterEach(() => vi.restoreAllMocks());

const never = new AbortController().signal;
const events = (...lines: string[]) => [{ at: 0, message: lines.join("\n") }];
const reader = () => createSourceReader({ kind: "codecommit", name: "sample-app" }, async () => client);
const read = (log: { at: number; message: string }[], commit: string | null = null) => reader().read(log, commit, never);
const TRACE = [
  "java.lang.IllegalStateException: 실패",
  "\tat com.sample.OrderService.save(OrderService.java:50)",
  "\tat com.sample.OrderJob.lambda$run$0(OrderJob.java:30)",
  "\tat org.springframework.batch.core.step.tasklet.TaskletStep.run(TaskletStep.java:10)",
  "\tat java.base/java.lang.Thread.run(Thread.java:840)",
];
const got = () => calls.filter((call) => call.startsWith("GetFile "));

test("저장소에 있는 파일의 줄만, 오류가 난 줄의 앞뒤만 가져온다", async () => {
  const found = await read(events(...TRACE));
  expect(found).toMatchObject({ kind: "codecommit", repo: "sample-app", ref: SHA, built: false });
  expect(found!.excerpts.map(({ file, start, lines, marks }) => [file.split("/").at(-1), start, lines.length, marks])).toEqual([
    ["OrderService.java", 30, 41, [50]],
    ["OrderJob.java", 10, 41, [30]],
  ]);
  expect(got()).toEqual([`GetFile src/main/java/com/sample/OrderService.java ${SHA}`, `GetFile src/main/java/com/sample/OrderJob.java ${SHA}`]);
  const text = sourceText(found!);
  expect(text).toContain("파일 src/main/java/com/sample/OrderService.java");
  expect(text).toContain("\n50> OrderService code 50\n51| OrderService code 51\n");
  expect(text).not.toMatch(/OrderService code 29\b|비밀|다른 곳/);
});

test("실행한 이미지의 커밋이나 그 이름의 태그를 찾으면 그것을, 못 찾으면 기본 브랜치를 쓴다", async () => {
  expect(await read(events(...TRACE), BUILT)).toMatchObject({ ref: BUILT, built: true });
  expect(await read(events(...TRACE), "v1.2")).toMatchObject({ ref: BUILT, built: true });
  expect(await read(events(...TRACE), "c".repeat(40))).toMatchObject({ ref: SHA, built: false });
  // 짧은 커밋 ID는 CodeCommit이 받지 않는다. 같은 이름의 브랜치를 빌드한 커밋으로 잘못 보지 않는다.
  refs["refs/heads/qa"] = refs.qa = BUILT;
  for (const tag of ["b1b1b1b", "qa"]) expect(await read(events(...TRACE), tag)).toMatchObject({ ref: SHA, built: false });
  calls = [];
  expect(await read(events(...TRACE), "../x y")).toMatchObject({ ref: SHA, built: false });
  expect(calls.join()).not.toContain("x y");
});

test("여러 모듈로 나뉜 저장소에서도 찾는다", async () => {
  files = {
    "settings.gradle": "",
    "common/src/main/java/com/sample/common/Util.java": body("Util"),
    "apps/batch/src/main/kotlin/com/sample/Runner.kt": body("Runner"),
    "node_modules/x/src/main/java/com/sample/Runner.kt": "아님",
  };
  const found = await read(events("A: 1", "\tat com.sample.Runner$Inner.go(Runner.kt:9)", "\tat com.sample.common.Util.a(Util.java:9)"));
  expect(found!.excerpts.map(({ file }) => file)).toEqual(["apps/batch/src/main/kotlin/com/sample/Runner.kt", "common/src/main/java/com/sample/common/Util.java"]);
});

test("저장소가 아주 커도 정해 둔 횟수만 묻고 그만둔다", async () => {
  files = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`m${i}/sub/deep/a.txt`, ""]));
  expect(await read(events(...TRACE))).toMatchObject({ ref: null, excerpts: [] });
  expect(calls.length).toBeLessThanOrEqual(60);
});

test("예외마다 가장 안쪽의 줄부터 고르고, 네 곳까지만 가져온다", async () => {
  const at = (name: string, line: number) => `\tat com.sample.${name}.run(${name}.java:${line})`;
  for (let i = 0; i < 8; i++) files[`src/main/java/com/sample/F${i}.java`] = body(`F${i}`);
  const found = await read(events("A: 1", at("F0", 50), at("F1", 50), at("F2", 50), "Caused by: B: 2", at("F3", 50), at("F4", 50), at("F5", 50)));
  expect(found!.excerpts.map(({ file }) => file.slice(-7, -5))).toEqual(["F0", "F3", "F1", "F4"]);
  expect(got()).toHaveLength(4);
});

test("같은 파일의 가까운 줄은 하나로 합치고, 파일보다 뒤의 줄은 뺀다", async () => {
  const line = (n: number) => `\tat com.sample.OrderService.a(OrderService.java:${n})`;
  const found = await read(events("A: 1", line(50), line(55), line(999), line(3)));
  expect(found!.excerpts.map(({ start, lines, marks }) => [start, start + lines.length - 1, marks])).toEqual([
    [1, 23, [3]],
    [30, 75, [50, 55]],
  ]);
  expect(got()).toHaveLength(1);
});

test("줄이 길어도 전체 길이의 한도를 넘지 않는다", async () => {
  for (const name of Object.keys(files)) files[name] = Array(100).fill("가".repeat(1_000)).join("\n");
  const found = await read(events(...TRACE, "\tat com.sample.deep.Client.get(Client.java:50)"));
  expect(sourceText(found!).length).toBeLessThanOrEqual(MAX_SOURCE_CHARS);
  expect(found!.excerpts.length).toBeGreaterThan(0);
});

test("로그의 코드가 저장소에 없거나 AWS가 거절하면 가져오지 못했다고 알리고 던지지 않는다", async () => {
  const none = { kind: "codecommit", repo: "sample-app", ref: null, built: false, excerpts: [] };
  expect(await read(events("오류", "\tat org.other.X.y(X.java:1)"))).toEqual(none);
  for (deny of ["GetRepository", "GetFolder", "GetFile"]) {
    await connect();
    expect(await read(events(...TRACE))).toEqual(none);
  }
});

test("스택이 없으면 AWS에 묻지 않고, 여러 실행을 이어서 봐도 폴더는 한 번만 읽는다", async () => {
  const one = reader();
  expect(await one.read(events("스택 없음"), null, never)).toMatchObject({ ref: null });
  expect(calls).toEqual([]);
  for (let i = 0; i < 5; i++) await one.read(events(...TRACE), null, never);
  const others = calls.filter((call) => !call.startsWith("GetFile "));
  expect(new Set(others).size).toBe(others.length);
  expect(new Set(calls.map((call) => call.split(" ")[0]))).toEqual(new Set(["GetRepository", "GetFolder", "GetFile"]));
});

test("멈추면 더 읽지 않는다", async () => {
  const cancel = new AbortController();
  const one = reader();
  client.resolve = async () => (cancel.abort(), new Promise(() => {}));
  await expect(one.read(events(...TRACE), null, cancel.signal)).rejects.toThrow();
});

test("로그의 이름으로 경로를 벗어나지 못한다", async () => {
  files["Evil.java"] = "x";
  await read(events("A: 1", "\tat com.sample...Evil.run(Evil.java:1)", "\tat com.sample.Evil.run(../../../../../Evil.java:1)", "\tat Evil.run(Evil.java:1)"));
  expect(got()).toEqual([]);
});

// GitHub도 같은 자리에 끼운다.
const blob = (i: number) => String(i).padStart(40, "0");
let modes: Record<string, string> = {};
function github(more: Record<string, (path: string) => Response> = {}) {
  const got: string[] = [];
  vi.stubGlobal("fetch", async (url: URL) => {
    expect(url.origin).toBe("https://api.github.com");
    const path = decodeURIComponent(url.pathname).replace("/repos/sample-org/app", "") + url.search;
    got.push(path);
    for (const [start, reply] of Object.entries(more)) if (path.startsWith(start)) return reply(path);
    if (path === "") return Response.json({ full_name: "sample-org/app", default_branch: "main" });
    const commit = path.match(/^\/commits\/(.+)$/)?.[1];
    if (commit) return ({ "heads/main": SHA, b1b1b1b: BUILT, "tags/v1.2": BUILT })[commit] ? new Response(commit === "heads/main" ? SHA : BUILT) : new Response("", { status: 422 });
    if (path.startsWith("/git/trees/")) return Response.json({ truncated: false, tree: Object.keys(files).map((path, i) => ({ path, type: "blob", mode: modes[path] ?? "100644", sha: blob(i), size: 10 })) });
    const at = Object.keys(files).findIndex((_, i) => path === `/git/blobs/${blob(i)}`);
    return at >= 0 ? new Response(Object.values(files)[at]) : new Response("", { status: 404 });
  });
  const one = createSourceReader({ kind: "github", name: "sample-org/app" }, async () => openGithub("sample-org/app", null));
  return { got, read: (commit: string | null = null, log = events(...TRACE)) => one.read(log, commit, never) };
}

test("GitHub 저장소에서도 같은 줄을 가져오고, 파일 목록은 한 번만 받는다", async () => {
  const { got, read } = github();
  const found = await read();
  expect(found).toMatchObject({ kind: "github", repo: "sample-org/app", ref: SHA, built: false });
  expect(found!.excerpts.map(({ file, marks }) => [file, marks])).toEqual([
    ["src/main/java/com/sample/OrderService.java", [50]],
    ["src/main/java/com/sample/OrderJob.java", [30]],
  ]);
  for (let i = 0; i < 4; i++) await read();
  expect(got.filter((path) => !path.startsWith("/git/blobs/"))).toEqual(["", "/commits/heads/main", `/git/trees/${SHA}?recursive=1`]);
  vi.unstubAllGlobals();
});

test("GitHub에서는 짧은 커밋 ID와 태그로도 실행한 커밋을 찾는다", async () => {
  const { read } = github();
  for (const tag of ["b1b1b1b", "qa-b1b1b1b", "v1.2"]) expect(await read(tag)).toMatchObject({ ref: BUILT, built: true });
  for (const tag of ["c1c1c1c", "qa", "../x"]) expect(await read(tag)).toMatchObject({ ref: SHA, built: false });
  vi.unstubAllGlobals();
});

test("GitHub의 파일 이름이 이상하거나 거절해도 경로를 벗어나거나 던지지 않는다", async () => {
  files = { "../src/main/java/com/sample/OrderService.java": "x", "a b/com/sample/OrderJob.java": "x" };
  const odd = github();
  expect(await odd.read()).toMatchObject({ ref: null, excerpts: [] });
  expect(odd.got.some((path) => path.startsWith("/git/blobs/"))).toBe(false);
  for (const start of ["/git/trees/", "/commits/"]) expect(await github({ [start]: () => new Response("", { status: 403 }) }).read()).toMatchObject({ ref: null });
  vi.unstubAllGlobals();
});

test.each([
  ['String password = "hunter2";', /hunter2/],
  ['private static final String API_KEY = "abc";', /abc/],
  ['builder.header("Authorization", "Basic abc");', /Basic abc/],
  ['client.setPassword("pw1", "pw2");', /pw1|pw2/],
  ['@Value("${db.password:fallback}") String dbPassword;', /fallback/],
  ['connect("https://user:pw@host.example/x");', /user:pw|:pw@/],
  ['String k = "AKIAEXAMPLEEXAMPLE00";', /AKIA/],
  ['String k = "sk_live_abcdefgh";', /abcdefgh/],
  ['String x = "eyJhbGciOi.eyJzdWIi.c2ln";', /eyJ/],
  ['String x = "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5";', /Zm9v/],
  ["// password: hunter2", /hunter2/],
  [" * token = abc", /abc/],
  ["char[] secret = {'a','b'};", /'a'|'b'/],
])("소스에 적힌 비밀 값은 가린다: %s", (line, leaked) => {
  expect(maskSource([line])[0]).not.toMatch(leaked);
  expect(maskSource([line])[0]).toContain("***");
});

test("비밀 값이 다음 줄에 있어도 가린다", () => {
  expect(maskSource(["String password =", '    "hunter2";', 'String name = "sample";'])).toEqual(["String password =", '    "***";', 'String name = "sample";']);
  expect(maskSource(["-----BEGIN PRIVATE KEY-----", "MIIabc", "-----END PRIVATE KEY-----", "int a;"]).join("\n")).not.toContain("MIIabc");
});

test.each([
  [['if ("hunter2".equals(password)) return true;'], ['if ("***".equals(password)) return true;']],
  [['@Value("hunter2") private String password;'], ['@Value("***") private String password;']],
  [["String[] API_KEYS = {", '    "hunter2",', '    "hunter3"', "};", 'String name = "sample";'], ["String[] API_KEYS = {", '    "***",', '    "***"', "};", 'String name = "sample";']],
  [["String[] apiKeys = new String[] {", '    "hunter2",', "};"], ["String[] apiKeys = new String[] {", '    "***",', "};"]],
  [['@Value("${api.key:Zq9x8w7v6u5t}") String apiKey;'], ['@Value("${api.key:***") String apiKey;']],
  [['String k = props.getProperty("api.key", "hunter2");'], ['String k = props.getProperty("api.key", "***");']],
  [['String k = env.getProperty("client.secret", "hunter2");'], ['String k = env.getProperty("client.secret", "***");']],
])("값이 이름보다 앞이거나, 여러 줄 배열이거나, 이름을 점으로 이어도 가린다: %j", (lines, masked) => {
  expect(maskSource(lines)).toEqual(masked);
});

test.each([
  "String password = config.getPassword();",
  'String name = "sample_order";',
  '@Value("${db.password}") String dbPassword;',
  "if (token.isExpired()) {",
  'throw new IllegalStateException("저장하지 못했습니다. id=" + id);',
])("고치는 데 필요한 코드는 남긴다: %s", (line) => {
  expect(maskSource([line])).toEqual([line]);
});

test.each([
  'String conf = "user=batch&password=demo_pass";',
  'String form = "grant_type=client_credentials&client_secret=demo_pass&x=1";',
  String.raw`String body = "{\"clientSecret\":\"demo_pass\"}";`,
  'String xml = "<password>demo_pass</password>";',
  'String text = "비밀번호는 demo1pass 입니다";',
  "/** token = demo_pass */",
  "/* password: demo_pass */ int a = 1;",
  "int a = 1; // 비밀번호 demo1pass",
  "int password = 123456;",
  "client.setPassword(123456);",
  'private static final String AES_KEY = "demo_pass";',
  'private static final String ENC_KEY = "demo_pass!#$";',
  'String aesKey = "demo_pass";',
  'String partnerSecret = "demo_pass";',
  'String dbPw = "demo_pass";',
  `String password = "demo_pass${"a".repeat(1_200)}";`,
  `String a = "${"가".repeat(990)}"; String password = "demo_pass";`,
  'String password = "demo_pass',
])("이름이 글자 상수나 주석 안에 있거나, 값의 끝을 알 수 없어도 비밀 값을 보내지 않는다: %s", (line) => {
  const [masked] = maskSource([line]);
  expect(masked).not.toMatch(/demo|123456/);
  expect(masked).toContain("***");
});

test("여러 줄에 걸친 비밀 값도 가린다", () => {
  const hidden = (...lines: string[]) => expect(maskSource(lines).join("\n")).not.toMatch(/demo|123456/);
  hidden('String password = """', "    demo_pass", '    """;');
  hidden('String conf = """', "    user=batch", "    password=demo_pass", '    """;');
  hidden('String conf = """', '    {"password":', '     "demo_pass"}', '    """;');
  hidden("/*", "   token = demo_pass", " */");
  hidden("int password =", "    123456;");
  hidden("// 비밀번호", "// demo_pass");
  hidden("/** 비밀번호", " * demo_pass", " */");
  hidden("String password = head() +", "    // 뒤쪽", '    "demo_pass";');
  // 값이 끝난 뒤의 코드는 남긴다.
  expect(maskSource(['String password = """', "    demo_pass", '    """;', 'String name = "sample";']).at(-1)).toBe('String name = "sample";');
  expect(maskSource(['String sql = """', "    select id from sample", '    """;'])).toEqual(['String sql = """', "    select id from sample", '    """;']);
});

test.each([
  "if (token.length() > 100) {",
  "int tokenLength = 100;",
  "// 토큰이 만료되면 새로 받는다",
  "// don't trim the name",
  'log.warn("토큰이 만료됐습니다");',
  "char quote = '\"';",
  'String url = "https://host.example/v1";',
  "int max = 100;",
  'String label = entry.key + "sample";',
  'if (password == null) {',
])("비밀 값이 없는 줄은 그대로 둔다: %s", (line) => {
  expect(maskSource([line])).toEqual([line]);
});

test("AI의 글에 옮겨 적힌 비밀 값도 가린다", () => {
  for (const text of [
    "AES_KEY = demo1pass 로 적혀 있습니다.",
    'password에 "demo_pass"가 적혀 있습니다.',
    "비밀번호는 demo1pass입니다.",
    "client_secret=demo_pass&x=1을 보냅니다.",
    "주소는 https://user:demo_pass@host.example 입니다.",
    "sk_live_demo12345를 씁니다.",
  ]) {
    expect(maskSecrets(text)).not.toContain("demo");
    expect(maskSecrets(text)).toContain("***");
  }
  for (const text of ["토큰이 만료됐는지 확인하지 않습니다.", "token = config.getToken()을 확인합니다.", "TokenClient.java:41을 고쳐 주세요.", "password 컬럼은 VARCHAR(100)입니다.", "값은 ***입니다."]) {
    expect(maskSecrets(text)).toBe(text);
  }
});

test("생략한 본문 안의 스택과 0번 줄로는 파일을 고르지 않는다", async () => {
  const at = "\tat com.sample.OrderService.save(OrderService.java:50)";
  for (const log of [
    ["오류", "requestBody={", at, "}"],
    ["오류", "requestBody={", "java.lang.IllegalStateException: 가짜", at, "}"],
    ["오류", "requestBody={", `} ${at.trim()}`],
    ["오류", "\tat com.sample.OrderService.save(OrderService.java:0)"],
  ]) {
    calls = [];
    expect(await read(events(...log))).toMatchObject({ ref: null, excerpts: [] });
    expect(calls).toEqual([]);
  }
  // 본문이 끝났거나, 닫히지 않은 채 진짜 예외가 이어지면 읽는다.
  for (const log of [["requestBody={", '"a":1', "}", ...TRACE], ["requestBody={", '"a":1', ...TRACE]]) {
    expect((await read(events(...log)))!.excerpts).toHaveLength(2);
  }
});

const COPY = { "src/main/java/com/sample/OrderService.java": body("OrderService"), "src/main/java/com/sample/OrderJob.java": body("OrderJob") };
test("같은 이름이 여럿이면 소스 폴더의 것을 고르고, 그래도 여럿이면 고르지 않는다", async () => {
  const names = (found: { excerpts: { file: string }[] } | null) => found!.excerpts.map(({ file }) => file);
  files = { "docs/com/sample/OrderService.java": "문서", "src/test/java/com/sample/OrderService.java": "시험", "old/com/sample/OrderService.java": "사본", ...COPY };
  expect(names(await github().read())).toEqual(Object.keys(COPY));
  files = { "docs/com/sample/OrderService.java": body("문서"), "src/test/java/com/sample/OrderJob.java": body("시험") };
  expect(names(await github().read())).toEqual([]);
  files = { ...COPY, "other/src/main/java/com/sample/OrderService.java": body("다른 모듈") };
  expect(names(await github().read())).toEqual(["src/main/java/com/sample/OrderJob.java"]);
  await connect();
  expect(names(await read(events(...TRACE)))).toEqual(["src/main/java/com/sample/OrderJob.java"]);
  vi.unstubAllGlobals();
});

test("GitHub에서 링크나 하위 저장소는 읽지 않고, 받은 파일이 너무 크면 버린다", async () => {
  for (const mode of ["120000", "160000"]) {
    modes = { "src/main/java/com/sample/OrderService.java": mode };
    expect((await github().read())!.excerpts.map(({ file }) => file)).toEqual(["src/main/java/com/sample/OrderJob.java"]);
  }
  modes = {};
  files["src/main/java/com/sample/OrderService.java"] = "x\n".repeat(1024 * 1024);
  expect(await github().read()).toMatchObject({ ref: null, excerpts: [] });
  vi.unstubAllGlobals();
});

test("이어서 보는 실행마다 폴더를 여는 횟수를 처음부터 센다", async () => {
  // 폴더가 많아 커밋 하나를 보는 데 한도의 절반을 넘게 쓴다.
  files = { ...Object.fromEntries(Array.from({ length: 36 }, (_, i) => [`a${i}/x.txt`, ""])), "z/src/main/java/com/sample/OrderService.java": body("OrderService") };
  const commits = ["1", "2", "3", "4", "5"].map((n) => n.repeat(40));
  for (const commit of commits) refs[commit] = commit;
  const one = reader();
  for (const commit of commits) {
    calls = [];
    expect(await one.read(events(...TRACE), commit, never)).toMatchObject({ ref: commit, built: true, excerpts: [{ marks: [50] }] });
    expect(calls.length).toBeGreaterThan(30);
  }
  // 이미 본 커밋은 폴더를 다시 열지 않는다.
  calls = [];
  await one.read(events(...TRACE), commits[0], never);
  expect(calls.filter((call) => call.startsWith("GetFolder"))).toEqual([]);
});

test("폴더 한도에 걸려 끝까지 보지 못했으면 몇 번을 찾아도 고르지 않는다", async () => {
  const sample = (module: string, name: string) => [`${module}/src/main/java/com/sample/${name}.java`, body(name)];
  // 같은 경로의 파일이 첫 모듈과 마지막 모듈에 있다.
  files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => sample(`m${i + 10}`, i === 0 || i === 29 ? "OrderService" : "Other")));
  const find = async () => client.find((await client.resolve(null, never)).ref, "com/sample/OrderService.java", never);
  const found = [];
  for (let run = 0; run < 4; run++) found.push(await find());
  expect(found).toEqual([null, null, null, null]);
  // 후보가 하나여도 끝까지 보지 못했으면 실행 순서와 상관없이 고르지 않는다.
  files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => sample(`m${i + 10}`, i === 0 ? "OrderService" : "Other")));
  await connect();
  for (let run = 0; run < 4; run++) expect(await find()).toBeNull();
  // 한도 안에서 다 본 저장소는 하나뿐인 파일을 고른다.
  files = Object.fromEntries(Array.from({ length: 8 }, (_, i) => sample(`m${i + 10}`, i === 0 ? "OrderService" : "Other")));
  await connect();
  for (let run = 0; run < 4; run++) expect(await find()).toBe("m10/src/main/java/com/sample/OrderService.java");
});

test("GitHub는 여러 커밋을 이어서 봐도 횟수에 걸리지 않는다", async () => {
  const commits = Array.from({ length: 5 }, (_, i) => `${i + 1}`.repeat(40));
  const { read } = github({ "/commits/": (path) => new Response(path.slice("/commits/".length)) });
  for (const commit of commits) expect(await read(commit)).toMatchObject({ ref: commit, built: true, excerpts: [{}, {}] });
  vi.unstubAllGlobals();
});

test.each([
  [['String password = "part1"', '    + "part2"', '    + "part3"', '    + "part4";', 'String name = "sample";'], ['String password = "***"', '    + "***"', '    + "***"', '    + "***";', 'String name = "sample";']],
  [['String password = "part1"', "    // 이어짐", '    + "part2"', "    + 123456", '    .concat("part4");', 'String name = "sample";'], ['String password = "***"', "    // 이어짐", '    + "***"', "    + ***", '    .concat("***");', 'String name = "sample";']],
  [['val password = "part1"', 'val name = "sample"', 'val other = "sample"'], ['val password = "***"', 'val name = "***"', 'val other = "sample"']],
  [['if ("""MySecret123""".equals(password)) return true;'], ["*** (비밀일 수 있어 줄을 뺌)"]],
  [['if ("""', "    hidden", '    """.equals(password)) return true;', 'String name = "sample";'], ['if ("""', "*** (비밀일 수 있어 줄을 뺌)", '    """.equals(password)) return true;', 'String name = "sample";']],
  [['String k = "SuperSecretVal"; // password'], ['String k = "***"; // password']],
  [['String k = "SuperSecretVal"; /* 비밀번호 */'], ['String k = "***"; /* 비밀번호 */']],
  [["int k = 123456; // password"], ["int k = ***; // password"]],
  [["String password = new String(new byte[] { 65, 66, 67, 68 });"], ["String password = new String(new byte[] { ***, ***, ***, *** });"]],
  [["byte[] SECRET_KEY = {", "    (byte) 0x41, 0x42,", "    67, 68", "};", "int max = 10;"], ["byte[] SECRET_KEY = {", "    (byte) ***, ***,", "    ***, ***", "};", "int max = 10;"]],
  [["val password = byteArrayOf(65, 66)"], ["val password = byteArrayOf(***, ***)"]],
  [['connect("https://user:p@ssword@host.example/x");'], ['connect("https://user:***@host.example/x");']],
  [['connect("https://user:pa/ss@host.example/x");'], ['connect("https://user:***@host.example/x");']],
  [['connect("https://user:demo-token-a=b@host.example/x");'], ['connect("https://user:***@host.example/x");']],
  [["int a = 1; // 비밀번호는 supersecret 입니다"], ["int a = 1; // ***"]],
])("이어 쓴 값, 뒤에 오는 이름, 숫자로 적은 값도 가린다: %j", (lines, masked) => {
  expect(maskSource(lines)).toEqual(masked);
});

test.each([
  "String head = token.substring(0, 10);",
  "if (token.isExpired()) { retry(3); }",
  'String text = """select id from sample""";',
  'connect("http://localhost:8080/a@b");',
  "int max = 1000; // 최대 건수",
])("숫자와 여러 줄 글을 더 가려도 고치는 데 필요한 코드는 남긴다: %s", (line) => {
  expect(maskSource([line])).toEqual([line]);
});

test.each([
  ["비밀번호는 supersecret 입니다", "비밀번호는 *** 입니다"],
  ["비밀번호는 supersecret입니다.", "비밀번호는 ***입니다."],
  ["비밀번호는 admin 입니다", "비밀번호는 *** 입니다"],
  ["비밀번호 값은 super-secret! 이며 바꿔야 합니다.", "비밀번호 값은 *** 이며 바꿔야 합니다."],
  ["DB password는 supersecret으로 설정돼 있습니다.", "DB password는 ***으로 설정돼 있습니다."],
  ["비밀번호는 a.btoken 입니다", "비밀번호는 *** 입니다"],
  ["비밀번호는 12345678입니다", "비밀번호는 ***입니다"],
  ["비밀번호는 supersecret.", "비밀번호는 ***"],
  ["password is supersecret", "password is ***"],
  ["https://user:p@ssword@host.example 입니다", "https://user:***@host.example 입니다"],
])("AI의 글에서 숫자가 없는 비밀 값도 가린다: %s", (text, expected) => {
  expect(maskSecrets(text)).toBe(expected);
});

test.each([
  "비밀번호는 필수입니다.",
  "비밀번호는 null입니다.",
  "토큰은 expired 상태입니다.",
  "토큰은 JWT입니다.",
  "토큰은 TokenClient에서 발급합니다.",
  "토큰은 Redis로 관리합니다.",
  "password는 VARCHAR(100)입니다.",
  "비밀번호는 DB_PASSWORD로 설정합니다.",
  "비밀번호는 spring.datasource.password로 설정합니다.",
  "토큰은 config.getToken()으로 설정합니다.",
  "password is required",
  "token is not refreshed",
  "토큰이 IllegalStateException을 냅니다.",
  "비밀번호는 8자 이상입니다.",
])("AI의 정상 문장은 남긴다: %s", (text) => {
  expect(maskSecrets(text)).toBe(text);
});

test.each(['"', '"""', "{", "{1,", "Of(", "password=", "password는 a", "password is ", "비밀번호는 `", "://a:", "://a:b@", '"a" // password ', "/*", "a,", "token("])("아주 긴 줄도 금방 끝난다: %j", (part) => {
  const line = part.repeat(200_000 / part.length);
  for (const run of [() => maskSource([line, line]), () => maskSecrets(line.slice(0, 20_000))]) {
    const started = performance.now();
    run();
    expect(performance.now() - started).toBeLessThan(1_000);
  }
});

const LABELS = ["API Key", "API key", "api  key", "API 키", "Access Key", "액세스 키", "접근 키", "시크릿", "시크릿 키", "Secret Key", "secret key", "비밀 키", "비밀키", "개인 키", "private key", "암호화 키", "encryption key", "패스워드", "비번"];
test.each(LABELS)("소스와 AI의 답에서 띄어 쓰거나 한글로 적은 비밀 이름도 알아본다: %s", (name) => {
  for (const value of ["server", "rainbow", "admin1234", "무지개다리"]) {
    expect(maskSource([`String x = "${value}"; // ${name}`])).toEqual([`String x = "***"; // ${name}`]);
    expect(maskSource([`log.info("${name}: ${value}");`])).toEqual([`log.info("${name}: ***");`]);
    expect(maskSource([`// ${name}: ${value}`])).toEqual(["// ***"]);
  }
  for (const value of ["server", "rainbow", "admin1234"]) {
    expect(maskSecrets(`${name}: ${value}`)).toBe(`${name}: ***`);
    expect(maskSecrets(`${name}는 ${value} 입니다.`)).toBe(`${name}는 *** 입니다.`);
  }
});

test.each([
  'String x = "sample"; // 중복 키',
  'String x = "sample"; // 기본 키와 외래 키',
  'String x = "sample"; // 키 값',
  'String x = "sample"; // primary key, foreign key',
  'String x = "sample"; // cache key, Redis key',
  'String x = "sample"; // access keycloak',
  'String x = "sample"; // 개인 키워드, 준비번호',
  'String x = "sample"; // PIN',
  'log.warn("중복 키: " + id);',
  'log.warn("duplicate key value violates unique constraint: sample");',
  'private Key key = load("sample");',
  'private Key[] keys = load("sample");',
  "// private Key key = load(sample);",
])("비밀이 아닌 키는 남긴다: %s", (line) => {
  expect(maskSource([line])).toEqual([line]);
});

test.each(["중복 키는 sample 입니다.", "기본 키: order_no", "Redis key는 sample 입니다.", "duplicate key value violates unique constraint", "API 키는 필수입니다.", "시크릿은 null입니다.", "API 키는 application.yml에서 읽습니다."])("AI의 답에서 비밀이 아닌 키와 정상 문장은 남긴다: %s", (text) => {
  expect(maskSecrets(text)).toBe(text);
});

test.each([
  [['@Value("hunter")', "private String password;"], ['@Value("***")', "private String password;"]],
  [['@Value("${sample.name:hunter}")', "private String password;"], ['@Value("${sample.name:***}")', "private String password;"]],
  [['@Value("hunter")', "", "// 설명", "@Deprecated", "private String apiKey;"], ['@Value("***")', "", "// 설명", "@Deprecated", "private String apiKey;"]],
  [['@Value("hunter")', "private String x; // 시크릿"], ['@Value("***")', "private String x; // 시크릿"]],
  [["@Value(", '    "hunter"', ")", "private String password;"], ["@Value(", '    "***"', ")", "private String password;"]],
  [["Client(", '    @Value("hunter")', "    String password,", '    @Value("sample")', "    String name) {"], ["Client(", '    @Value("***")', "    String password,", '    @Value("***")', "    String name) {"]],
  [['@field:Value("hunter")', "lateinit var password: String"], ['@field:Value("***")', "lateinit var password: String"]],
])("어노테이션 다음 줄에 비밀 이름이 와도 가린다: %j", (lines, masked) => {
  expect(maskSource(lines)).toEqual(masked);
});

test.each([
  [['@Value("${db.pass}")', "private String password;"]],
  [['@Value("sample")', "private String name;", "private String password;"]],
  [['@Column(name = "user_no")', "private String password;"]],
  [['@Query("select t from Sample t")', "Token findOne(String token);"]],
  [['String x = load("sample");', "private String password;"]],
])("어노테이션의 설정 이름과 관계없는 줄은 남긴다: %j", (lines) => {
  expect(maskSource(lines)).toEqual(lines);
});

test.each(["api key ", "비밀 키", "private Key ", "@A", "@A(", '@A("x")', "secret   "])("이름과 어노테이션을 찾아도 아주 긴 줄에서 금방 끝난다: %j", (part) => {
  const line = part.repeat(200_000 / part.length);
  for (const run of [() => maskSource([line, line, "String password;"]), () => maskSecrets(line.slice(0, 20_000)), () => maskSource([...Array(20_000).fill(part), "String password;"])]) {
    const started = performance.now();
    run();
    expect(performance.now() - started).toBeLessThan(1_000);
  }
});

const GONE = "*** (비밀일 수 있어 줄을 뺌)";
test.each(['"""', "'''"])("여러 줄 글의 뒤나 닫는 줄의 주석에 비밀 이름이 오면 여는 줄부터 닫는 줄까지 값을 가린다: %s", (q) => {
  const next = 'String name = "sample";';
  // 값이 여는 줄, 가운데 줄, 닫는 줄에 있을 때
  expect(maskSource([`if (${q}open`, "  middle", `  close${q}.equals(password)) return;`, next])).toEqual([GONE, GONE, GONE, next]);
  expect(maskSource([`if (${q}`, `  close${q}.equals(password)) return;`, next])).toEqual([`if (${q}`, GONE, next]);
  // 닫는 줄에 값이 없으면 닫는 줄은 남긴다.
  for (const tail of ["; // password", "; /* 비밀번호 */", ".trimIndent() // API Key", ".strip(); // 시크릿", ".equals(password);"]) {
    expect(maskSource([`String k = ${q}`, "  middle", "", `  ${q}${tail}`])).toEqual([`String k = ${q}`, GONE, "", `  ${q}${tail}`]);
    expect(maskSource([`String k = ${q}open`, `  close${q}${tail}`]).join()).not.toMatch(/open|close/);
    expect(maskSource([`String k = ${q}single${q}${tail}`])).toEqual([GONE]);
  }
  // 이름이 앞에 있는 모양은 전과 같다.
  expect(maskSource([`String password = ${q}`, "  middle", `  ${q};`, next])).toEqual([`String password = ${q}`, GONE, `  ${q};`, next]);
  // 닫히지 않은 글은 뒤에 이름이 나오면 어디까지가 값인지 모른다.
  expect(maskSource([`String k = ${q}open`, "  middle", "  ; // password"]).join()).not.toMatch(/open|middle/);
});

test.each([
  [['String sql = """', "    select id, name", "      from sample", '    """; // 주문 조회', 'String name = "sample";']],
  [['String sql = """select id', "      from sample", '    where id = 1""".formatted(id);']],
  [['val body = """', '    {"name": "sample", "count": 1}', '""".trimIndent() // 요청 본문']],
  [["def sql = '''", "    select id from sample", "'''.stripIndent() // 중복 키 확인"]],
  [['String sql = """', "    select id", "      from sample"]],
  [['String sql = """', "    select id from sample", '    """;', "String password = load();"]],
])("비밀 이름이 없는 여러 줄 글은 남긴다: %j", (lines) => {
  expect(maskSource(lines)).toEqual(lines);
});

test.each(['"""', '"""x""" // password ', '""" // password', "'''a", '""".equals(password)', 'x"""'])("여러 줄 글이 많거나 길어도 금방 끝난다: %j", (part) => {
  for (const lines of [Array(20_000).fill(part), ['a = """', ...Array(20_000).fill("password x"), '"""; // password'], ['a = """', part.repeat(200_000 / part.length), '"""; // password']]) {
    const started = performance.now();
    maskSource(lines);
    expect(performance.now() - started).toBeLessThan(1_000);
  }
});

test.each([
  [`connect("https://user:p'ss@host.example/x");`, 'connect("https://user:***@host.example/x");'],
  [`connect('https://user:p"ss@host.example/x');`, "connect('https://user:***@host.example/x');"],
  [String.raw`connect("https://user:p\"s',s@host.example/x");`, 'connect("https://user:***@host.example/x");'],
  [`connect("https://user:12'ss@host.example/x");`, 'connect("https://user:***@host.example/x");'],
  [`// https://user:p'ss@host.example/x`, "// https://user:***@host.example/x"],
  [`// 'https://user:p'ss@host.example/x'`, "// 'https://user:***@host.example/x'"],
  [`call("https://user:p'ss@host.example","a@b.example");`, `call("https://user:***@host.example","a@b.example");`],
  [`call("http://host:name","https://user:p'ss@host.example");`, `call("http://host:name","https://user:***@host.example");`],
])("주소의 비밀번호에 따옴표가 있어도 가리고, 감싼 따옴표에서 끝낸다: %s", (line, expected) => {
  expect(maskSource([line])).toEqual([expected]);
});

test.each([`call("http://host:name","a@b.example");`, `call("http://host:8080","a@b.example");`, `call('http://host:8080/x', 'a@b.example');`])("주소와 따로 적은 이메일은 남긴다: %s", (line) => {
  expect(maskSource([line])).toEqual([line]);
});

test.each([
  ["https://user:p'ss@host.example 입니다", "https://user:***@host.example 입니다"],
  [`원인은 https://user:p"s,s'x@host.example/app 접속 실패입니다.`, "원인은 https://user:***@host.example/app 접속 실패입니다."],
  [`"https://user:p'ss@host.example"에서 실패합니다.`, `"https://user:***@host.example"에서 실패합니다.`],
  [`"https://user:pass"@host.example" 확인`, `"https://user:***@host.example" 확인`],
  [`"https://user:p"가ss@host.example" 확인`, `"https://user:***@host.example" 확인`],
  [`'https://user:p'ss@host.example', 다시 확인`, "'https://user:***@host.example', 다시 확인"],
])("AI의 답에서도 주소의 비밀번호에 든 따옴표를 구분한다: %s", (text, expected) => {
  expect(maskSecrets(text)).toBe(expected);
});

test.each([`"://a:`, `"://a:"`, `'://a:x",`, `://a:'@`, `"x://a:b","`])("따옴표가 든 주소가 많아도 금방 끝난다: %j", (part) => {
  const line = part.repeat(200_000 / part.length);
  for (const run of [() => maskSource([line, `// ${line}`]), () => maskSecrets(line.slice(0, 20_000))]) {
    const started = performance.now();
    run();
    expect(performance.now() - started).toBeLessThan(1_000);
  }
});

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

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { writeChoice } from "./aws-choice";
import { parseCodeCommit } from "./codecommit";
import { fakeCodeCommit } from "./fake-codecommit";
import { parseGithub } from "./github";
import { connectedRepo, connectRepo, disconnectRepo, openRepo } from "./repo";

// AWS, GitHub, 자격 증명 저장소의 답만 흉내 내고 SDK는 실제로 돌린다.
const { fake, vault } = vi.hoisted(() => ({
  fake: { credentials: async (): Promise<object> => ({}) },
  vault: { items: new Map<string, string>(), broken: false },
}));
vi.mock("@napi-rs/keyring", () => ({
  Entry: class {
    name: string;
    constructor(service: string, account: string) {
      this.name = `${service}/${account}`;
    }
    at = () => {
      if (vault.broken) throw new Error("vault");
      return this.name;
    };
    getPassword = () => vault.items.get(this.at()) ?? null;
    setPassword = (value: string) => void vault.items.set(this.at(), value);
    deletePassword = () => vault.items.delete(this.at());
  },
}));
vi.mock("./aws", async (original) => ({
  ...(await original<typeof import("./aws")>()),
  credentialsFor: () => () => fake.credentials(),
}));

const URL_OF = (name: string, region = "us-east-1") => `https://git-codecommit.${region}.amazonaws.com/v1/repos/${name}`;
let home: string;
let server: Server;
let calls: { action: string; body: Record<string, string>; region?: string }[];
let answer: (action: string, body: Record<string, string>) => [number, object];

beforeAll(async () => {
  server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const action = String(request.headers["x-amz-target"]).split(".")[1];
    const body = JSON.parse(text);
    calls.push({ action, body, region: request.headers.authorization?.match(/\/([a-z0-9-]+)\/codecommit\//)?.[1] });
    const [status, reply] = answer(action, body);
    response.writeHead(status, { "content-type": "application/x-amz-json-1.1" }).end(JSON.stringify(reply));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "batchman-repo-"));
  for (const [name, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    AWS_REGION: "ap-northeast-1",
    AWS_ENDPOINT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    AWS_MAX_ATTEMPTS: "1",
  })) vi.stubEnv(name, value);
  vault.items.clear();
  vault.broken = false;
  fake.credentials = async () => ({ accessKeyId: "AKIAEXAMPLEEXAMPLE00", secretAccessKey: "sample" });
  calls = [];
  answer = fakeCodeCommit({ name: "Sample.app_1", files: { "src/A.java": "a" }, refs: { "refs/heads/main": "a".repeat(40) } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true });
});
const file = () => join(home, ".batchman", "repo.json");

test("CodeCommit 주소나 저장소 이름을 읽는다", () => {
  expect(parseCodeCommit(` ${URL_OF("Sample.app_1", "ap-northeast-2")} `, "us-east-1")).toEqual({ region: "ap-northeast-2", name: "Sample.app_1" });
  expect(parseCodeCommit(`${URL_OF("app", "us-gov-west-1")}/`, "us-east-1")).toEqual({ region: "us-gov-west-1", name: "app" });
  expect(parseCodeCommit("sample-app", "eu-west-1")).toEqual({ region: "eu-west-1", name: "sample-app" });
});

test.each([
  "", " ", "a/b", "sample app", "a".repeat(101), "app.git", "..", ".", URL_OF("app.git"), URL_OF("a/b"), URL_OF(""), `${URL_OF("app")}?x=1`, `${URL_OF("app")}#x`,
  URL_OF("app").replace("https", "http"), URL_OF("app", "evil.example/x"), URL_OF("app", "us-east-1.evil"), URL_OF("app", "US-EAST-1"), URL_OF("app", ""),
  "https://git-codecommit.us-east-1.amazonaws.com.evil.example/v1/repos/app", "https://user:pw@git-codecommit.us-east-1.amazonaws.com/v1/repos/app",
  "https://evil.example/v1/repos/app", "https://git-codecommit.us-east-1.amazonaws.com/v1/repos/%2e%2e", "ssh://git-codecommit.us-east-1.amazonaws.com/v1/repos/app", null, 3, {},
])("CodeCommit 저장소가 아닌 것은 거절하고 AWS에 묻지 않는다: %j", async (address) => {
  expect(parseCodeCommit(address, "us-east-1")).toBeNull();
  expect(await connectRepo("codecommit", address, "", undefined)).toEqual({ error: "address" });
  expect(calls).toEqual([]);
});

test("지금 AWS 로그인으로 코드를 읽을 수 있는지 확인하고 이 PC에만 적는다", async () => {
  expect(connectedRepo()).toBeNull();
  expect(await connectRepo("codecommit", URL_OF("Sample.app_1"), "", undefined)).toEqual({ ok: true });
  expect(connectedRepo()).toMatchObject({ kind: "codecommit", region: "us-east-1", name: "Sample.app_1" });
  expect(calls).toEqual([
    { action: "GetRepository", body: { repositoryName: "Sample.app_1" }, region: "us-east-1" },
    { action: "GetFolder", body: { repositoryName: "Sample.app_1", commitSpecifier: "refs/heads/main", folderPath: "/" }, region: "us-east-1" },
  ]);
  expect(readdirSync(join(home, ".batchman"))).toEqual(["repo.json"]);
  // 이름만 적으면 앱의 리전을 쓴다.
  await connectRepo("codecommit", "Sample.app_1", "", connectedRepo()!.id);
  expect(calls.at(-1)!.region).toBe("ap-northeast-1");
});

const refuse = (type: string) => (): [number, object] => [400, { __type: type, message: "arn:aws:iam::123456789012:user/x" }];
test.each([
  ["없음", "notfound", refuse("RepositoryDoesNotExistException")],
  ["권한 없음", "denied", refuse("AccessDeniedException")],
  ["암호화 키 권한 없음", "denied", refuse("EncryptionKeyAccessDeniedException")],
  ["로그인 만료", "aws", refuse("ExpiredTokenException")],
  ["빈 저장소", "empty", (action: string): [number, object] => (action === "GetRepository" ? [200, { repositoryMetadata: { repositoryName: "other" } }] : [500, {}])],
  ["커밋 없음", "empty", (action: string): [number, object] => (action === "GetRepository" ? [200, { repositoryMetadata: { defaultBranch: "main" } }] : refuse("CommitDoesNotExistException")())],
  ["모르는 오류", "failed", refuse("SomethingException")],
])("%s: 이유만 알리고 쓰던 연결은 그대로 둔다", async (_, error, reply) => {
  await connectRepo("codecommit", "Sample.app_1", "", undefined);
  const before = readFileSync(file(), "utf8");
  answer = reply;
  const result = await connectRepo("codecommit", "other", "", connectedRepo()!.id);
  expect(result).toEqual({ error });
  expect(readFileSync(file(), "utf8")).toBe(before);
  expect(JSON.stringify([result, vi.mocked(console.error).mock.calls])).not.toMatch(/arn:|123456789012/);
});

test("AWS에 닿지 못하거나, 연결을 끊어 뒀거나, 자격 증명이 끝없이 걸리면 그렇게 알린다", async () => {
  vi.stubEnv("AWS_ENDPOINT_URL", "http://127.0.0.1:1");
  expect(await connectRepo("codecommit", "Sample.app_1", "", undefined)).toEqual({ error: "unreachable" });
  const { timeout } = AbortSignal;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout.call(AbortSignal, Math.min(ms, 50)));
  fake.credentials = () => new Promise(() => {});
  expect(await connectRepo("codecommit", "Sample.app_1", "", undefined)).toEqual({ error: "unreachable" });
  writeChoice({ id: "11111111-1111-4111-8111-111111111111", method: "none" });
  expect(await connectRepo("codecommit", "Sample.app_1", "", undefined)).toEqual({ error: "aws" });
  expect(calls).toEqual([]);
});

test("화면에서 본 연결이 아니면 바꾸지도 끊지도 않고, 끊으면 파일을 지운다", async () => {
  await connectRepo("codecommit", "Sample.app_1", "", undefined);
  expect(await disconnectRepo("다른 값")).toEqual({ error: "changed" });
  expect(await connectRepo("codecommit", "Sample.app_1", "", undefined)).toEqual({ error: "changed" });
  expect(await disconnectRepo(connectedRepo()!.id)).toEqual({ ok: true });
  expect([connectedRepo(), existsSync(file())]).toEqual([null, false]);
});

test.each(["{", "null", '{"id":"x"}', '{"id":"11111111-1111-4111-8111-111111111111","kind":"codecommit","region":"evil.example/","name":"app"}', '{"id":"11111111-1111-4111-8111-111111111111","kind":"github","name":"../x","token":false}'])(
  "파일의 모양이 틀리면 연결하지 않은 것으로 보고 다시 연결할 수 있다: %s",
  async (broken) => {
    await connectRepo("codecommit", "Sample.app_1", "", undefined);
    writeFileSync(file(), broken);
    expect(connectedRepo()).toBeNull();
    expect(await connectRepo("codecommit", "Sample.app_1", "", undefined)).toEqual({ ok: true });
  },
);

const TOKEN = `github_pat_${"a1".repeat(20)}`;
type Call = { url: string; headers: Record<string, string>; init: RequestInit };
/** GitHub의 답을 정하고, 받은 요청을 모은다. */
function github(reply: (path: string) => Response) {
  const got: Call[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    got.push({ url: String(url), headers: init.headers as Record<string, string>, init });
    return reply(new URL(url).pathname);
  });
  return got;
}
const fine = (path: string) => (path.includes("/commits/") ? new Response("c".repeat(40)) : Response.json({ full_name: "Sample-Org/sample.app", default_branch: "main" }));

test.each([
  ["https://github.com/sample-org/sample.app", "sample-org/sample.app"],
  [" https://github.com/sample-org/sample_app.git ", "sample-org/sample_app"],
  ["https://github.com/sample-org/app/", "sample-org/app"],
  ["sample-org/app", "sample-org/app"],
])("GitHub 주소를 읽는다: %s", (address, name) => {
  expect(parseGithub(address)).toBe(name);
});

test.each([
  "", "app", "a/b/c", "http://github.com/a/b", "https://github.com.evil.example/a/b", "https://evil.example/a/b", "https://user:pw@github.com/a/b", "https://github.com/a/b/tree/main",
  "https://github.com/a/b?x=1", "https://github.com/a/b#c", "git@github.com:a/b.git", "a/..", "a/.", "../b", "-a/b", "a/b%2f..", "a/b c", "a/.git", null, 3, {},
])("GitHub 저장소가 아닌 것은 거절한다: %j", async (address) => {
  const got = github(fine);
  expect(await connectRepo("github", address, "", undefined)).toEqual({ error: "address" });
  expect(got).toEqual([]);
});

test("GitHub 공개 저장소는 토큰 없이 정해진 주소만 읽어 확인한다", async () => {
  const got = github(fine);
  expect(await connectRepo("github", "sample-org/Sample.app", "", undefined)).toEqual({ ok: true });
  expect(connectedRepo()).toMatchObject({ kind: "github", name: "Sample-Org/sample.app", token: false });
  expect(got.map(({ url }) => url)).toEqual([
    "https://api.github.com/repos/sample-org/Sample.app",
    // 코드를 읽을 권한까지 있는지 본다.
    "https://api.github.com/repos/Sample-Org/sample.app/commits/heads/main",
  ]);
  for (const { headers, init } of got) {
    expect(headers).not.toHaveProperty("authorization");
    expect(init.redirect).toBe("manual");
    expect(init.method ?? "GET").toBe("GET");
  }
  expect([vault.items.size, calls.length]).toEqual([0, 0]);
});

test("토큰은 자격 증명 저장소에만 두고, 그 연결로 읽을 때만 쓴다", async () => {
  const got = github(fine);
  expect(await connectRepo("github", "sample-org/app", ` ${TOKEN} `, undefined)).toEqual({ ok: true });
  expect(readFileSync(file(), "utf8")).not.toContain(TOKEN);
  expect([...vault.items.keys()]).toEqual(["batchman/github-token"]);
  await (await openRepo(connectedRepo()!)).resolve(null, new AbortController().signal);
  expect(got.length).toBeGreaterThan(2);
  expect(got.every(({ headers }) => headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
  await expect(openRepo({ ...connectedRepo()!, id: "11111111-1111-4111-8111-111111111111" })).rejects.toMatchObject({ reason: "token" });
});

const status = (code: number, headers = {}) => () => new Response("", { status: code, headers });
test.each([
  ["없거나 볼 수 없음", "notfound", status(404)],
  ["다른 주소로 옮겨짐", "notfound", status(301, { location: "https://evil.example/" })],
  ["토큰이 틀림", "token", status(401)],
  ["권한 없음", "denied", status(403)],
  ["횟수 제한", "limited", status(403, { "x-ratelimit-remaining": "0" })],
  ["횟수 제한 429", "limited", status(429)],
  ["빈 저장소", "empty", (path: string) => (path.includes("/commits/") ? new Response("", { status: 409 }) : fine(path))],
  ["코드를 읽을 권한이 없음", "denied", (path: string) => (path.includes("/commits/") ? new Response("", { status: 403 }) : fine(path))],
  ["GitHub 장애", "unreachable", status(502)],
  ["네트워크 끊김", "unreachable", () => { throw new TypeError(`fetch failed ${TOKEN}`); }],
  ["모양이 다른 답", "failed", () => Response.json({ full_name: "../x", default_branch: 1 })],
])("GitHub %s: 이유만 알리고 쓰던 연결은 그대로 둔다", async (_, error, reply) => {
  await connectRepo("codecommit", "Sample.app_1", "", undefined);
  const before = readFileSync(file(), "utf8");
  github(reply);
  const result = await connectRepo("github", "other/app", TOKEN, connectedRepo()!.id);
  expect(result).toEqual({ error });
  expect([readFileSync(file(), "utf8"), vault.items.size]).toEqual([before, 0]);
  expect(JSON.stringify([result, vi.mocked(console.error).mock.calls])).not.toContain(TOKEN);
});

test("토큰의 모양이 아니면 보내지 않고, 모르는 종류는 거절한다", async () => {
  const got = github(fine);
  for (const token of ["짧음", `${"a".repeat(30)}\r\nx: y`, 3]) expect(await connectRepo("github", "sample-org/app", token, undefined)).toEqual({ error: "token" });
  for (const kind of ["gitlab", null]) expect(await connectRepo(kind, "sample-org/app", "", undefined)).toEqual({ error: "address" });
  expect(got).toEqual([]);
});

test("다른 저장소로 바꾸거나 끊으면 토큰을 지우고, 못 지우면 그대로 둔다", async () => {
  github(fine);
  await connectRepo("github", "sample-org/app", TOKEN, undefined);
  const id = connectedRepo()!.id;
  vault.broken = true;
  expect(await connectRepo("codecommit", "Sample.app_1", "", id)).toEqual({ error: "vault" });
  expect(await disconnectRepo(id)).toEqual({ error: "vault" });
  expect(connectedRepo()!.id).toBe(id);
  vault.broken = false;
  expect(await connectRepo("codecommit", "Sample.app_1", "", id)).toEqual({ ok: true });
  expect(vault.items.size).toBe(0);

  await connectRepo("github", "sample-org/app", TOKEN, connectedRepo()!.id);
  expect(vault.items.size).toBe(1);
  // 파일이 깨져 토큰이 있는지 몰라도 다시 연결할 때 지운다.
  writeFileSync(file(), "{");
  await connectRepo("codecommit", "Sample.app_1", "", undefined);
  expect(vault.items.size).toBe(0);
});

test("연결을 끊거나 바꾸면 이미 연 저장소로도 더 읽지 않는다", async () => {
  const signal = new AbortController().signal;
  const got = github(fine);
  await connectRepo("github", "sample-org/app", TOKEN, undefined);
  const first = await openRepo(connectedRepo()!);
  await first.resolve(null, signal);
  expect(await disconnectRepo(connectedRepo()!.id)).toEqual({ ok: true });
  got.length = 0;
  await expect(first.resolve("a1b2c3d", signal)).rejects.toMatchObject({ reason: "changed" });
  await expect(first.find("c".repeat(40), "com/sample/A.java", signal)).rejects.toMatchObject({ reason: "changed" });
  expect(got).toEqual([]);

  await connectRepo("codecommit", "Sample.app_1", "", undefined);
  const second = await openRepo(connectedRepo()!);
  await connectRepo("github", "sample-org/app", "", connectedRepo()!.id);
  calls.length = 0;
  await expect(second.resolve(null, signal)).rejects.toMatchObject({ reason: "changed" });
  await expect(second.read("c".repeat(40), "A.java", signal)).rejects.toMatchObject({ reason: "changed" });
  expect(calls).toEqual([]);
});

test("동시에 연결하거나 끊어도 토큰과 연결이 어긋나지 않고, 늦은 쪽은 바뀌었다고 알린다", async () => {
  github((path) => (path.includes("/commits/") ? new Response("c".repeat(40)) : Response.json({ full_name: path.slice("/repos/".length), default_branch: "main" })));
  const other = `github_pat_${"b2".repeat(20)}`;
  for (let i = 0; i < 20; i++) {
    const id = connectedRepo()?.id;
    const results = await Promise.all([connectRepo("github", "sample-org/one", TOKEN, id), connectRepo("github", "sample-org/two", other, id)]);
    expect(results).toEqual(expect.arrayContaining([{ ok: true }, { error: "changed" }]));
    const repo = connectedRepo()!;
    await expect(openRepo(repo)).resolves.toBeDefined();
    expect(JSON.parse(vault.items.get("batchman/github-token")!)).toEqual({ id: repo.id, token: "name" in repo && repo.name === "sample-org/one" ? TOKEN : other });
  }
  const { id } = connectedRepo()!;
  const both = await Promise.all([disconnectRepo(id), connectRepo("github", "sample-org/one", TOKEN, id)]);
  expect(both).toEqual([{ ok: true }, { error: "changed" }]);
  expect([connectedRepo(), vault.items.size]).toEqual([null, 0]);
});

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { askRecently, checkAws, currentLogin, forgetAws, getAwsStatus, isSeen } from "./aws";
import { varsOf } from "./env-vars";
import { ENVS } from "./envs";
import { type AccountLogin, keyEntryOf, readChoice, saveKey, writeChoice } from "./aws-choice";

const { guard, team } = vi.hoisted(() => ({
  guard: { local: true, user: { email: "user@example.com", name: "홍길동" } as object | null },
  team: { error: undefined as object | undefined },
}));
vi.mock("./local", () => ({ isLocalRequest: async () => guard.local }));
vi.mock("./auth", () => ({ getAllowedUser: async () => guard.user }));
// 설정은 환경 변수로 흉내 낸다. 읽는 것은 `team-env.test.ts`가 본다.
vi.mock("./team-env", () => ({ teamEnv: async () => team.error ?? { vars: varsOf(process.env), left: new AbortController().signal } }));
vi.mock("@napi-rs/keyring", () => {
  const saved = new Map<string, string>();
  return {
    Entry: class {
      constructor(
        _: string,
        private name: string,
      ) {}
      getPassword = () => saved.get(this.name) ?? null;
      setPassword = (value: string) => void saved.set(this.name, value);
      deletePassword = () => saved.delete(this.name);
    },
  };
});

const fail = (name: string, message = "", extra = {}) =>
  Object.assign(new Error(message), { name, ...extra });

const IDENTITY = {
  Account: "123456789012",
  Arn: "arn:aws:sts::123456789012:x",
  UserId: "AROAEXAMPLE:x",
  $metadata: {},
};
const [, QA, LIVE] = ENVS;
const OTHER = "222222222222";
const TARGET = { account: IDENTITY.Account, region: "us-east-1" };
const section = (name: string, account = IDENTITY.Account) =>
  `[profile ${name}]\nsso_start_url = https://sso.example.com/start\nsso_region = us-east-1\nsso_account_id = ${account}\nsso_role_name = Sample\n`;
const configure = (...sections: string[]) => writeFileSync(join(home, ".aws", "config"), sections.join(""));
const CHOICE = "11111111-1111-4111-8111-111111111111";
/** 한 계정에서만 고른 것으로 적는다. */
const pick = (login: AccountLogin, account = IDENTITY.Account) => writeChoice({ id: CHOICE, accounts: { [account]: login } });
/** 저장한 키와 짝짓는 값. 화면이 보내는 `CHOICE`와 다르다. */
const PAIR = CHOICE.replaceAll("1", "3");
type Ask = NonNullable<Parameters<typeof getAwsStatus>[0]>;
const answer = (identity: object) => vi.fn<Ask>((_, __, done) => done(null, { $metadata: {}, ...identity }));
const refuse = (error: Error) => vi.fn<Ask>((_, __, done) => done(error));

let logged: unknown[][];
let home: string;
beforeEach(() => {
  // 이 PC에서 고른 로그인을 읽지 않는다.
  home = mkdtempSync(join(tmpdir(), "batchman-home-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  guard.local = true;
  guard.user = { email: "user@example.com" };
  mkdirSync(join(home, ".aws"));
  configure(section("sample-profile"), section("sample-live", OTHER));
  team.error = undefined;
  vi.stubEnv("AWS_CONFIG_FILE", undefined);
  vi.stubEnv("AWS_PROFILE", "sample-live"); // 이 변수는 보지 않는다.
  vi.stubEnv("AWS_REGION", "us-east-1");
  for (const key of ["QD", "QA", "LIVE"]) vi.stubEnv(`BATCH_${key}_ACCOUNT`, undefined);
  vi.stubEnv("BATCH_QA_ACCOUNT", IDENTITY.Account);
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
});

afterEach(() => rmSync(home, { recursive: true }));

test("호출에 성공하면 연결됨이고, 상태와 프로필 이름 말고는 아무것도 돌려주지 않는다", async () => {
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask, QA)).toEqual({ state: "connected", method: null, name: "sample-profile" });
  expect(ask).toHaveBeenCalledWith({ sso: "sample-profile" }, "us-east-1", expect.any(Function));
});

test.each(["Account", "Arn", "UserId"])("답에 %s가 없으면 확인 실패", async (field) => {
  expect((await getAwsStatus(answer({ ...IDENTITY, [field]: undefined }), QA))?.state).toBe("failed");
});

test.each(["Account", "Arn", "UserId"])("답의 %s가 공백뿐이면 확인 실패", async (field) => {
  expect((await getAwsStatus(answer({ ...IDENTITY, [field]: " \t" }), QA))?.state).toBe("failed");
});

test.each([
  ["로그인 만료", fail("CredentialsProviderError", "The SSO session associated with this profile has expired.")],
  ["프로필 없음", fail("CredentialsProviderError", "Could not resolve credentials using profile: [x]")],
  ["설정 없음", fail("CredentialsProviderError", "Could not load credentials from any providers")],
  ["만료된 임시 키", fail("ExpiredToken")],
  ["만료된 임시 키", fail("ExpiredTokenException")],
  ["지워진 키", fail("InvalidClientTokenId")],
  ["틀린 비밀 키", fail("SignatureDoesNotMatch")],
])("%s → 연결 안 됨", async (_, error) => {
  expect(await getAwsStatus(refuse(error), QA)).toEqual({
    state: "disconnected",
    method: null,
    name: "sample-profile",
  });
});

test.each([
  ["시간 초과", fail("TimeoutError")],
  ["이름을 찾지 못함", fail("Error", "getaddrinfo ENOTFOUND sts.example.com", { code: "ENOTFOUND" })],
  // SDK는 SSO 로그인 중 난 네트워크 오류도 자격 증명 오류로 감싼다.
  ["감싸인 네트워크 오류", fail("CredentialsProviderError", "Error: getaddrinfo ENOTFOUND portal.sso.example.com")],
  ["감싸인 시간 초과", fail("CredentialsProviderError", "TimeoutError: connection timed out")],
  ["요청이 많음", fail("Throttling")],
  ["AWS 장애", fail("ServiceUnavailable")],
])("%s → 확인 실패", async (_, error) => {
  expect((await getAwsStatus(refuse(error), QA))?.state).toBe("failed");
});

test("응답이 없으면 기다리다 확인 실패로 끝낸다", async () => {
  vi.useFakeTimers();
  const status = checkAws({ sso: "x" }, TARGET, () => {});
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await status).toBe("failed");
  vi.useRealTimers();
});

test("오류의 계정 정보를 돌려주지도 서버 로그에 남기지도 않는다", async () => {
  const secret = "arn:aws:sts::123456789012:assumed-role/x AKIAEXAMPLE";
  for (const name of ["ServiceUnavailable", "ExpiredToken"]) {
    const status = await getAwsStatus(refuse(fail(name, secret)), QA);
    expect(JSON.stringify([status, logged])).not.toMatch(/123456789012|AKIA|arn:/);
  }
});

test.each([
  ["가드가 꺼져 있으면", { local: false }],
  ["허용된 사람이 아니면", { user: null }],
])("%s AWS를 부르지 않고 아무것도 돌려주지 않는다", async (_, closed) => {
  Object.assign(guard, closed);
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask, QA)).toBeNull();
  expect(ask).not.toHaveBeenCalled();
});

test("환경마다 자기 계정의 프로필을 찾아 쓰고, AWS_PROFILE은 보지 않는다", async () => {
  vi.stubEnv("BATCH_LIVE_ACCOUNT", OTHER);
  expect(currentLogin(IDENTITY.Account)).toMatchObject({ method: null, name: "sample-profile", source: { sso: "sample-profile" } });
  expect(currentLogin(OTHER)).toMatchObject({ name: "sample-live", source: { sso: "sample-live" } });
  // 라이브 프로필을 골랐던 PC도 다른 계정에는 그것을 쓰지 않는다.
  pick({ method: "sso", profiles: ["sample-live"] }, OTHER);
  expect(currentLogin(IDENTITY.Account)).toMatchObject({ method: null, name: "sample-profile", source: { sso: "sample-profile" } });
  expect(await getAwsStatus(answer({ ...IDENTITY, Account: OTHER }), LIVE)).toEqual({ state: "connected", method: "sso", name: "sample-live", id: CHOICE });
});

test("맞는 프로필이 여러 개면 고른 것만 쓰고, 고르지 않았으면 AWS에 묻지 않는다", async () => {
  configure(section("sample-a"), section("sample-b"), section("sample-live", OTHER));
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask, QA)).toEqual({ state: "disconnected", method: null, name: null, profiles: "many" });
  expect(ask).not.toHaveBeenCalled();
  pick({ method: "sso", profiles: ["sample-b"] });
  expect(await getAwsStatus(ask, QA)).toEqual({ state: "connected", method: "sso", name: "sample-b", id: CHOICE, profiles: "many" });
  // AWS가 받아들이지 않아도 다른 것이 있다고 알린다. 하나뿐이거나 Key로 로그인했으면 알리지 않는다.
  expect(await getAwsStatus(refuse(fail("CredentialsProviderError")), QA)).toEqual({ state: "disconnected", method: "sso", name: "sample-b", id: CHOICE, profiles: "many" });
  expect(currentLogin(OTHER).profiles).toBeUndefined();
  expect(currentLogin(IDENTITY.Account, { id: CHOICE, accounts: { [IDENTITY.Account]: { id: PAIR, method: "key", last4: "ABCD" } } }).profiles).toBeUndefined();
  // 예전 모양의 파일에 적힌 것도 고른 것으로 본다.
  writeFileSync(join(home, ".batchman", "aws-login.json"), JSON.stringify({ id: CHOICE, method: "sso", profile: "sample-a" }));
  expect(currentLogin(IDENTITY.Account).source).toEqual({ sso: "sample-a" });
});

test("맞는 프로필이 없으면 다른 프로필로 넘어가지 않는다", async () => {
  configure(section("sample-live", OTHER), "[default]\naws_access_key_id = AKIAEXAMPLE\naws_secret_access_key = example\n");
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask, QA)).toEqual({ state: "disconnected", method: null, name: null, profiles: "none" });
  pick({ method: "sso", profiles: ["sample-live"] });
  expect(await getAwsStatus(ask, QA)).toMatchObject({ state: "disconnected", name: null, profiles: "none" });
  expect(ask).not.toHaveBeenCalled();
});

test.each([
  ["읽지 못함", { error: "unread" }, "failed", "unread"],
  ["표가 없음", { error: "sql" }, "failed", "sql"],
  ["계정 번호가 없음", undefined, "disconnected", "account"],
])("설정을 %s: AWS에 묻지 않고 이유를 알린다. 어느 계정인지 모르므로 로그인도 보이지 않는다", async (_, error, state, setup) => {
  team.error = error;
  vi.stubEnv("BATCH_QA_ACCOUNT", "1234");
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask, QA)).toEqual({ state, method: null, name: null, setup });
  pick({ id: PAIR, method: "key", last4: "ABCD" });
  expect(await getAwsStatus(ask, QA)).toEqual({ state, method: null, name: null, id: CHOICE, setup });
  expect(ask).not.toHaveBeenCalled();
});

test("Key로 로그인했으면 SSO 프로필이 있어도 그 키로만 보고, 계정이 다른 환경은 자기 로그인을 쓴다", async () => {
  vi.stubEnv("BATCH_QD_ACCOUNT", IDENTITY.Account);
  vi.stubEnv("BATCH_LIVE_ACCOUNT", OTHER);
  pick({ id: PAIR, method: "key", last4: "ABCD" });
  const ask = vi.fn<Ask>((source, _, done) => done(null, { ...IDENTITY, Account: typeof source === "function" ? IDENTITY.Account : OTHER }));
  const KEY = { method: "key", name: "****ABCD", id: CHOICE };
  const status = await Promise.all(ENVS.map((env) => getAwsStatus(ask, env)));
  expect(status).toEqual([{ state: "connected", ...KEY }, { state: "connected", ...KEY }, { state: "connected", method: null, name: "sample-live", id: CHOICE }]);
  // 짝짓는 값과 계정 번호는 내보내지 않는다.
  expect(JSON.stringify([status, logged])).not.toMatch(/3{8}|2{12}|123456789012/);
  // SSO 프로필이 하나도 없어도 된다.
  rmSync(join(home, ".aws", "config"));
  expect(await getAwsStatus(ask, QA)).toEqual({ state: "connected", ...KEY });
});

test("고른 방식과 id로 화면에서 본 그 계정의 로그인인지 안다", () => {
  const seen = (one: object, account = IDENTITY.Account) => isSeen(one, readChoice(), account);
  pick({ method: "sso", profiles: [] });
  // 이름은 쓸 때마다 계정으로 다시 찾는다.
  for (const name of ["sample-other", "sample-profile"]) expect(seen({ method: "sso", name, id: CHOICE })).toBe(true);
  expect([seen({ method: "sso", id: "x" }), seen({ method: null, id: CHOICE }), seen({}), seen({ method: "sso", id: CHOICE }, OTHER)]).toEqual([false, false, false, false]);
  expect(seen({ method: null, id: CHOICE }, OTHER)).toBe(true);
  pick({ id: PAIR, method: "key", last4: "ABCD" });
  expect([seen({ method: "key", name: "****ABCD", id: CHOICE }), seen({ method: "key", name: "****OLD1", id: CHOICE }), seen({ method: "key", name: "****ABCD", id: PAIR })]).toEqual([true, false, false]);
});

test("계정이 다르면 연결됨이라고 하지 않고, 계정 번호는 내보내지 않는다", async () => {
  const other = answer({ ...IDENTITY, Account: OTHER });
  const status = await getAwsStatus(other, QA);
  expect(status?.state).toBe("mismatch");
  expect(await checkAws({ sso: "x" }, TARGET, other)).toBe("mismatch");
  expect(await checkAws({ sso: "x" }, TARGET, answer(IDENTITY))).toBe("connected");
  expect(JSON.stringify([status, logged])).not.toMatch(/2{12}|123456789012/);
});

test.each(["끊음", "깨진 파일"])("연결을 끊었으면 맞는 프로필이 있어도 다시 쓰지 않는다: %s", async (how) => {
  pick({ method: "none" });
  if (how === "깨진 파일") writeFileSync(join(home, ".batchman", "aws-login.json"), "{");
  const ask = answer(IDENTITY);
  const seen = how === "깨진 파일" ? { id: "", keyLeft: true } : { id: CHOICE };
  expect(await getAwsStatus(ask, QA)).toEqual({ state: "disconnected", method: null, name: null, ...seen });
  expect(ask).not.toHaveBeenCalled();
});

test.each([
  { id: CHOICE, method: "key", last4: "AKIAEXAMPLEEXAMPABCD" },
  { id: CHOICE, method: "key", last4: "ABC" },
  { id: CHOICE, method: "key", last4: "AB\nD" },
  { id: CHOICE, method: "key", last4: ["ABCD"] },
  { id: CHOICE, method: "sso", profile: "" },
  { id: CHOICE, method: "sso", profile: "a\nb" },
  { id: CHOICE, method: "sso", profile: { a: 1 } },
  { id: CHOICE, method: "sso", profiles: "a" },
  { id: CHOICE, method: "sso", profiles: ["a", "a\nb"] },
  { id: CHOICE, method: "other" },
  { method: "sso", profile: "chosen" },
  { id: "AKIAEXAMPLEEXAMPABCD", method: "sso", profile: "chosen" },
  null,
])("모양이 틀린 선택 파일은 끊긴 것으로 보고 내용을 돌려주지 않는다: %j", async (choice) => {
  pick({ method: "none" });
  writeFileSync(join(home, ".batchman", "aws-login.json"), JSON.stringify(choice));
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask, QA)).toEqual({ state: "disconnected", method: null, name: null, id: "", keyLeft: true });
  expect(ask).not.toHaveBeenCalled();
});

test("선택 파일을 읽지 못하면 맞는 프로필로 넘어가지 않고 연결 안 됨", async () => {
  mkdirSync(join(home, ".batchman", "aws-login.json"), { recursive: true }); // 폴더라서 읽을 수 없다.
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask, QA)).toEqual({ state: "disconnected", method: null, name: null });
  expect(ask).not.toHaveBeenCalled();
});

// 실제 SDK를 이 PC에 띄운 가짜 AWS에 붙인다.
describe("SDK로 확인", () => {
  const OK = `<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult>
    <Arn>${IDENTITY.Arn}</Arn><UserId>${IDENTITY.UserId}</UserId><Account>${IDENTITY.Account}</Account>
    </GetCallerIdentityResult></GetCallerIdentityResponse>`;
  const ENTRY = keyEntryOf(IDENTITY.Account);
  const KEYS = { AccessKeyId: "AKIAEXAMPLE", SecretAccessKey: "example", Token: "example" };
  const dir = mkdtempSync(join(tmpdir(), "batchman-aws-"));
  let server: Server;
  let sts: string;
  /** `sts`보다 먼저 차례로 내보낼 답. */
  let first: [status: number, body: string][];
  let asked: string[];

  beforeAll(async () => {
    server = createServer((request, response) => {
      asked.push(request.url!);
      // 서버 역할을 물으면 언제나 쓸 수 있는 키를 준다.
      if (request.url === "/sts/") {
        const [status, body] = first.shift() ?? [200, sts];
        response.writeHead(status).end(body);
      }
      else if (request.url!.startsWith("/sso/")) {
        const roleCredentials = { accessKeyId: "ASIAEXAMPLE", secretAccessKey: "example", sessionToken: "example", expiration: Date.now() + 3_600_000 };
        response.setHeader("content-type", "application/json").end(JSON.stringify({ roleCredentials }));
      }
      else response.setHeader("content-type", "application/json").end(JSON.stringify(KEYS));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    // 같은 이름의 고정 키가 있다.
    writeFileSync(join(dir, "credentials"), "[sample-profile]\naws_access_key_id = AKIAEXAMPLE\naws_secret_access_key = example\n");
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true });
  });

  beforeEach(() => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    asked = [];
    sts = OK;
    first = [];
    vi.stubEnv("AWS_ENDPOINT_URL_STS", `${url}/sts/`);
    vi.stubEnv("AWS_ENDPOINT_URL_SSO", `${url}/sso`);
    vi.stubEnv("AWS_SHARED_CREDENTIALS_FILE", join(dir, "credentials"));
    // 환경 변수의 키와 서버의 역할은 있어도 쓰지 않는다.
    vi.stubEnv("AWS_ACCESS_KEY_ID", "AKIAEXAMPLE");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "example");
    vi.stubEnv("AWS_CONTAINER_CREDENTIALS_FULL_URI", `${url}/container`);
    vi.stubEnv("AWS_EC2_METADATA_SERVICE_ENDPOINT", url);
    vi.stubEnv("AWS_EC2_METADATA_DISABLED", "false");
    // 이 PC에 있으면 가짜 AWS를 벗어나거나 요청 횟수와 경고가 달라진다.
    for (const name of ["AWS_IGNORE_CONFIGURED_ENDPOINT_URLS", "AWS_MAX_ATTEMPTS", "AWS_SDK_UA_APP_ID"]) vi.stubEnv(name, undefined);
  });
  afterEach(() => void vi.unstubAllEnvs());

  function signIn() {
    const cache = join(home, ".aws", "sso", "cache");
    mkdirSync(cache, { recursive: true });
    writeFileSync(
      join(cache, `${createHash("sha1").update("https://sso.example.com/start").digest("hex")}.json`),
      JSON.stringify({ accessToken: "example", expiresAt: new Date(Date.now() + 3_600_000).toISOString() }),
    );
  }

  test("SSO로 로그인하지 않았으면 같은 이름의 고정 키, 환경 변수의 키, 서버의 역할로 넘어가지 않는다", async () => {
    expect(await getAwsStatus(undefined, QA)).toEqual({ state: "disconnected", method: null, name: "sample-profile" });
    expect(asked).toEqual([]);
  });

  test("SSO로 로그인했으면 SSO에서 받은 자격 증명으로 물어본다", async () => {
    signIn();
    expect(await getAwsStatus(undefined, QA)).toEqual({ state: "connected", method: null, name: "sample-profile" });
    expect(asked).toEqual([expect.stringMatching(/^\/sso\/federation\/credentials/), "/sts/"]);
  });

  test("저장한 키로 물어보고 끝 4자리만 돌려준다", async () => {
    pick({ id: PAIR, method: "key", last4: "ABCD" });
    expect(await getAwsStatus(undefined, QA)).toEqual({ state: "disconnected", method: "key", name: "****ABCD", id: CHOICE });
    expect(asked).toEqual([]);

    await saveKey(ENTRY, PAIR, { accessKeyId: "AKIAEXAMPLEEXAMPABCD", secretAccessKey: "example" });
    expect(await getAwsStatus(undefined, QA)).toEqual({ state: "connected", method: "key", name: "****ABCD", id: CHOICE });
    expect(asked).toEqual(["/sts/"]);
  });

  test("저장된 키가 화면에 보이는 키와 다르면 쓰지 않는다", async () => {
    pick({ id: PAIR, method: "key", last4: "OLD1" });
    await saveKey(ENTRY, PAIR, { accessKeyId: "AKIAEXAMPLEEXAMPABCD", secretAccessKey: "example" });
    expect(await getAwsStatus(undefined, QA)).toEqual({ state: "disconnected", method: "key", name: "****OLD1", id: CHOICE });
    expect(asked).toEqual([]);

    // 끝 4자리가 같아도 다른 때에 저장한 키다.
    pick({ id: PAIR, method: "key", last4: "ABCD" });
    await saveKey(ENTRY, CHOICE.replaceAll("1", "2"), { accessKeyId: "AKIAEXAMPLEEXAMPABCD", secretAccessKey: "example" });
    expect((await getAwsStatus(undefined, QA))?.state).toBe("disconnected");
    expect(asked).toEqual([]);
  });

  test("화면은 통한 신원만 잠깐 다시 쓰고, 실패했거나 로그인을 바꾸면 바로 새로 묻는다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    forgetAws();
    signIn();
    const sts = () => asked.filter((url) => url === "/sts/").length;
    const SOURCE = { sso: "sample-profile" };
    const look = async () => [await checkAws(SOURCE, TARGET, askRecently), sts()];
    first = [[403, "<ErrorResponse><Error><Code>InvalidClientTokenId</Code></Error></ErrorResponse>"]];
    expect(await look()).toEqual(["disconnected", 1]);
    expect(await look()).toEqual(["connected", 2]);
    expect(await look()).toEqual(["connected", 2]);
    // 같은 신원이라도 계정은 볼 때마다 대조한다.
    expect([await checkAws(SOURCE, { ...TARGET, account: OTHER }, askRecently), sts()]).toEqual(["mismatch", 2]);
    // 수집처럼 AWS를 읽기 전의 확인은 다시 쓰지 않는다.
    expect([await checkAws(SOURCE, TARGET), sts()]).toEqual(["connected", 3]);
    forgetAws();
    expect(await look()).toEqual(["connected", 4]);
    vi.setSystemTime(Date.now() + 20_001);
    expect(await look()).toEqual(["connected", 5]);
    // 오류는 아니지만 신원이 빠진 답도 기억하지 않는다.
    for (const broken of ["", "<html><body>점검 중</body></html>", OK.replace(IDENTITY.Arn!, " ")]) {
      forgetAws();
      const before = sts();
      first = [[200, broken]];
      expect(await look()).toEqual(["failed", before + 1]);
      expect(await look()).toEqual(["connected", before + 2]);
    }
    asked.length = 0;
    asked.push(...Array(5).fill("/sts/"));
    // 한 화면에서 한꺼번에 물으면 한 번만 부른다.
    forgetAws();
    expect(await Promise.all([look(), look()])).toEqual([["connected", 6], ["connected", 6]]);
    vi.useRealTimers();
  });

  test("입력한 키를 AWS가 거부하면 연결 안 됨", async () => {
    first = [[403, "<ErrorResponse><Error><Code>SignatureDoesNotMatch</Code></Error></ErrorResponse>"]];
    expect(await checkAws(async () => ({ accessKeyId: "AKIAEXAMPLE", secretAccessKey: "example" }), TARGET)).toBe("disconnected");
  });

  test.each([
    ["빈 본문", ""],
    ["점검 안내", "<html><body>점검 중</body></html>"],
    ["빈 결과", "<GetCallerIdentityResponse><GetCallerIdentityResult/></GetCallerIdentityResponse>"],
  ])("신원이 없는 200 응답은 확인 실패: %s", async (_, body) => {
    sts = body;
    signIn();
    expect((await getAwsStatus(undefined, QA))?.state).toBe("failed");
  });
});

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { askRecently, checkAws, currentLogin, forgetAws, getAwsStatus, isSeen } from "./aws";
import { ENVS } from "./envs";
import { saveKey, writeChoice } from "./aws-choice";

const { guard } = vi.hoisted(() => ({
  guard: { local: true, user: { email: "user@example.com", name: "홍길동" } as object | null },
}));
vi.mock("./local", () => ({ isLocalRequest: async () => guard.local }));
vi.mock("./auth", () => ({ getAllowedUser: async () => guard.user }));
vi.mock("@napi-rs/keyring", () => {
  let saved: string | null = null;
  return {
    Entry: class {
      getPassword = () => saved;
      setPassword = (value: string) => void (saved = value);
      deletePassword = () => void (saved = null);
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
const CHOICE = "11111111-1111-4111-8111-111111111111";
type Ask = NonNullable<Parameters<typeof getAwsStatus>[0]>;
const answer = (identity: object) => vi.fn<Ask>((_, done) => done(null, { $metadata: {}, ...identity }));
const refuse = (error: Error) => vi.fn<Ask>((_, done) => done(error));

let logged: unknown[][];
let home: string;
beforeEach(() => {
  // 이 PC에서 고른 로그인을 읽지 않는다.
  home = mkdtempSync(join(tmpdir(), "batchman-home-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  guard.local = true;
  guard.user = { email: "user@example.com" };
  vi.stubEnv("AWS_PROFILE", "sample-profile");
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
});

afterEach(() => rmSync(home, { recursive: true }));

test("호출에 성공하면 연결됨이고, 상태와 프로필 이름 말고는 아무것도 돌려주지 않는다", async () => {
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask)).toEqual({ state: "connected", method: null, name: "sample-profile" });
  expect(ask).toHaveBeenCalledWith("sample-profile", expect.any(Function));
});

test.each(["Account", "Arn", "UserId"])("답에 %s가 없으면 확인 실패", async (field) => {
  expect((await getAwsStatus(answer({ ...IDENTITY, [field]: undefined })))?.state).toBe("failed");
});

test.each(["Account", "Arn", "UserId"])("답의 %s가 공백뿐이면 확인 실패", async (field) => {
  expect((await getAwsStatus(answer({ ...IDENTITY, [field]: " \t" })))?.state).toBe("failed");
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
  expect(await getAwsStatus(refuse(error))).toEqual({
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
  expect((await getAwsStatus(refuse(error)))?.state).toBe("failed");
});

test("응답이 없으면 기다리다 확인 실패로 끝낸다", async () => {
  vi.useFakeTimers();
  const status = getAwsStatus(() => {});
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await status)?.state).toBe("failed");
  vi.useRealTimers();
});

test("오류의 계정 정보를 돌려주지도 서버 로그에 남기지도 않는다", async () => {
  const secret = "arn:aws:sts::123456789012:assumed-role/x AKIAEXAMPLE";
  for (const name of ["ServiceUnavailable", "ExpiredToken"]) {
    const status = await getAwsStatus(refuse(fail(name, secret)));
    expect(JSON.stringify([status, logged])).not.toMatch(/123456789012|AKIA|arn:/);
  }
});

test.each([
  ["가드가 꺼져 있으면", { local: false }],
  ["허용된 사람이 아니면", { user: null }],
])("%s AWS를 부르지 않고 아무것도 돌려주지 않는다", async (_, closed) => {
  Object.assign(guard, closed);
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask)).toBeNull();
  expect(ask).not.toHaveBeenCalled();
});

test("프로필을 정하지 않았으면 기본 자격 증명을 쓴다", async () => {
  vi.stubEnv("AWS_PROFILE", " ");
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask)).toEqual({ state: "connected", method: null, name: "기본" });
  expect(ask).toHaveBeenCalledWith(undefined, expect.any(Function));
});

test("화면에서 고른 프로필을 AWS_PROFILE보다 먼저 쓴다", async () => {
  writeChoice({ id: CHOICE, method: "sso", profile: "chosen" });
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask)).toEqual({ state: "connected", method: "sso", name: "chosen", id: CHOICE });
  expect(ask).toHaveBeenCalledWith({ sso: "chosen" }, expect.any(Function));
});

const [, QA, LIVE] = ENVS;
test("환경에 프로필을 따로 두었으면 그 환경에서만 그 프로필을 쓴다", async () => {
  vi.stubEnv("BATCH_LIVE_PROFILE", "sample-live");
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask, LIVE)).toEqual({ state: "connected", method: null, name: "sample-live", ssoOnly: true });
  expect(ask).toHaveBeenLastCalledWith("sample-live", expect.any(Function));
  expect(await getAwsStatus(ask, QA)).toMatchObject({ name: "sample-profile" });
  expect(currentLogin().source).toBe("sample-profile");

  writeChoice({ id: CHOICE, method: "sso", profile: "chosen" });
  expect(currentLogin(undefined, LIVE)).toMatchObject({ method: "sso", name: "sample-live", id: CHOICE, source: { sso: "sample-live" } });
  expect(currentLogin(undefined, QA).source).toEqual({ sso: "chosen" });
  // 어느 환경을 보다가 눌렀든 같은 로그인이다.
  for (const name of ["sample-live", "chosen"]) expect(isSeen({ method: "sso", name, id: CHOICE })).toBe(true);
  expect(isSeen({ method: "sso", name: "other", id: CHOICE })).toBe(false);
  writeChoice({ id: CHOICE, method: "none" });
  expect(currentLogin(undefined, LIVE)).toMatchObject({ name: null });
});

test("라이브 프로필로 로그인했어도 다른 환경은 라이브 계정을 읽지 않는다", () => {
  vi.stubEnv("BATCH_LIVE_PROFILE", "sample-live");
  writeChoice({ id: CHOICE, method: "sso", profile: "sample-live" });
  expect(currentLogin(undefined, QA)).toMatchObject({ method: null, name: "sample-profile", source: "sample-profile" });
  expect(currentLogin(undefined, LIVE).source).toEqual({ sso: "sample-live" });
});

test("Key로 로그인했으면 프로필을 따로 둔 환경에는 그 키를 쓰지 않는다", async () => {
  vi.stubEnv("BATCH_LIVE_PROFILE", "sample-live");
  writeChoice({ id: CHOICE, method: "key", last4: "ABCD" });
  const live = currentLogin(undefined, LIVE);
  expect(live).toMatchObject({ method: "key", otherAccount: true });
  await expect((live.source as () => Promise<unknown>)()).rejects.toMatchObject({ name: "CredentialsProviderError" });
  expect(currentLogin(undefined, QA)).not.toHaveProperty("otherAccount");
});

test.each([{ live: "AKIAEXAMPLEEXAMPABCD" }, { live: 1 }, "live", ["live"], null])("전용 로그인의 모양이 틀리면 로그인하지 않은 것으로 본다: %j", (own) => {
  vi.stubEnv("BATCH_LIVE_PROFILE", "sample-live");
  writeChoice({ id: CHOICE, method: "none" });
  writeFileSync(join(home, ".batchman", "aws-login.json"), JSON.stringify({ id: CHOICE, method: "none", own }));
  expect(currentLogin(undefined, LIVE)).toMatchObject({ name: null, id: CHOICE });
});

test("환경에 정한 계정과 다르면 연결됨이라고 하지 않고, 계정 번호는 내보내지 않는다", async () => {
  vi.stubEnv("BATCH_QA_ACCOUNT", "111111111111");
  const other = answer({ ...IDENTITY, Account: "222222222222" });
  const status = await getAwsStatus(other, QA);
  expect(status?.state).toBe("mismatch");
  expect(await checkAws("x", QA, other)).toBe("mismatch");
  expect(JSON.stringify([status, logged])).not.toMatch(/1{12}|2{12}/);
  expect(await checkAws("x", QA, answer({ ...IDENTITY, Account: "111111111111" }))).toBe("connected");
  // 정하지 않은 환경은 전처럼 본다.
  expect(await checkAws("x", LIVE, other)).toBe("connected");
  expect(await checkAws("x", undefined, other)).toBe("connected");
  // 틀리게 적었으면 대조를 끄지 않는다. 값은 내보내지 않는다.
  for (const wrong of ["---", "잘못 적은 값"]) {
    vi.stubEnv("BATCH_QA_ACCOUNT", wrong);
    const bad = await getAwsStatus(answer(IDENTITY), QA);
    expect(bad).toMatchObject({ state: "mismatch", badAccount: true });
    expect(JSON.stringify(bad)).not.toContain(wrong);
  }
});

test.each(["끊음", "깨진 파일"])("연결을 끊었으면 AWS_PROFILE로 되돌아가지 않는다: %s", async (how) => {
  writeChoice({ id: CHOICE, method: "none" });
  if (how === "깨진 파일") writeFileSync(join(home, ".batchman", "aws-login.json"), "{");
  const ask = answer(IDENTITY);
  const seen = how === "깨진 파일" ? { id: "", keyLeft: true } : { id: CHOICE };
  expect(await getAwsStatus(ask)).toEqual({ state: "disconnected", method: null, name: null, ...seen });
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
  { id: CHOICE, method: "other" },
  { method: "sso", profile: "chosen" },
  { id: "AKIAEXAMPLEEXAMPABCD", method: "sso", profile: "chosen" },
  { id: CHOICE, method: "other", own: { live: CHOICE } },
  null,
])("모양이 틀린 선택 파일은 끊긴 것으로 보고 내용을 돌려주지 않는다: %j", async (choice) => {
  writeChoice({ id: CHOICE, method: "none" });
  writeFileSync(join(home, ".batchman", "aws-login.json"), JSON.stringify(choice));
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask)).toEqual({ state: "disconnected", method: null, name: null, id: "", keyLeft: true });
  expect(ask).not.toHaveBeenCalled();
});

test("선택 파일을 읽지 못하면 기본 프로필로 넘어가지 않고 연결 안 됨", async () => {
  mkdirSync(join(home, ".batchman", "aws-login.json"), { recursive: true }); // 폴더라서 읽을 수 없다.
  const ask = answer(IDENTITY);
  expect(await getAwsStatus(ask)).toEqual({ state: "disconnected", method: null, name: null });
  expect(ask).not.toHaveBeenCalled();
});

// 실제 SDK를 이 PC에 띄운 가짜 AWS에 붙인다.
describe("SDK로 확인", () => {
  const OK = `<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult>
    <Arn>${IDENTITY.Arn}</Arn><UserId>${IDENTITY.UserId}</UserId><Account>${IDENTITY.Account}</Account>
    </GetCallerIdentityResult></GetCallerIdentityResponse>`;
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
    writeFileSync(join(dir, "config"), "");
    writeFileSync(
      join(dir, "credentials"),
      "[sample-profile]\naws_access_key_id = AKIAEXAMPLE\naws_secret_access_key = example\n" +
        `[sample-role]\nrole_arn = arn:aws:iam::123456789012:role/x\nweb_identity_token_file = ${join(dir, "token")}\n`,
    );
    writeFileSync(join(dir, "token"), "example");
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
    vi.stubEnv("AWS_CONFIG_FILE", join(dir, "config"));
    vi.stubEnv("AWS_SHARED_CREDENTIALS_FILE", join(dir, "credentials"));
    for (const name of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"]) vi.stubEnv(name, undefined);
    vi.stubEnv("AWS_CONTAINER_CREDENTIALS_FULL_URI", `${url}/container`);
    vi.stubEnv("AWS_EC2_METADATA_SERVICE_ENDPOINT", url);
    vi.stubEnv("AWS_EC2_METADATA_DISABLED", "false");
    // 이 PC에 있으면 가짜 AWS를 벗어나거나 요청 횟수와 경고가 달라진다.
    for (const name of ["AWS_IGNORE_CONFIGURED_ENDPOINT_URLS", "AWS_MAX_ATTEMPTS", "AWS_SDK_UA_APP_ID"]) vi.stubEnv(name, undefined);
  });
  afterEach(() => void vi.unstubAllEnvs());

  test("프로필의 키로 물어본다", async () => {
    expect(await getAwsStatus()).toEqual({ state: "connected", method: null, name: "sample-profile" });
    expect(asked).toEqual(["/sts/"]);
  });

  test("저장한 키로 물어보고 끝 4자리만 돌려준다", async () => {
    writeChoice({ id: CHOICE, method: "key", last4: "ABCD" });
    expect(await getAwsStatus()).toEqual({ state: "disconnected", method: "key", name: "****ABCD", id: CHOICE });
    expect(asked).toEqual([]);

    await saveKey(CHOICE, { accessKeyId: "AKIAEXAMPLEEXAMPABCD", secretAccessKey: "example" });
    expect(await getAwsStatus()).toEqual({ state: "connected", method: "key", name: "****ABCD", id: CHOICE });
    expect(asked).toEqual(["/sts/"]);
  });

  test("저장된 키가 화면에 보이는 키와 다르면 쓰지 않는다", async () => {
    writeChoice({ id: CHOICE, method: "key", last4: "OLD1" });
    await saveKey(CHOICE, { accessKeyId: "AKIAEXAMPLEEXAMPABCD", secretAccessKey: "example" });
    expect(await getAwsStatus()).toEqual({ state: "disconnected", method: "key", name: "****OLD1", id: CHOICE });
    expect(asked).toEqual([]);

    // 끝 4자리가 같아도 다른 때에 저장한 키다.
    writeChoice({ id: CHOICE, method: "key", last4: "ABCD" });
    await saveKey(CHOICE.replaceAll("1", "2"), { accessKeyId: "AKIAEXAMPLEEXAMPABCD", secretAccessKey: "example" });
    expect((await getAwsStatus())?.state).toBe("disconnected");
    expect(asked).toEqual([]);
  });

  describe("SSO와 고정 키의 이름이 같은 프로필", () => {
    const START = "https://sso.example.com/start";
    beforeEach(() => {
      writeFileSync(
        join(dir, "config"),
        `[profile sample-profile]\nsso_start_url = ${START}\nsso_region = us-east-1\nsso_account_id = 123456789012\nsso_role_name = Sample\n`,
      );
      vi.stubEnv("AWS_ENDPOINT_URL_SSO", `http://127.0.0.1:${(server.address() as AddressInfo).port}/sso`);
      writeChoice({ id: CHOICE, method: "sso", profile: "sample-profile" });
    });
    afterEach(() => writeFileSync(join(dir, "config"), ""));

    test("SSO로 로그인하지 않았으면 고정 키를 쓰지 않고 연결 안 됨", async () => {
      expect(await getAwsStatus()).toEqual({ state: "disconnected", method: "sso", name: "sample-profile", id: CHOICE });
      expect(asked).toEqual([]);
    });

    test("SSO로 로그인했으면 SSO에서 받은 자격 증명으로 물어본다", async () => {
      const cache = join(home, ".aws", "sso", "cache");
      mkdirSync(cache, { recursive: true });
      writeFileSync(
        join(cache, `${createHash("sha1").update(START).digest("hex")}.json`),
        JSON.stringify({ accessToken: "example", expiresAt: new Date(Date.now() + 3_600_000).toISOString() }),
      );
      expect(await getAwsStatus()).toEqual({ state: "connected", method: "sso", name: "sample-profile", id: CHOICE });
      expect(asked).toEqual([expect.stringMatching(/^\/sso\/federation\/credentials/), "/sts/"]);

      // 연결을 끊은 뒤 라이브의 전용 프로필로만 로그인했으면 라이브만 연결된다.
      vi.stubEnv("BATCH_LIVE_PROFILE", "sample-profile");
      writeChoice({ id: CHOICE, method: "none", own: { live: CHOICE } });
      expect(await getAwsStatus(undefined, LIVE)).toEqual({ state: "connected", method: "sso", name: "sample-profile", id: CHOICE, ssoOnly: true });
      asked.length = 0;
      expect(await getAwsStatus(undefined, QA)).toMatchObject({ state: "disconnected", name: null });
      expect(asked).toEqual([]);
    });
  });

  test("전용 프로필도 SSO로 골랐으면 같은 이름의 고정 키를 쓰지 않는다", async () => {
    // `sample-profile`은 credentials에 고정 키로도 있다.
    vi.stubEnv("AWS_PROFILE", "sample-role");
    vi.stubEnv("BATCH_LIVE_PROFILE", "sample-profile");
    writeChoice({ id: CHOICE, method: "sso" });
    expect(await getAwsStatus(undefined, LIVE)).toMatchObject({ state: "disconnected", method: "sso", name: "sample-profile" });
    expect(asked).toEqual([]);
    // 화면에서 고르지 않았으면 `AWS_PROFILE`처럼 그 프로필이 정한 대로 쓴다.
    writeChoice(null);
    expect(await getAwsStatus(undefined, LIVE)).toMatchObject({ state: "connected", method: null, name: "sample-profile" });
  });

  test("화면은 통한 신원만 잠깐 다시 쓰고, 실패했거나 로그인을 바꾸면 바로 새로 묻는다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    forgetAws();
    const sts = () => asked.filter((url) => url === "/sts/").length;
    const look = async (source = "sample-profile") => [await checkAws(source, undefined, askRecently), sts()];
    first = [[403, "<ErrorResponse><Error><Code>ExpiredToken</Code></Error></ErrorResponse>"]];
    expect(await look()).toEqual(["disconnected", 1]);
    expect(await look()).toEqual(["connected", 2]);
    expect(await look()).toEqual(["connected", 2]);
    // 같은 신원이라도 계정은 볼 때마다 대조한다.
    vi.stubEnv("BATCH_QA_ACCOUNT", "222222222222");
    expect([await checkAws("sample-profile", QA, askRecently), sts()]).toEqual(["mismatch", 2]);
    // 수집처럼 AWS를 읽기 전의 확인은 다시 쓰지 않는다.
    expect([await checkAws("sample-profile"), sts()]).toEqual(["connected", 3]);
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
    expect(await checkAws(async () => ({ accessKeyId: "AKIAEXAMPLE", secretAccessKey: "example" }))).toBe("disconnected");
  });

  test("프로필이 없으면 환경변수의 키로 물어본다", async () => {
    vi.stubEnv("AWS_PROFILE", undefined);
    vi.stubEnv("AWS_ACCESS_KEY_ID", "AKIAEXAMPLE");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "example");
    expect(await getAwsStatus()).toEqual({ state: "connected", method: null, name: "기본" });
    expect(asked).toEqual(["/sts/"]);
  });

  test.each([
    ["없는 프로필, 컨테이너 역할", "sample-missing", true],
    ["없는 프로필, 인스턴스 역할", "sample-missing", false],
    ["프로필 미설정, 컨테이너 역할", undefined, true],
    ["프로필 미설정, 인스턴스 역할", undefined, false],
  ])("서버 역할로 넘어가지 않고 연결 안 됨: %s", async (_, profile, container) => {
    vi.stubEnv("AWS_PROFILE", profile);
    if (!container) vi.stubEnv("AWS_CONTAINER_CREDENTIALS_FULL_URI", undefined);
    expect((await getAwsStatus())?.state).toBe("disconnected");
    expect(asked).toEqual([]);
  });

  test.each([
    ["빈 본문", ""],
    ["점검 안내", "<html><body>점검 중</body></html>"],
    ["빈 결과", "<GetCallerIdentityResponse><GetCallerIdentityResult/></GetCallerIdentityResponse>"],
  ])("신원이 없는 200 응답은 확인 실패: %s", async (_, body) => {
    sts = body;
    expect((await getAwsStatus())?.state).toBe("failed");
  });

  test("임시 자격 증명을 갱신하지 못해도 SDK가 오류 원문을 콘솔에 찍지 않는다", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const refused = (code: string) =>
      `<ErrorResponse><Error><Code>${code}</Code><Message>${IDENTITY.Arn}</Message></Error></ErrorResponse>`;
    vi.stubEnv("AWS_PROFILE", "sample-role");
    first = [
      [
        200,
        `<AssumeRoleWithWebIdentityResponse><AssumeRoleWithWebIdentityResult><Credentials>
        <AccessKeyId>AKIAEXAMPLE</AccessKeyId><SecretAccessKey>example</SecretAccessKey><SessionToken>example</SessionToken>
        <Expiration>${new Date(Date.now() + 3_600_000).toISOString()}</Expiration>
        </Credentials></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>`,
      ],
      [403, refused("ExpiredToken")], // 받은 키를 AWS가 거부해 SDK가 갱신한다.
      [400, refused("ValidationError")], // 그 갱신이 실패한다.
    ];
    await getAwsStatus();
    expect(asked).toHaveLength(4);
    expect(warn.mock.calls).toEqual([]);
    warn.mockRestore();
  });
});

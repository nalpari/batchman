import type { SpawnOptions } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fromSSO } from "@aws-sdk/credential-providers";
import { type AccountLogin, loginOf, profilesOf, readChoice, writeChoice } from "./aws-choice";
import { credentialsFor, currentLogin } from "./aws";
import { varsOf } from "./env-vars";
import { cancelSso, disconnect, forgetKey, leftKey, loginWithKey, ssoProgress, startSso } from "./aws-login";

// 설정은 환경 변수로 흉내 낸다. 읽는 것은 `team-env.test.ts`가 본다.
vi.mock("./team-env", () => ({ teamEnv: async () => fake.team ?? { vars: varsOf(process.env), left: new AbortController().signal } }));
const { fake } = vi.hoisted(() => ({
  fake: {
    /** 가짜 `aws`가 할 일. null이면 `aws`가 없는 PC다. */
    script: "" as string | null,
    spawned: [] as { command: string; args: string[]; options: SpawnOptions }[],
    timeout: undefined as number | undefined,
    /** 키 저장소의 항목. `saved`는 QA의 계정 것이고 `old`는 계정마다 나누기 전의 것이다. */
    vault: new Map<string, string>(),
    get saved() {
      return this.vault.get("aws-key-123456789012") ?? null;
    },
    set saved(value: string | null) {
      if (value === null) this.vault.delete("aws-key-123456789012");
      else this.vault.set("aws-key-123456789012", value);
    },
    /** 키 저장소에서 고장 난 동작. */
    broken: [] as ("read" | "save" | "delete")[],
    /** 던지지 않고 거짓만 돌려주며 지우지 못한다. */
    keeps: false,
    /** 선택 파일을 바꾸려는 몇 번째 시도를 실패시킬지. 1부터 센다. */
    failRename: [] as number[],
    renames: 0,
    /** 선택 파일을 읽는 몇 번째 시도를 실패시킬지. 1부터 센다. */
    failRead: [] as number[],
    reads: 0,
    /** 키 저장소를 읽을 때 할 일. */
    onRead: () => {},
    /** 설정을 읽지 못했을 때의 답. */
    team: undefined as object | undefined,
  },
}));
vi.mock("node:child_process", async (original) => {
  const { spawn } = await original<typeof import("node:child_process")>();
  return {
    spawn: (command: string, args: string[], options: SpawnOptions) => {
      fake.spawned.push({ command, args, options });
      if (fake.script === null) return spawn("batchman-test-missing-command", [], options);
      return spawn(process.execPath, ["-e", fake.script], { ...options, timeout: fake.timeout ?? options.timeout });
    },
  };
});
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const fails = () => fake.failRename.includes(++fake.renames);
  return {
    ...fs,
    readFileSync: (path: string, encoding: "utf8") => {
      if (path.endsWith("aws-login.json") && fake.failRead.includes(++fake.reads)) {
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      }
      return fs.readFileSync(path, encoding);
    },
    renameSync: (from: string, to: string) => {
      if (fails()) throw new Error("disk");
      fs.renameSync(from, to);
    },
  };
});
vi.mock("@napi-rs/keyring", () => ({
  Entry: class {
    constructor(
      service: string,
      private name: string,
    ) {
      expect(service).toBe("batchman");
    }
    getPassword = () => {
      fake.onRead();
      if (fake.broken.includes("read")) throw new Error("locked");
      return fake.vault.get(this.name) ?? null;
    };
    setPassword = (value: string) => {
      if (fake.broken.includes("save")) throw new Error("locked");
      fake.vault.set(this.name, value);
    };
    deletePassword = () => {
      if (fake.broken.includes("delete")) throw new Error("locked");
      return !fake.keeps && fake.vault.delete(this.name);
    };
  },
}));

const ID = "AKIAEXAMPLEEXAMPABCD";
const SECRET = "example/secret+value";
const ACCOUNT = "123456789012";
const LIVE_ACCOUNT = "222222222222";
const HANG = "setInterval(() => {}, 1000)";
const CONFIG = `
[default]
region = us-east-1
  [profile "sample-indented"]
  sso_session = sample
  sso_account_id = 123456789012 ; 주석
  sso_role_name = Sample
[profile sample-sso]
sso_session = sample
sso_account_id = 123456789012
sso_role_name = Sample
[profile sample-old]
sso_start_url=https://sso.example.com/start
sso_region=us-east-1
sso_account_id=123456789012
sso_role_name=Sample
[profile sample-keys]
region = us-east-1
[profile sample-no-role]
sso_session = sample
[profile "sample space"]
sso_session = sample
sso_account_id = 123456789012
sso_role_name = Sample
[profile sample-no-session]
sso_session = missing
sso_account_id = 123456789012
sso_role_name = Sample
[profile sample-live]
sso_session = sample
sso_account_id = 222222222222
sso_role_name = Sample
# [profile sample-comment]
[sso-session sample]
sso_start_url = https://sso.example.com/start
sso_region = us-east-1
`;

let home: string;
let logged: unknown[][];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "batchman-login-"));
  mkdirSync(join(home, ".aws"));
  writeFileSync(join(home, ".aws", "config"), CONFIG);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("AWS_CONFIG_FILE", undefined);
  vi.stubEnv("AWS_SHARED_CREDENTIALS_FILE", undefined);
  vi.stubEnv("BATCH_QA_ACCOUNT", ACCOUNT);
  vi.stubEnv("BATCH_LIVE_ACCOUNT", LIVE_ACCOUNT);
  fake.vault.clear();
  Object.assign(fake, { script: "", spawned: [], timeout: undefined, broken: [], keeps: false, failRename: [], renames: 0, failRead: [], reads: 0, onRead: () => {}, team: undefined });
  globalThis.batchmanAwsWork = undefined;
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true });
});

const finished = () => vi.waitFor(() => expect(ssoProgress()).not.toEqual({ pending: true }), 10_000);

const ACCOUNTS = { qa: ACCOUNT, live: LIVE_ACCOUNT };
type EnvKey = keyof typeof ACCOUNTS;
/** 검사할 만큼의 상태: 그 계정에서 무엇을 골랐고, 저장된 키가 무엇인지. */
function now(env: EnvKey = "qa") {
  const login = loginOf(readChoice(), ACCOUNTS[env]);
  const saved = fake.vault.get(`aws-key-${ACCOUNTS[env]}`);
  return [login && Object.fromEntries(Object.entries(login).filter(([name]) => name !== "id")), saved ? JSON.parse(saved).accessKeyId : null];
}
/** 화면이 지금 보이는 연결로 보낼 값. */
function seen(env: EnvKey = "qa") {
  const choice = readChoice();
  const login = loginOf(choice, ACCOUNTS[env]);
  return { env, method: !login || login.method === "none" ? null : login.method, name: login?.method === "key" ? `****${login.last4}` : "아무 이름", id: choice?.id };
}
/** 남은 키를 확인하고 지울 때 화면이 보낼 값. */
const seenLeft = async (env: EnvKey = "qa") => ({ ...seen(env), ...(await leftKey(env)) });
const OLD_ID = "11111111-1111-4111-8111-111111111111";
/** QA의 계정에서만 고른 것으로 적는다. */
const pick = (login: AccountLogin) => writeChoice({ id: OLD_ID, accounts: { [ACCOUNT]: login } });
const pickSso = () => pick({ method: "sso", profiles: ["sample-sso"] });
const OLD = "AKIAEXAMPLEEXAMPOLD1";
function pickKey(accessKeyId = OLD) {
  fake.saved = JSON.stringify({ id: OLD_ID, accessKeyId, secretAccessKey: "old" });
  pick({ id: OLD_ID, method: "key", last4: accessKeyId.slice(-4) });
  fake.renames = 0;
}
const KEY_OLD = [{ method: "key", last4: "OLD1" }, OLD];

test("SSO로 로그인할 수 있는 프로필만 고른다", async () => {
  expect(profilesOf(ACCOUNT)).toEqual(["sample-indented", "sample-sso", "sample-old"]);
  // 목록에 있는 이름은 SDK도 찾는다. 여기서는 로그인한 적이 없다는 답까지만 온다.
  for (const profile of profilesOf(ACCOUNT)) {
    await expect(fromSSO({ profile, ignoreCache: true })()).rejects.toThrow(/session/i);
  }
  // config에 없는 프로필과 세션은 뺀다.
  const fields = "sso_start_url = https://sso.example.com/start\nsso_region = us-east-1\nsso_account_id = 123456789012\nsso_role_name = Sample\n";
  writeFileSync(join(home, ".aws", "credentials"), `[sample-credentials]\n${fields}`);
  writeFileSync(join(home, ".aws", "config"), `${CONFIG}[sso-session full]\n${fields}[services full]\n${fields}`);
  expect(profilesOf(ACCOUNT)).toEqual(["sample-indented", "sample-sso", "sample-old"]);
  for (const profile of ["sample-credentials", "sso-session.full"]) {
    expect(await startSso("qa", profile)).toEqual({ error: "no-profile" });
  }
  expect(fake.spawned).toEqual([]);
  await expect(fromSSO({ profile: "sample space", ignoreCache: true })()).rejects.toThrow("was not found");
  rmSync(join(home, ".aws", "config"));
  expect(profilesOf(ACCOUNT)).toEqual([]);
});

test("SDK가 읽는 것처럼 주석, 따옴표, 들여 쓴 하위 항목, 나뉜 섹션을 읽는다", async () => {
  const more = `
[profile sample-nested]
s3 =
  sso_account_id = 999999999999
  max_concurrent_requests = 5
sso_session = sample
sso_account_id = ${ACCOUNT} # 주석
sso_role_name=Sample
[profile sample-split]
sso_session = sample
[profile 'sample-split']
sso_account_id = ${ACCOUNT}
sso_role_name = Sample
[profile sample-url]
sso_start_url = https://sso.example.com/start#/
sso_region = us-east-1
sso_account_id = ${ACCOUNT}
sso_role_name = Sample
`;
  writeFileSync(join(home, ".aws", "config"), (CONFIG + more).replaceAll("\n", "\r\n"));
  expect(profilesOf(ACCOUNT)).toEqual(["sample-indented", "sample-sso", "sample-old", "sample-nested", "sample-split", "sample-url"]);
  // SDK도 같은 계정으로 읽는다.
  const { loadSharedConfigFiles } = await import("@smithy/core/config");
  const { configFile } = await loadSharedConfigFiles({ ignoreCache: true, configFilepath: join(home, ".aws", "config") });
  const sdk = Object.entries(configFile).filter(([, one]) => one.sso_account_id === ACCOUNT && one.sso_role_name).map(([name]) => name);
  expect(sdk).toEqual(expect.arrayContaining(profilesOf(ACCOUNT)));
  expect(profilesOf("999999999999")).toEqual([]);
});

test("SSO 로그인이 끝나면 고른 프로필을 기억하고 저장한 키를 지운다", async () => {
  pickKey();
  expect(await startSso("qa", "sample-sso")).toEqual({ pending: true });
  expect(now()).toEqual(KEY_OLD);
  await finished();
  expect(ssoProgress()).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "sso", profiles: ["sample-sso"] }, null]);
  const [{ command, args, options }] = fake.spawned;
  expect([command, ...args]).toEqual(["aws", "sso", "login", "--profile", "sample-sso"]);
  expect(options).toMatchObject({ stdio: "ignore", timeout: 300_000 });
  expect(options.shell).toBeUndefined();
});

test.each(["sample-keys", "sample-sso & calc", "SAMPLE-SSO", "--debug", "", null, "sample-live", ["sample-sso"]])(
  "목록에 없는 프로필 %j로는 아무것도 실행하지 않는다",
  async (profile) => {
    expect(await startSso("qa", profile)).toEqual({ error: "no-profile" });
    expect(fake.spawned).toEqual([]);
  },
);

test("로그인하는 중에는 다른 동작을 받지 않고, 그만두면 프로세스를 끝낸다", async () => {
  fake.script = HANG;
  const listeners = process.listenerCount("exit");
  // 동시에 눌러도 하나만 띄운다.
  const both = await Promise.all([startSso("qa", "sample-sso"), startSso("qa", "sample-sso")]);
  expect(both).toEqual(expect.arrayContaining([{ pending: true }, { error: "busy" }]));
  expect(await disconnect(seen())).toEqual({ error: "busy" });
  expect(await loginWithKey(ID, SECRET, "qa", async () => "connected")).toEqual({ error: "busy" });
  expect(fake.spawned).toHaveLength(1);
  expect(process.listenerCount("exit")).toBe(listeners + 1);

  cancelSso();
  await finished();
  expect(ssoProgress()).toEqual({ error: "cancelled" });
  expect(process.listenerCount("exit")).toBe(listeners);
  expect(readChoice()).toBeNull();
});

test.each([
  ["CLI 없음", null, undefined, "no-cli"],
  ["CLI가 실패", "console.error('https://sso.example.com 123456789012'); process.exit(1)", undefined, "failed"],
  ["시간 초과", HANG, 200, "timeout"],
])("SSO 로그인 실패는 분류한 이름만 남긴다: %s", async (_, script, timeout, error) => {
  Object.assign(fake, { script, timeout });
  pickKey();
  await startSso("qa", "sample-sso");
  await finished();
  expect(ssoProgress()).toEqual({ error });
  expect(now()).toEqual(KEY_OLD);
  expect(logged).toEqual([]);
});

test("AWS가 받아들인 키만 저장하고, 파일에는 끝 4자리만 적는다", async () => {
  const check = vi.fn(async (source: unknown) => {
    expect(await (source as () => Promise<object>)()).toEqual({ accessKeyId: ID, secretAccessKey: SECRET });
    expect(fake.saved).toBeNull();
    return "connected" as const;
  });
  expect(await loginWithKey(` ${ID} `, `${SECRET}\n`, "qa", check)).toEqual({ ok: true });
  const { id, ...key } = JSON.parse(fake.saved!);
  expect(key).toEqual({ accessKeyId: ID, secretAccessKey: SECRET });
  const file = JSON.parse(readFileSync(join(home, ".batchman", "aws-login.json"), "utf8"));
  expect(file).toEqual({ id: expect.stringMatching(/^[\da-f-]{36}$/), accounts: { [ACCOUNT]: { id, method: "key", last4: "ABCD" } } });
  expect(file.id).not.toBe(id);
  expect([...fake.vault.keys()]).toEqual([`aws-key-${ACCOUNT}`]);
});

test("Key 로그인을 두 번 보내도 하나만 처리한다", async () => {
  const check = vi.fn(async () => "connected" as const);
  expect(await Promise.all([loginWithKey(ID, SECRET, "qa", check), loginWithKey(ID, SECRET, "qa", check)])).toEqual([
    { ok: true },
    { error: "busy" },
  ]);
  expect(check).toHaveBeenCalledOnce();
});

test.each([
  ["disconnected", "refused"],
  ["failed", "unreachable"],
] as const)("AWS의 답이 %s이면 저장하지 않는다", async (state, error) => {
  expect(await loginWithKey(ID, SECRET, "qa", async () => state)).toEqual({ error });
  expect(fake.saved).toBeNull();
  expect(existsSync(join(home, ".batchman"))).toBe(false);
});

test.each([
  ["", SECRET],
  [ID, ""],
  [undefined, undefined],
  [`${ID}\r\nx`, SECRET],
  [{}, []],
])("모양이 틀린 키 %j는 AWS에 묻지 않는다", async (id, secret) => {
  const check = vi.fn();
  expect(await loginWithKey(id, secret, "qa", check)).toEqual({ error: "refused" });
  expect(check).not.toHaveBeenCalled();
});

test("고른 방식을 적지 못하면 키를 남기지 않고, 로그에 키가 없다", async () => {
  writeFileSync(join(home, ".batchman"), ""); // 폴더를 만들 수 없다.
  expect(await loginWithKey(ID, SECRET, "qa", async () => "connected")).toEqual({ error: "failed" });
  expect(fake.saved).toBeNull();
  expect(JSON.stringify(logged)).not.toMatch(/AKIA|secret/);
});

test("연결을 끊으면 키를 지우고 끊었다고 기억한다. aws는 실행하지 않는다", async () => {
  pickKey();
  expect(await disconnect(seen())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "none" }, null]);

  pickSso();
  expect(await disconnect(seen())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "none" }, null]);
  expect(fake.spawned).toEqual([]);
});

test.each([
  { method: "sso", name: "sample-sso", id: OLD_ID },
  { method: "key", name: "****ABCD", id: OLD_ID },
  { method: "key", name: "****OLD1", id: OLD_ID.replaceAll("1", "2") },
  { method: "key", name: "****OLD1" },
  { method: null, name: "sample-sso" },
  {},
])("확인한 연결 %j이 지금 연결이 아니면 끊지 않는다", async (other) => {
  pickKey();
  expect(await disconnect({ ...other, env: "qa" })).toEqual({ error: "changed" });
  expect(await forgetKey({ ...other, env: "qa" })).toEqual({ error: "changed" });
  expect(now()).toEqual(KEY_OLD);
});

test("확인하는 사이 끝 4자리가 같은 다른 키로 바뀌었으면 새 키를 지우지 않는다", async () => {
  pickKey();
  const before = seen();
  expect(await loginWithKey("AKIAOTHEROTHEROTOLD1", SECRET, "qa", async () => "connected")).toEqual({ ok: true });
  expect(seen()).toMatchObject({ method: before.method, name: before.name });
  expect(await disconnect(before)).toEqual({ error: "changed" });
  expect(now()).toEqual([{ method: "key", last4: "OLD1" }, "AKIAOTHEROTHEROTOLD1"]);
});

test("확인하는 사이 같은 프로필로 다시 로그인했으면 끊지 않는다", async () => {
  await loginWithSso();
  const before = seen();
  await loginWithSso();
  expect(await disconnect(before)).toEqual({ error: "changed" });
  expect(await disconnect(seen())).toEqual({ ok: true });
});

async function loginWithSso() {
  await startSso("qa", "sample-sso");
  await finished();
  return ssoProgress();
}
const loginWithNewKey = () => loginWithKey(ID, SECRET, "qa", async () => "connected");

test.each([
  ["선택 파일을 쓰지 못함", { failRename: [1] }, "failed"],
  ["키 저장소에 저장하지 못함", { broken: ["save"] }, "failed"],
])("키를 바꾸다 실패하면 전의 키와 선택이 남는다: %s", async (_, broken, error) => {
  pickKey();
  Object.assign(fake, broken);
  expect(await loginWithNewKey()).toEqual({ error });
  expect(now()).toEqual(KEY_OLD);

  // 아무것도 고르지 않았던 때로도 되돌린다.
  Object.assign(fake, { saved: null, renames: 0 });
  rmSync(join(home, ".batchman"), { recursive: true });
  expect(await loginWithNewKey()).toEqual({ error });
  expect(now()).toEqual([null, null]);
});

test("키를 바꾸다 되돌리지도 못하면 저장된 키와 다른 끝 4자리가 남아 연결 안 됨이 된다", async () => {
  pickKey();
  Object.assign(fake, { broken: ["save"], failRename: [2] });
  expect(await loginWithNewKey()).toEqual({ error: "failed" });
  expect(now()).toEqual([{ method: "key", last4: "ABCD" }, OLD]);

  // 화면에 보인 ABCD를 지우려 해도 실제로 저장된 OLD1은 지우지도 다시 쓰지도 않고, 남은 키로 다시 확인받는다.
  Object.assign(fake, { broken: [], failRename: [] });
  expect(await disconnect(seen())).toEqual({ error: "changed" });
  expect(now()).toEqual([{ method: "none", keyLeft: true }, OLD]);
  expect(currentLogin(ACCOUNT).source).toBeUndefined();
  expect(await leftKey("qa")).toMatchObject({ last4: "OLD1" });
  expect(await forgetKey(await seenLeft())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "none" }, null]);
});

test("키를 바꾸다 멈춘 뒤 SSO로 바꾸면 확인받지 않은 키를 지우지 않고 남았다고 알린다", async () => {
  pickKey();
  Object.assign(fake, { broken: ["save"], failRename: [2] });
  await loginWithNewKey();
  Object.assign(fake, { broken: [], failRename: [] });
  expect(await loginWithSso()).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "sso", profiles: ["sample-sso"], keyLeft: true }, OLD]);
});

test("저장된 키를 알아볼 수 없으면 바로 지우지 않고 남은 키로 다시 확인받는다", async () => {
  pickKey();
  fake.saved = JSON.stringify({ accessKeyId: OLD, secretAccessKey: "old" }); // id가 없던 때의 모양
  expect(await disconnect(seen())).toEqual({ error: "changed" });
  expect(now()).toEqual([{ method: "none", keyLeft: true }, OLD]);
  expect(await forgetKey(await seenLeft())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "none" }, null]);
});

test.each([
  ["SSO 로그인", loginWithSso],
  ["연결 끊기", () => disconnect(seen())],
])("%s 중 선택 파일을 쓰지 못하거나 키를 지우지 못하면 키와 선택이 남는다", async (_, run) => {
  pickKey();
  fake.failRename = [1];
  expect(await run()).toEqual({ error: "failed" });
  expect(now()).toEqual(KEY_OLD);

  for (const broken of ["read", "delete"]) {
    Object.assign(fake, { failRename: [], broken: [broken] });
    expect(await run()).toEqual({ error: "key-left" });
    expect(now()).toEqual(KEY_OLD);
  }
});

test("남은 키는 사용자가 지울 때까지 기억하고, 지우면 지금 연결은 그대로 둔다", async () => {
  pickKey();
  Object.assign(fake, { broken: ["delete"], failRename: [2] });
  expect(await loginWithSso()).toEqual({ error: "failed" });
  const LEFT = [{ method: "sso", profiles: ["sample-sso"], keyLeft: true }, OLD];
  expect(now()).toEqual(LEFT);
  expect(currentLogin(ACCOUNT).keyLeft).toBe(true);
  fake.failRename = [];
  expect(await forgetKey(await seenLeft())).toEqual({ error: "key-left" });
  expect(now()).toEqual(LEFT);
  fake.broken = [];
  expect(await forgetKey(await seenLeft())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "sso", profiles: ["sample-sso"] }, null]);
});

test("저장소가 던지지 않고 거짓만 돌려줘도 키가 남아 있으면 지우지 못한 것으로 본다", async () => {
  pickKey();
  fake.keeps = true;
  expect(await disconnect(seen())).toEqual({ error: "key-left" });
  expect(now()).toEqual(KEY_OLD);

  pick({ method: "none", keyLeft: true });
  expect(await forgetKey(await seenLeft())).toEqual({ error: "key-left" });
  expect(now()).toEqual([{ method: "none", keyLeft: true }, OLD]);
});

test("지울 키가 이미 없어 거짓을 돌려주면 지운 것으로 본다", async () => {
  pick({ method: "none", keyLeft: true });
  expect(await forgetKey(await seenLeft())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "none" }, null]);
});

test("선택 파일이 없고 키 저장소가 고장 나도 SSO로 로그인하고 끊지만, 키가 남았을 수 있다고 기억한다", async () => {
  pickKey();
  rmSync(join(home, ".batchman"), { recursive: true });
  fake.broken = ["read", "save", "delete"];
  expect(await loginWithSso()).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "sso", profiles: ["sample-sso"], keyLeft: true }, OLD]);
  expect(await disconnect(seen())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "none", keyLeft: true }, OLD]);
  fake.broken = [];
  expect(await forgetKey(await seenLeft())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "none" }, null]);
});

test("키를 쓴 적이 없고 저장소가 멀쩡하면 남은 키가 있다고 하지 않는다", async () => {
  expect(await loginWithSso()).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "sso", profiles: ["sample-sso"] }, null]);
});

test("남은 키를 확인하는 사이 새 키로 로그인했으면 새 키를 지우지 않는다", async () => {
  pick({ method: "none", keyLeft: true });
  const before = await seenLeft();
  expect(await loginWithNewKey()).toEqual({ ok: true });
  expect(await forgetKey(before)).toEqual({ error: "changed" });
  expect(now()).toEqual([{ method: "key", last4: "ABCD" }, ID]);
});

test("선택 파일이 깨졌으면 키가 남았을 수 있다고 본다", async () => {
  pickKey();
  writeFileSync(join(home, ".batchman", "aws-login.json"), "{");
  expect(currentLogin(ACCOUNT).keyLeft).toBe(true);
  expect(await loginWithSso()).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "sso", profiles: ["sample-sso"], keyLeft: true }, OLD]);
});

/** 선택 파일이 사라진 뒤 SSO로 로그인해 전에 쓰던 키가 남은 상태. */
async function leaveOldKey() {
  pickKey();
  rmSync(join(home, ".batchman"), { recursive: true });
  expect(await loginWithSso()).toEqual({ ok: true });
  expect(now()).toEqual(SSO_LEFT);
}
const SSO_LEFT = [{ method: "sso", profiles: ["sample-sso"], keyLeft: true }, OLD];

test.each([[[1]], [[2]], [[1, 2]]])("선택 파일을 %j번째에 읽지 못해도 지금 연결을 잃지 않는다", async (failRead) => {
  await leaveOldKey();
  const target = await seenLeft();
  Object.assign(fake, { failRead, reads: 0 });
  const result = await forgetKey(target);
  fake.failRead = [];
  // 한 번만 읽으므로 두 번째 읽기는 없다.
  if (failRead.includes(1)) {
    expect(result).toEqual({ error: "failed" });
    expect(now()).toEqual(SSO_LEFT);
  } else {
    expect(result).toEqual({ ok: true });
    expect(now()).toEqual([{ method: "sso", profiles: ["sample-sso"] }, null]);
  }
});

test.each([
  ["읽지 못함", () => (fake.failRead = [1, 2, 3])],
  ["깨짐", () => writeFileSync(join(home, ".batchman", "aws-login.json"), "{")],
])("예전 모양의 파일에서 연 확인으로 그사이 저장한 새 키를 지우지 않는다: %s", async (how, breakFile) => {
  pickKey();
  writeFileSync(join(home, ".batchman", "aws-login.json"), '{"method":"none"}');
  const before = await seenLeft();
  expect(await loginWithNewKey()).toEqual({ ok: true });
  fake.reads = 0;
  breakFile();
  expect(await forgetKey(before)).toEqual({ error: how === "깨짐" ? "changed" : "failed" });
  expect(JSON.parse(fake.saved!).accessKeyId).toBe(ID);
});

test("선택 파일을 읽지 못하면 로그인도 끊기도 아무것도 바꾸지 않는다", async () => {
  pickKey();
  const target = seen();
  for (const run of [() => disconnect(target), loginWithSso, loginWithNewKey]) {
    Object.assign(fake, { failRead: [1], reads: 0 });
    expect(await run()).toEqual({ error: "failed" });
    fake.failRead = [];
    expect(now()).toEqual(KEY_OLD);
  }
});

test("남은 키가 없다고 적힌 연결에서는 키를 지우지 않는다", async () => {
  await leaveOldKey();
  pickSso();
  expect(await forgetKey(await seenLeft())).toEqual({ error: "changed" });
  expect(now()).toEqual([{ method: "sso", profiles: ["sample-sso"] }, OLD]);
});

test("id가 같아도 끝 4자리가 화면과 다르면 지우지 않는다", async () => {
  const fakeEnd = () => pick({ id: OLD_ID, method: "key", last4: "FAKE" });
  pickKey();
  fakeEnd();
  expect(await disconnect(seen())).toEqual({ error: "changed" });
  expect(now()).toEqual([{ method: "none", keyLeft: true }, OLD]);

  fakeEnd();
  expect(await loginWithSso()).toEqual({ ok: true });
  expect(now()).toEqual(SSO_LEFT);
});

test("이미 끊은 키는 새 키를 저장하다 실패해도 다시 선택되지 않는다", async () => {
  await leaveOldKey();
  expect(await disconnect(seen())).toEqual({ ok: true });
  expect(now()).toEqual([{ method: "none", keyLeft: true }, OLD]);
  Object.assign(fake, { broken: ["save"], failRename: [2], renames: 0 });
  expect(await loginWithNewKey()).toEqual({ error: "failed" });
  Object.assign(fake, { broken: [], failRename: [] });
  expect(await disconnect(seen())).toEqual({ error: "changed" });
  expect(now()).toEqual([{ method: "none", keyLeft: true }, OLD]);
  expect(currentLogin(ACCOUNT).source).toBeUndefined();
});

test.each([
  ["비밀 키 없음", { id: OLD_ID, accessKeyId: OLD }],
  ["짧은 ID", { id: OLD_ID, accessKeyId: "OLD1", secretAccessKey: "old" }],
  ["숫자 ID", { id: OLD_ID, accessKeyId: 12345678901234567, secretAccessKey: "old" }],
  ["다른 모양의 id", { id: "../x", accessKeyId: OLD, secretAccessKey: "old" }],
])("저장소 항목의 모양이 틀리면 쓰지 않고, 그 값을 선택 파일에 옮기지 않는다: %s", async (_, item) => {
  pickKey();
  fake.saved = JSON.stringify(item);
  await expect((currentLogin(ACCOUNT).source as () => Promise<unknown>)()).rejects.toMatchObject({
    name: "CredentialsProviderError",
  });
  expect(await disconnect(seen())).toEqual({ error: "changed" });
  expect(await leftKey("qa")).toEqual({ tag: expect.stringMatching(/^[\da-f]{64}$/), last4: undefined });
  expect(readChoice()).toEqual({ id: expect.not.stringContaining("x"), accounts: { [ACCOUNT]: { method: "none", keyLeft: true } } });
  expect(fake.saved).not.toBeNull();
});

test("남은 키를 물을 때 비밀 키나 전체 ID를 돌려주지 않는다", async () => {
  await leaveOldKey();
  expect(await leftKey("qa")).toEqual({ tag: expect.stringMatching(/^[\da-f]{64}$/), last4: "OLD1" });
  fake.broken = ["read"];
  expect(await leftKey("qa")).toEqual({ error: "key-left" });
});

test("맞는 프로필이 하나면 고르게 하지 않고, 여러 개면 한 번 고르게 하고 기억한다", async () => {
  expect(await startSso("live", undefined)).toEqual({ pending: true });
  await finished();
  expect(fake.spawned.at(-1)?.args).toEqual(["sso", "login", "--profile", "sample-live"]);

  expect(await startSso("qa", undefined)).toEqual({ choose: ["sample-indented", "sample-sso", "sample-old"] });
  expect(fake.spawned).toHaveLength(1);
  await startSso("qa", "sample-old");
  await finished();
  await startSso("qa", undefined);
  await finished();
  expect(fake.spawned.map(({ args }) => args.at(-1))).toEqual(["sample-live", "sample-old", "sample-old"]);
  // 계정마다 하나씩 기억한다.
  const LIVE = { method: "sso", profiles: ["sample-live"] };
  expect(readChoice()?.accounts).toEqual({ [LIVE_ACCOUNT]: LIVE, [ACCOUNT]: { method: "sso", profiles: ["sample-old"] } });
  await startSso("qa", "sample-sso");
  await finished();
  expect(readChoice()?.accounts).toEqual({ [LIVE_ACCOUNT]: LIVE, [ACCOUNT]: { method: "sso", profiles: ["sample-sso"] } });
  // 끊으면 고른 것도 잊는다.
  await disconnect(seen());
  expect(await startSso("qa", undefined)).toHaveProperty("choose");
});

test("기억한 프로필이 있어도 다시 고를 수 있다. 지금 것은 맨 뒤에 두고, 고른 것으로 로그인하면 그것을 기억한다", async () => {
  // 고른 적이 없으면 찾은 차례 그대로다.
  expect(await startSso("qa", undefined, true)).toEqual({ choose: ["sample-indented", "sample-sso", "sample-old"] });
  pick({ method: "sso", profiles: ["sample-indented"] });
  expect(await startSso("qa", undefined, true)).toEqual({ choose: ["sample-sso", "sample-old", "sample-indented"] });
  expect(fake.spawned).toEqual([]);
  expect(readChoice()).toMatchObject({ id: OLD_ID });
  await startSso("qa", "sample-old");
  await finished();
  expect(now()).toEqual([{ method: "sso", profiles: ["sample-old"] }, null]);
  await startSso("qa", undefined);
  await finished();
  expect(fake.spawned.map(({ args }) => args.at(-1))).toEqual(["sample-old", "sample-old"]);
  // 다시 고르겠다고 해도 목록에 없는 것은 받지 않고, 하나뿐이면 바로 한다.
  expect(await startSso("qa", "sample-live", true)).toEqual({ error: "no-profile" });
  expect(await startSso("live", undefined, true)).toEqual({ pending: true });
  await finished();
});

test.each([
  ["실패", "process.exit(1)", "failed"],
  ["그만둠", HANG, "cancelled"],
])("다른 프로필로 로그인하다 %s: 전에 기억한 것이 남는다", async (_, script, error) => {
  pickSso();
  fake.script = script;
  expect(await startSso("qa", "sample-old")).toEqual({ pending: true });
  if (error === "cancelled") cancelSso();
  await finished();
  expect(ssoProgress()).toEqual({ error });
  expect(readChoice()).toEqual({ id: OLD_ID, accounts: { [ACCOUNT]: { method: "sso", profiles: ["sample-sso"] } } });
});

test("라이브로 로그인해도 다른 계정에는 그 프로필을 쓰지 않는다", async () => {
  await startSso("live", undefined);
  await finished();
  expect(currentLogin(LIVE_ACCOUNT).source).toEqual({ sso: "sample-live" });
  expect(currentLogin(ACCOUNT)).toMatchObject({ name: null, profiles: "many" });
  for (const account of [ACCOUNT, "333333333333"]) expect(currentLogin(account).source).toBeUndefined();
});

test.each([
  ["읽지 못함", () => void (fake.team = { error: "unread" })],
  ["계정 번호가 없음", () => void vi.stubEnv("BATCH_QA_ACCOUNT", "1234")],
])("배치 설정을 %s: 로그인을 시작하지도, 키를 AWS에 묻거나 저장하지도 않는다", async (_, breakIt) => {
  breakIt();
  const check = vi.fn(async () => "connected" as const);
  expect(await startSso("qa", "sample-sso")).toEqual({ error: "setup" });
  expect(await loginWithKey(ID, SECRET, "qa", check)).toEqual({ error: "setup" });
  expect([fake.spawned, check.mock.calls, fake.saved, readChoice()]).toEqual([[], [], null, null]);
});

test("맞는 프로필이 없으면 다른 계정의 것으로 로그인하지 않는다. SSO 프로필도 AWS CLI도 없는 PC에서 Key 로그인은 된다", async () => {
  vi.stubEnv("BATCH_QA_ACCOUNT", "333333333333");
  expect(await startSso("qa", undefined)).toEqual({ error: "no-profile" });
  rmSync(join(home, ".aws"), { recursive: true });
  fake.script = null;
  expect(await startSso("live", undefined)).toEqual({ error: "no-profile" });
  expect(await loginWithKey(ID, SECRET, "qa", async () => "connected")).toEqual({ ok: true });
  expect(fake.spawned).toEqual([]);
});

test("Key는 보고 있는 환경의 계정으로 확인한다. 라이브도 그 계정의 키면 받는다", async () => {
  const check = vi.fn<NonNullable<Parameters<typeof loginWithKey>[3]>>(async () => "connected");
  expect(await loginWithKey(ID, SECRET, "live", check)).toEqual({ ok: true });
  expect(check.mock.calls[0][1]).toMatchObject({ account: LIVE_ACCOUNT });
  for (const env of [undefined, "prd"]) expect(await loginWithKey(ID, SECRET, env, check)).toEqual({ error: "setup" });
  expect(check).toHaveBeenCalledOnce();
});

test("그 환경에 정한 계정의 키가 아니면 저장하지 않는다", async () => {
  expect(await loginWithKey(ID, SECRET, "qa", async () => "mismatch")).toEqual({ error: "account" });
  expect([fake.saved, readChoice()]).toEqual([null, null]);
});

test("SSO 로그인의 결과는 다음 로그인을 받기 전에 남긴다", async () => {
  // 잠금이 풀리는 순간의 상태를 적는다. 그때 남기지 않으면 바로 시작한 다음 로그인의 상태를 지운다.
  let busy = false;
  const released: unknown[] = [];
  globalThis.batchmanAwsWork = {
    result: { error: "failed" },
    get busy() {
      return busy;
    },
    set busy(value) {
      if (busy && !value) released.push([this.sso, this.result]);
      busy = value;
    },
  };
  expect(await loginWithSso()).toEqual({ ok: true });
  expect(released).toEqual([[undefined, { ok: true }]]);
});

test("브라우저 로그인이 끝난 뒤 키를 확인하는 사이에 그만두면 로그인을 바꾸지 않는다", async () => {
  pickKey();
  fake.onRead = () => void cancelSso();
  expect(await loginWithSso()).toEqual({ error: "cancelled" });
  expect(now()).toEqual(KEY_OLD);
});

test.each(["~/custom/config", undefined])("AWS_CONFIG_FILE이 %s일 때 새로 더한 SSO 세션도 바로 읽고, 고른 프로필로 자격 증명을 찾는다", async (path) => {
  vi.stubEnv("AWS_CONFIG_FILE", path);
  const file = path ? join(home, "custom", "config") : join(home, ".aws", "config");
  mkdirSync(join(home, "custom"));
  writeFileSync(file, "");
  expect(profilesOf(ACCOUNT)).toEqual([]);
  writeFileSync(file, CONFIG);
  expect(profilesOf(ACCOUNT)).toEqual(["sample-indented", "sample-sso", "sample-old"]);
  // 세션을 찾았으면 로그인한 적이 없다는 답이 온다.
  const credentials = credentialsFor({ sso: "sample-sso" }, await import("@aws-sdk/credential-providers"));
  await expect((credentials as () => Promise<unknown>)()).rejects.toThrow(/SSO session|sso login|expired|token/i);
  await expect((credentials as () => Promise<unknown>)()).rejects.not.toThrow(/sso-session/);
});

/** 키마다 그 계정이라고 답한다. 다른 계정의 것이면 AWS처럼 다르다고 한다. */
const QA_KEY = "AKIAEXAMPLEEXAMPQAQA";
const LIVE_KEY = "AKIAEXAMPLEEXAMPLIVE";
const byKey: NonNullable<Parameters<typeof loginWithKey>[3]> = async (source, { account }) => {
  const { accessKeyId } = await (source as () => Promise<{ accessKeyId: string }>)();
  return account === (accessKeyId === LIVE_KEY ? LIVE_ACCOUNT : ACCOUNT) ? "connected" : "mismatch";
};
const keyIn = (env: string, key = env === "live" ? LIVE_KEY : QA_KEY) => loginWithKey(key, SECRET, env, byKey);
async function ssoIn(env: string, profile?: string) {
  await startSso(env, profile);
  await finished();
  return ssoProgress();
}
const keyOf = async (account: string) => (await (currentLogin(account).source as () => Promise<{ accessKeyId: string }>)()).accessKeyId;
const KEY_IN = { qa: [{ method: "key", last4: "QAQA" }, QA_KEY], live: [{ method: "key", last4: "LIVE" }, LIVE_KEY] };
const OFF = [{ method: "none" }, null];

test("QA와 라이브에서 저마다 Key로 로그인하면 둘 다 남고, 계정마다 자기 키를 쓴다", async () => {
  expect([await keyIn("qa"), await keyIn("live")]).toEqual([{ ok: true }, { ok: true }]);
  expect([now("qa"), now("live")]).toEqual([KEY_IN.qa, KEY_IN.live]);
  expect([await keyOf(ACCOUNT), await keyOf(LIVE_ACCOUNT)]).toEqual([QA_KEY, LIVE_KEY]);
  expect([...fake.vault.keys()]).toEqual([`aws-key-${ACCOUNT}`, `aws-key-${LIVE_ACCOUNT}`]);
});

test("라이브에서 QA의 Key를 넣으면 저장하지 않고, 쓰던 것은 모두 그대로다", async () => {
  await keyIn("qa");
  const before = [readChoice(), [...fake.vault]];
  expect(await keyIn("live", QA_KEY)).toEqual({ error: "account" });
  expect([readChoice(), [...fake.vault]]).toEqual(before);
  // 저장소의 항목이 뒤바뀌어도 기록과 짝이 맞지 않아 쓰지 않는다.
  await keyIn("live");
  fake.vault.set(`aws-key-${LIVE_ACCOUNT}`, fake.saved!);
  await expect(keyOf(LIVE_ACCOUNT)).rejects.toMatchObject({ name: "CredentialsProviderError" });
});

test("SSO로 로그인해도 다른 계정이 쓰던 Key는 그대로고, 그 계정에서 끊으면 그 계정만 끊긴다", async () => {
  await keyIn("qa");
  globalThis.batchmanAwsRecent = new Map([["x", { at: Date.now() }]]);
  expect(await ssoIn("live")).toEqual({ ok: true });
  expect(globalThis.batchmanAwsRecent?.size).toBe(0); // 화면이 새로 확인한다.
  expect(now("qa")).toEqual(KEY_IN.qa);
  expect(await keyOf(ACCOUNT)).toBe(QA_KEY);
  expect(currentLogin(LIVE_ACCOUNT)).toMatchObject({ method: "sso", source: { sso: "sample-live" } });

  expect(await disconnect(seen("live"))).toEqual({ ok: true });
  expect(currentLogin(LIVE_ACCOUNT)).toMatchObject({ method: null, name: null });
  expect(currentLogin(LIVE_ACCOUNT).source).toBeUndefined();
  expect(now("qa")).toEqual(KEY_IN.qa);
  // 다른 계정에서 로그인해도 되살아나지 않는다.
  expect(await keyIn("qa")).toEqual({ ok: true });
  expect(now("live")).toEqual(OFF);
  expect(await ssoIn("live")).toEqual({ ok: true });
  expect(currentLogin(LIVE_ACCOUNT).source).toEqual({ sso: "sample-live" });
});

test("반대로 QA는 SSO, 라이브는 Key여도 된다", async () => {
  await ssoIn("qa", "sample-sso");
  expect(await keyIn("live")).toEqual({ ok: true });
  expect(currentLogin(ACCOUNT).source).toEqual({ sso: "sample-sso" });
  expect(await keyOf(LIVE_ACCOUNT)).toBe(LIVE_KEY);
});

test.each([
  ["연결 끊기", () => disconnect(seen("live")), OFF],
  ["SSO로 바꾸기", () => ssoIn("live"), [{ method: "sso", profiles: ["sample-live"] }, null]],
])("%s는 그 계정의 Key만 지우고, 지우지 못하면 아무것도 바꾸지 않는다", async (_, run, after) => {
  await keyIn("qa");
  await keyIn("live");
  for (const broken of ["read", "delete"]) {
    Object.assign(fake, { broken: [broken] });
    expect(await run()).toEqual({ error: "key-left" });
    expect([now("qa"), now("live")]).toEqual([KEY_IN.qa, KEY_IN.live]);
  }
  fake.broken = [];
  expect(await run()).toEqual({ ok: true });
  expect([now("qa"), now("live")]).toEqual([KEY_IN.qa, after]);
});

test("기록이 없는 계정은 맞는 SSO 프로필이 하나면 쓰고, SSO 로그인 한 번으로 모든 계정이 된다", async () => {
  expect(await ssoIn("qa", "sample-sso")).toEqual({ ok: true });
  expect(readChoice()?.accounts).toEqual({ [ACCOUNT]: { method: "sso", profiles: ["sample-sso"] } });
  expect(currentLogin(LIVE_ACCOUNT)).toMatchObject({ name: "sample-live", source: { sso: "sample-live" } });
  // Key로 로그인한 계정은 SSO로 넘어가지 않는다.
  await keyIn("qa");
  expect(currentLogin(ACCOUNT)).toMatchObject({ method: "key", source: expect.any(Function) });
});

/** 계정마다 나누기 전의 파일과 항목을 둔다. */
function writeOld(file: object | string, key?: string) {
  mkdirSync(join(home, ".batchman"), { recursive: true });
  writeFileSync(join(home, ".batchman", "aws-login.json"), typeof file === "string" ? file : JSON.stringify(file));
  if (key) fake.vault.set("aws-key", JSON.stringify({ id: OLD_ID, accessKeyId: key, secretAccessKey: "old" }));
}

test.each([
  ["여러 프로필", { profiles: ["sample-live", "sample-old"] }],
  ["더 예전 모양", { profile: "sample-old" }],
])("전에 SSO로 로그인한 PC는 다시 로그인하지 않아도 모든 계정이 이어진다: %s", async (_, picked) => {
  writeOld({ id: OLD_ID, method: "sso", ...picked });
  expect(currentLogin(ACCOUNT)).toMatchObject({ method: "sso", source: { sso: "sample-old" }, id: OLD_ID });
  expect(currentLogin(LIVE_ACCOUNT)).toMatchObject({ method: "sso", source: { sso: "sample-live" } });
  expect(currentLogin(ACCOUNT).keyLeft).toBeUndefined();
  // 한 계정만 바꿔도 다른 계정은 전에 고른 것을 쓴다.
  expect(await keyIn("live")).toEqual({ ok: true });
  expect(currentLogin(ACCOUNT).source).toEqual({ sso: "sample-old" });
  expect(await disconnect(seen("live"))).toEqual({ ok: true });
  expect(currentLogin(ACCOUNT).source).toEqual({ sso: "sample-old" });
});

test.each(["끊음", "깨진 파일"])("전에 연결을 끊은 PC는 모든 계정이 끊긴 채로 있고, 로그인한 계정만 연결된다: %s", async (how) => {
  writeOld(how === "끊음" ? { id: OLD_ID, method: "none" } : "{");
  for (const account of [ACCOUNT, LIVE_ACCOUNT]) expect(currentLogin(account)).toMatchObject({ method: null, name: null });
  expect(await ssoIn("live")).toEqual({ ok: true });
  expect(currentLogin(LIVE_ACCOUNT)).toMatchObject({ method: "sso", source: { sso: "sample-live" } });
  expect(currentLogin(ACCOUNT)).toMatchObject({ method: null, name: null });
  expect(currentLogin(ACCOUNT).source).toBeUndefined();
  expect(await disconnect(seen("live"))).toEqual({ ok: true });
  expect(currentLogin(LIVE_ACCOUNT).source).toBeUndefined();
});

test("전에 Key로 로그인한 PC는 한 번 다시 로그인하고, 예전 항목은 어느 환경에서든 알리고 지울 수 있다", async () => {
  writeOld({ id: OLD_ID, method: "key", last4: "OLD1" }, OLD);
  for (const account of [ACCOUNT, LIVE_ACCOUNT]) {
    expect(currentLogin(account)).toMatchObject({ method: null, name: null, keyLeft: true });
    expect(currentLogin(account).source).toBeUndefined();
  }
  await keyIn("qa");
  await keyIn("live");
  // 모든 계정에서 다시 로그인해도 잊지 않고, 지울 때 지금 쓰는 키는 건드리지 않는다.
  for (const account of [ACCOUNT, LIVE_ACCOUNT]) expect(currentLogin(account).keyLeft).toBe(true);
  expect(await leftKey("live")).toMatchObject({ last4: "OLD1" });
  expect(await forgetKey({ ...(await seenLeft("live")), tag: "x" })).toEqual({ error: "changed" });
  fake.broken = ["delete"];
  expect(await forgetKey(await seenLeft("live"))).toEqual({ error: "key-left" });
  fake.broken = [];
  expect(await forgetKey(await seenLeft("live"))).toEqual({ ok: true });
  expect(fake.vault.has("aws-key")).toBe(false);
  expect([now("qa"), now("live")]).toEqual([KEY_IN.qa, KEY_IN.live]);
  for (const account of [ACCOUNT, LIVE_ACCOUNT]) expect(currentLogin(account).keyLeft).toBeUndefined();
  expect(await forgetKey(await seenLeft("live"))).toEqual({ error: "changed" });
});

test.each([
  ["전에 남은 키가 있다고 적음", () => writeOld({ id: OLD_ID, method: "sso", profiles: ["sample-sso"], keyLeft: true }, OLD)],
  ["선택 파일이 없음", () => void (writeOld("{", OLD), rmSync(join(home, ".batchman"), { recursive: true }))],
  ["깨진 파일", () => writeOld("{", OLD)],
])("예전 항목이 남았으면 로그인한 뒤에도 알린다: %s", async (_, prepare) => {
  for (const login of [() => ssoIn("qa", "sample-sso"), () => keyIn("qa")]) {
    prepare();
    expect(await login()).toEqual({ ok: true });
    expect(currentLogin(ACCOUNT).keyLeft).toBe(true);
    expect(await leftKey("qa")).toMatchObject({ last4: "OLD1" });
  }
});

test("그 계정의 남은 키와 예전 항목이 함께 있으면 하나씩 확인받아 지운다", async () => {
  fake.saved = JSON.stringify({ id: OLD_ID, accessKeyId: QA_KEY, secretAccessKey: "old" });
  writeOld("{", OLD);
  expect(await leftKey("qa")).toMatchObject({ last4: "QAQA" });
  expect(await forgetKey(await seenLeft())).toEqual({ ok: true });
  expect([...fake.vault.keys()]).toEqual(["aws-key"]);
  expect(await leftKey("qa")).toMatchObject({ last4: "OLD1" });
  expect(await forgetKey(await seenLeft())).toEqual({ ok: true });
  expect([fake.vault.size, currentLogin(ACCOUNT).keyLeft]).toEqual([0, undefined]);
  expect(now()).toEqual(OFF);
});

test("새 모양의 파일이 일부만 깨져도 모든 계정을 끊긴 것으로 본다", async () => {
  await keyIn("qa");
  const { id, accounts } = readChoice()!;
  for (const broken of [
    { id, accounts: [] },
    { id, accounts: null },
    { id, accounts: { ...accounts, [LIVE_ACCOUNT]: null } },
    { id, accounts: { ...accounts, live: { method: "none" } } },
    { id, accounts: { [ACCOUNT]: { method: "key", last4: "QAQA" } } },
    { id, accounts, rest: null },
    { id, accounts, rest: accounts[ACCOUNT] },
    { id: "x", accounts },
  ]) {
    writeOld(broken);
    for (const account of [ACCOUNT, LIVE_ACCOUNT]) expect(currentLogin(account)).toEqual({ method: null, name: null, id: "", keyLeft: true });
  }
  // 저장된 키는 알리고 지울 수 있다.
  expect(await leftKey("qa")).toMatchObject({ last4: "QAQA" });
});

test("다른 탭에서 다른 계정의 로그인을 바꿨으면 끊지 않고 다시 확인받는다", async () => {
  await keyIn("qa");
  const before = seen("qa");
  expect(await ssoIn("live")).toEqual({ ok: true });
  expect(await disconnect(before)).toEqual({ error: "changed" });
  expect(now("qa")).toEqual(KEY_IN.qa);
  expect(await disconnect(seen("qa"))).toEqual({ ok: true });
  expect(currentLogin(LIVE_ACCOUNT).source).toEqual({ sso: "sample-live" });
});

test("로그인하는 사이 다른 계정의 로그인과 끊기는 받지 않고, 확인하는 동안 바뀐 다른 계정의 기록을 되돌리지 않는다", async () => {
  await keyIn("live");
  fake.script = HANG;
  await startSso("qa", "sample-sso");
  expect(await disconnect(seen("live"))).toEqual({ error: "busy" });
  expect(await keyIn("live")).toEqual({ error: "busy" });
  cancelSso();
  await finished();
  expect(now("live")).toEqual(KEY_IN.live);
  // 다른 프로세스가 바꾼 것도 남긴다. 파일은 쓰기 직전에 읽는다.
  const check: typeof byKey = async (...args) => {
    const choice = readChoice()!;
    writeChoice({ ...choice, accounts: { ...choice.accounts, [LIVE_ACCOUNT]: { method: "none" } } });
    return byKey(...args);
  };
  expect(await loginWithKey(QA_KEY, SECRET, "qa", check)).toEqual({ ok: true });
  expect([now("qa"), loginOf(readChoice(), LIVE_ACCOUNT)]).toEqual([KEY_IN.qa, { method: "none" }]);
});

test("환경의 계정을 모르면 끊지도 지우지도 않는다. 계정 번호는 답과 로그에 나오지 않는다", async () => {
  await keyIn("qa");
  const target = seen("qa");
  const answers: unknown[] = [];
  for (const env of [undefined, "prd", ACCOUNT]) answers.push(await disconnect({ ...target, env }), await forgetKey({ ...target, env }), await leftKey(env));
  fake.team = { error: "unread" };
  answers.push(await disconnect(target), await forgetKey(target), await leftKey("qa"));
  expect(answers).toEqual(Array(12).fill({ error: "setup" }));
  expect(now("qa")).toEqual(KEY_IN.qa);
  fake.team = undefined;
  Object.assign(fake, { broken: ["save"] });
  answers.push(await keyIn("live"), await keyIn("live", QA_KEY), currentLogin(ACCOUNT), currentLogin(LIVE_ACCOUNT));
  expect(JSON.stringify([answers, logged])).not.toMatch(/\d{12}/);
});

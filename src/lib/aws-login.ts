import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { checkAws, forgetAws, isSeen, type SeenLogin, type Target } from "./aws";
import {
  type AccountLogin,
  type AwsChoice,
  type AwsKey,
  deleteKey,
  isKey,
  keyEntryOf,
  loginOf,
  OLD_KEY,
  profilesOf,
  readChoice,
  saveKey,
  storedKey,
  writeChoice,
} from "./aws-choice";
import { cancelCollect } from "./collect";
import { accountOf, findEnv } from "./envs";
import { teamEnv } from "./team-env";

/** 브라우저로 나가는 값. `aws`의 출력이나 오류 원문을 넣지 않는다. */
export type AwsLoginResult =
  | { ok: true }
  | { pending: true }
  /** 맞는 프로필이 여러 개라 하나를 골라야 한다. */
  | { choose: string[] }
  | {
      error:
        | "busy"
        | "no-cli"
        | "no-profile"
        | "timeout"
        | "cancelled"
        | "refused"
        /** 배치 설정을 읽지 못했거나 이 환경의 계정 번호가 없다. */
        | "setup"
        /** 환경에 정한 계정의 키가 아니다. */
        | "account"
        | "unreachable"
        | "changed"
        | "key-left"
        | "failed";
    };

const SSO_TIMEOUT = 5 * 60_000;

type Work = {
  /** 로그인이나 연결 끊기를 하는 중. 한 번에 하나만 한다. */
  busy: boolean;
  sso?: { child?: ChildProcess; cancelled?: boolean };
  /** 마지막 SSO 로그인의 결과. */
  result: AwsLoginResult;
};

declare global {
  // 화면과 API는 따로 묶이고 `next dev`는 모듈을 다시 읽으므로 모듈 변수로는 나눠 쓸 수 없다.
  var batchmanAwsWork: Work | undefined;
}
const work = () => (globalThis.batchmanAwsWork ??= { busy: false, result: { ok: true } });

/** `settle`은 다음 동작을 받기 전에 결과를 남긴다. */
async function exclusive(job: () => Promise<AwsLoginResult>, settle?: (result: AwsLoginResult) => void): Promise<AwsLoginResult> {
  const now = work();
  if (now.busy) return { error: "busy" };
  now.busy = true;
  let result: AwsLoginResult;
  try {
    result = await job();
  } catch (error) {
    // 원문에는 키나 계정 정보가 들어 있을 수 있어 이름만 남긴다.
    console.error("AWS 로그인 처리 실패", error instanceof Error ? error.name : "");
    result = { error: "failed" };
  }
  settle?.(result);
  now.busy = false;
  return result;
}

/**
 * 지금의 선택. 파일이 없거나 깨졌으면 계정마다 나누기 전의 항목이 저장소에 남았는지 모르므로 직접 본다.
 * 볼 수 없으면 남은 것으로 본다.
 */
async function settled(choice: AwsChoice | null): Promise<AwsChoice> {
  if (choice?.id) return choice;
  const old = await storedKey(OLD_KEY).catch(() => true);
  return { id: "", accounts: {}, ...choice, oldKey: old ? true : undefined };
}

/** `account`의 로그인만 바꾼 선택. 다른 계정의 것은 그대로다. */
const withLogin = (choice: AwsChoice, account: string, login: AccountLogin): AwsChoice => ({ ...choice, id: randomUUID(), accounts: { ...choice.accounts, [account]: login } });

/** 연결을 끊거나 다른 로그인으로 바꾼다. 전의 로그인으로 하던 수집은 바로 멈춘다. */
function switchTo(choice: AwsChoice) {
  writeChoice(choice);
  forgetAws();
  cancelCollect();
}

/** 출력은 받지 않고 버린다. 주소와 코드, 계정 정보가 들어 있을 수 있다. */
function runSsoLogin(profile: string, sso: NonNullable<Work["sso"]>) {
  return new Promise<AwsLoginResult>((resolve) => {
    const child = (sso.child = spawn("aws", ["sso", "login", "--profile", profile], {
      stdio: "ignore",
      timeout: SSO_TIMEOUT,
    }));
    // 서버가 꺼지면 함께 끝낸다. Windows에서 서버가 강제로 꺼질 때는 libuv가 끝낸다.
    const kill = () => child.kill();
    process.once("exit", kill);
    const finish = (result: AwsLoginResult) => {
      process.off("exit", kill);
      resolve(result);
    };
    child.once("error", (error: NodeJS.ErrnoException) =>
      finish({ error: error.code === "ENOENT" ? "no-cli" : "failed" }),
    );
    child.once("exit", (code) => {
      if (sso.cancelled) finish({ error: "cancelled" });
      else if (code === 0) finish({ ok: true });
      else finish({ error: child.killed ? "timeout" : "failed" });
    });
  });
}

/**
 * 그 계정을 Key가 아닌 방식으로 바꾸고, 그 계정에서 지금까지 쓰던 키를 지운다.
 * 쓰던 키가 맞는지 확인되지 않으면 지우지 않고 `keyLeft`를 남겨 사용자가 화면에서 지우게 한다.
 * 키를 확인하는 사이에 `sso`를 그만뒀으면 바꾸지 않는다.
 */
async function leaveKey(
  account: string,
  next: Exclude<AccountLogin, { method: "key" }>,
  before: AwsChoice | null,
  sso?: Work["sso"],
): Promise<AwsLoginResult> {
  const entry = keyEntryOf(account);
  const login = loginOf(before, account);
  const choice = await settled(before);
  const left = withLogin(choice, account, { ...next, keyLeft: true });
  let stored: Awaited<ReturnType<typeof storedKey>> | undefined;
  try {
    stored = await storedKey(entry);
  } catch {}
  if (sso?.cancelled) return { error: "cancelled" };
  if (stored === undefined) {
    if (login?.method === "key") return { error: "key-left" };
    // 키가 있는지 모른다. SSO만 쓰는 사람을 막지 않는다.
    switchTo(left);
    return { ok: true };
  }
  if (!stored) {
    switchTo(withLogin(choice, account, next));
    return { ok: true };
  }
  // 어디서 멈춰도 남은 키를 잊지 않도록 지우기 전에 먼저 적는다.
  switchTo(left);
  if (!isChosen(stored, login)) return { ok: true };
  try {
    await deleteKey(entry);
  } catch {
    writeChoice(before);
    return { error: "key-left" };
  }
  try {
    writeChoice(withLogin(choice, account, next));
  } catch {
    // 이미 바뀌었고 키도 지웠다. 화면에 남은 키를 지우라는 안내만 한 번 더 나온다.
  }
  return { ok: true };
}

/** 보고 있던 환경의 로그인이 어느 계정의 것이어야 하는지. 설정을 읽지 못했거나 계정 번호가 없으면 null. */
async function targetOf(envKey: unknown): Promise<Target | null> {
  const env = findEnv(envKey);
  const team = await teamEnv();
  if (!env || "error" in team) return null;
  const account = accountOf(env, team.vars);
  return account ? { account, region: team.vars("AWS_REGION") } : null;
}

/** 그 계정에서 전에 로그인한 SSO 프로필. 선택 파일을 읽지 못하면 없는 것으로 보고, 로그인한 뒤에 다시 읽어 알린다. */
function remembered(account: string) {
  try {
    const login = loginOf(readChoice(), account);
    return login?.method === "sso" ? login.profiles : [];
  } catch {
    return [];
  }
}

/**
 * 보고 있던 환경의 계정에 맞는 프로필로 로그인한다. 하나면 바로 하고, 여러 개면 전에 고른 것으로 하거나 고르게 한다. `picked`는 사람이 고른 것이다.
 * `other`면 전에 고른 것이 있어도 다시 고르게 한다. 그대로 눌러 같은 것으로 또 가지 않도록 전에 고른 것을 맨 뒤에 둔다.
 * 브라우저 창에서 로그인하는 동안 기다리지 않고 바로 답한다. 결과는 `ssoProgress()`로 묻는다.
 */
export async function startSso(envKey: unknown, picked: unknown, other = false): Promise<AwsLoginResult> {
  const target = await targetOf(envKey);
  if (!target) return { error: "setup" };
  const found = profilesOf(target.account);
  if (!found.length) return { error: "no-profile" };
  let profile = found.find((one) => one === picked);
  if (picked === undefined) {
    const known = found.length > 1 ? remembered(target.account) : found;
    profile = found.find((one) => known.includes(one));
    if (!profile) return { choose: found };
    if (other && found.length > 1) return { choose: [...found.filter((one) => one !== profile), profile] };
  }
  if (!profile) return { error: "no-profile" };
  const now = work();
  if (now.busy) return { error: "busy" };

  const sso: NonNullable<Work["sso"]> = {};
  now.sso = sso;
  void exclusive(async () => {
    const result = await runSsoLogin(profile, sso);
    if (!("ok" in result)) return result;
    return leaveKey(target.account, { method: "sso", profiles: [profile] }, readChoice(), sso);
  }, (result) => {
    now.result = result;
    now.sso = undefined;
  });
  return { pending: true };
}

export const ssoProgress = (): AwsLoginResult => (work().sso ? { pending: true } : work().result);

export function cancelSso(): AwsLoginResult {
  const { sso } = work();
  if (sso?.child) {
    sso.cancelled = true;
    sso.child.kill();
  }
  return ssoProgress();
}

/** AWS가 받아들였고 보고 있던 환경의 계정과 같은 키만 그 계정의 것으로 저장한다. 다른 계정의 로그인은 그대로 둔다. */
export function loginWithKey(accessKeyId: unknown, secret: unknown, envKey: unknown, check = checkAws) {
  return exclusive(async () => {
    const target = await targetOf(envKey);
    if (!target) return { error: "setup" };
    const key: AwsKey = { accessKeyId: String(accessKeyId ?? "").trim(), secretAccessKey: String(secret ?? "").trim() };
    if (!isKey(key)) return { error: "refused" };
    const state = await check(async () => key, target);
    if (state === "mismatch") return { error: "account" };
    if (state !== "connected") return { error: state === "failed" ? "unreachable" : "refused" };

    // 먼저 적는다. 중간에 멈춰도 저장된 키와 `id`가 달라 연결 안 됨으로 보인다.
    const before = readChoice();
    const id = randomUUID();
    switchTo(withLogin(await settled(before), target.account, { method: "key", id, last4: key.accessKeyId.slice(-4) }));
    try {
      await saveKey(keyEntryOf(target.account), id, key);
    } catch (error) {
      writeChoice(before);
      throw error;
    }
    return { ok: true };
  });
}

/** 화면에서 확인한 연결과 보고 있던 환경. `tag`는 `leftKey()`에서 받은 값이다. */
type Seen = SeenLogin & { env?: unknown; tag?: unknown };

/** 저장된 키가 선택한 그 키인지. 쓸 때(`savedKey`)와 같은 조건이다. */
const isChosen = (stored: { id?: string; last4?: string }, login: AccountLogin | null) =>
  login?.method === "key" && stored.id === login.id && stored.last4 === login.last4;

/**
 * 보고 있던 환경의 계정만, batchman에서만 끊는다. 이 PC의 AWS SSO 로그인은 다른 도구도 쓰므로 그대로 둔다.
 * 사용자가 확인한 연결이 그사이 바뀌었거나 저장된 키가 그 키가 아니면 끊지 않는다.
 */
export function disconnect(seen: Seen) {
  return exclusive(async () => {
    const target = await targetOf(seen.env);
    if (!target) return { error: "setup" };
    const { account } = target;
    const choice = readChoice();
    if (!isSeen(seen, choice, account)) return { error: "changed" };
    const login = loginOf(choice, account);
    if (choice && login?.method === "key") {
      const stored = await storedKey(keyEntryOf(account)).catch(() => undefined);
      if (stored === undefined) return { error: "key-left" };
      if (stored && !isChosen(stored, login)) {
        // 키를 바꾸다 멈춘 것이다. 저장된 키는 이미 끊은 것일 수 있어 다시 쓰지 않고, 남은 키로 확인받아 지운다.
        switchTo(withLogin(choice, account, { method: "none", keyLeft: true }));
        return { error: "changed" };
      }
    }
    return leaveKey(account, { method: "none" }, choice);
  });
}

/** 남았을 수 있다고 적어 둔 항목 중 저장소에 실제로 있는 것. 그 계정의 것이 먼저고, 계정마다 나누기 전의 것이 다음이다. */
async function storedLeft(choice: AwsChoice | null, account: string) {
  const entries = [loginOf(choice, account)?.keyLeft && keyEntryOf(account), choice?.oldKey && OLD_KEY];
  const found = [];
  for (const entry of entries) {
    const stored = entry && (await storedKey(entry));
    if (stored) found.push({ ...stored, entry });
  }
  return found;
}

/** 지우기 전에 사용자에게 보일, 지금 저장소에 남은 키. 둘이면 하나씩 확인받는다. */
export async function leftKey(envKey: unknown): Promise<{ tag: string | null; last4?: string } | { error: "key-left" | "setup" }> {
  const target = await targetOf(envKey);
  if (!target) return { error: "setup" };
  try {
    const [stored] = await storedLeft(readChoice(), target.account);
    return { tag: stored?.tag ?? null, last4: stored?.last4 };
  } catch {
    return { error: "key-left" };
  }
}

/** 남은 키를 지운다. 지금 연결은 그대로 둔다. 확인한 뒤 저장소의 키가 바뀌었으면 지우지 않는다. */
export function forgetKey(seen: Seen) {
  return exclusive(async () => {
    const target = await targetOf(seen.env);
    if (!target) return { error: "setup" };
    const { account } = target;
    const choice = readChoice();
    const login = loginOf(choice, account);
    if (!choice || !isSeen(seen, choice, account) || !(login?.keyLeft || choice.oldKey)) return { error: "changed" };
    let others;
    try {
      const [stored, ...more] = await storedLeft(choice, account);
      if (seen.tag !== (stored?.tag ?? null)) return { error: "changed" };
      if (stored) await deleteKey(stored.entry);
      others = more;
    } catch {
      return { error: "key-left" };
    }
    // 그 계정의 것을 먼저 지우므로, 더 있으면 계정마다 나누기 전의 것이다.
    const rest = { ...choice, id: randomUUID(), oldKey: others.length ? true : undefined } as const;
    writeChoice(login?.keyLeft ? withLogin(rest, account, { ...login, keyLeft: undefined }) : rest);
    return { ok: true };
  });
}

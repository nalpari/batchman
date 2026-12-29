import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { checkAws, forgetAws, isSeen, type SeenLogin } from "./aws";
import {
  type AwsChoice,
  type AwsKey,
  deleteKey,
  isKey,
  readChoice,
  saveKey,
  ssoProfiles,
  storedKey,
  writeChoice,
} from "./aws-choice";
import { cancelCollect } from "./collect";
import { ENVS, findEnv, isOwnProfile, profileOf } from "./envs";

/** 브라우저로 나가는 값. `aws`의 출력이나 오류 원문을 넣지 않는다. */
export type AwsLoginResult =
  | { ok: true }
  | { pending: true }
  | {
      error:
        | "busy"
        | "no-cli"
        | "no-profile"
        | "timeout"
        | "cancelled"
        | "refused"
        /** 프로필을 따로 둔 환경이라 Key를 받지 않는다. */
        | "sso-only"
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

async function exclusive(job: () => Promise<AwsLoginResult>): Promise<AwsLoginResult> {
  const now = work();
  if (now.busy) return { error: "busy" };
  now.busy = true;
  try {
    return await job();
  } catch (error) {
    // 원문에는 키나 계정 정보가 들어 있을 수 있어 이름만 남긴다.
    console.error("AWS 로그인 처리 실패", error instanceof Error ? error.name : "");
    return { error: "failed" };
  } finally {
    now.busy = false;
  }
}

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
 * Key가 아닌 방식으로 바꾸고, 지금까지 쓰던 키를 지운다.
 * 쓰던 키가 맞는지 확인되지 않으면 지우지 않고 `keyLeft`를 남겨 사용자가 화면에서 지우게 한다.
 */
async function leaveKey(
  next: Exclude<AwsChoice, { method: "key" }>,
  before: AwsChoice | null,
): Promise<AwsLoginResult> {
  const left = { ...next, keyLeft: true } as const;
  let stored;
  try {
    stored = await storedKey();
  } catch {
    if (before?.method === "key") return { error: "key-left" };
    // 키가 있는지 모른다. SSO만 쓰는 사람을 막지 않는다.
    switchTo(left);
    return { ok: true };
  }
  if (!stored) {
    switchTo(next);
    return { ok: true };
  }
  // 어디서 멈춰도 남은 키를 잊지 않도록 지우기 전에 먼저 적는다.
  switchTo(left);
  if (!isChosen(stored, before)) return { ok: true };
  try {
    await deleteKey();
  } catch {
    writeChoice(before);
    return { error: "key-left" };
  }
  try {
    writeChoice(next);
  } catch {
    // 이미 바뀌었고 키도 지웠다. 화면에 남은 키를 지우라는 안내만 한 번 더 나온다.
  }
  return { ok: true };
}

/**
 * 환경에 따로 둔 프로필로 로그인했다고 그 환경에만 적는다. 함께 쓰는 선택과 저장한 키는 다른 환경이 쓰므로 그대로 둔다.
 * 프로필 이름은 적지 않는다. 적어 두면 그 설정을 지우거나 바꿨을 때 다른 환경이 그 계정을 읽는다.
 */
function openOwn(profile: string) {
  const id = randomUUID();
  const envs = ENVS.filter((env) => profileOf(env) === profile).map(({ key }) => [key, id]);
  const before = readChoice() ?? { id, method: "sso" };
  const kept = before.method === "sso" && isOwnProfile(before.profile) ? { ...before, profile: undefined } : before;
  // 선택 파일이 깨졌으면 `id`가 비어 있다. 그대로 적으면 다시 깨진 것으로 읽는다.
  switchTo({ ...kept, id: kept.id || id, own: { ...kept.own, ...Object.fromEntries(envs) } });
}

/** 브라우저 창에서 로그인하는 동안 기다리지 않고 바로 답한다. 결과는 `ssoProgress()`로 묻는다. `envKey`는 보고 있던 환경이다. */
export async function startSso(profile: unknown, envKey?: unknown): Promise<AwsLoginResult> {
  if (typeof profile !== "string" || !(await ssoProfiles()).includes(profile)) return { error: "no-profile" };
  const now = work();
  if (now.busy) return { error: "busy" };

  const sso: NonNullable<Work["sso"]> = {};
  now.sso = sso;
  void exclusive(async () => {
    const result = await runSsoLogin(profile, sso);
    if (!("ok" in result)) return result;
    const env = findEnv(envKey);
    // `AWS_PROFILE`이기도 한 프로필은 그것을 정한 환경에서 로그인했을 때만 그 환경의 것이다.
    if (isOwnProfile(profile) || (env && profileOf(env) === profile)) {
      openOwn(profile);
      return { ok: true };
    }
    return leaveKey({ id: randomUUID(), method: "sso", profile }, readChoice());
  }).then((result) => {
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

/**
 * AWS가 받아들인 키만 저장한다. `envKey`는 보고 있던 환경이다.
 * 저장한 키는 프로필을 따로 두지 않은 환경이 함께 쓰므로, 따로 둔 환경에서는 받지 않는다. 그 계정의 키로 다른 환경을 읽게 된다.
 */
export function loginWithKey(accessKeyId: unknown, secret: unknown, envKey: unknown, check = checkAws) {
  return exclusive(async () => {
    const env = findEnv(envKey);
    if (!env || profileOf(env)) return { error: "sso-only" };
    const key: AwsKey = { accessKeyId: String(accessKeyId ?? "").trim(), secretAccessKey: String(secret ?? "").trim() };
    if (!isKey(key)) return { error: "refused" };
    const state = await check(async () => key, env);
    if (state === "mismatch") return { error: "account" };
    if (state !== "connected") return { error: state === "failed" ? "unreachable" : "refused" };

    // 먼저 적는다. 중간에 멈춰도 저장된 키와 `id`가 달라 연결 안 됨으로 보인다.
    const before = readChoice();
    const id = randomUUID();
    switchTo({ id, method: "key", last4: key.accessKeyId.slice(-4) });
    try {
      await saveKey(id, key);
    } catch (error) {
      writeChoice(before);
      throw error;
    }
    return { ok: true };
  });
}

/** 화면에서 확인한 연결. `tag`는 `leftKey()`에서 받은 값이다. */
type Seen = SeenLogin & { tag?: unknown };

/** 저장된 키가 선택한 그 키인지. 쓸 때(`savedKey`)와 같은 조건이다. */
const isChosen = (stored: { id?: string; last4?: string }, choice: AwsChoice | null) =>
  choice?.method === "key" && stored.id === choice.id && stored.last4 === choice.last4;

/**
 * batchman에서만 끊는다. 이 PC의 AWS SSO 로그인은 다른 도구도 쓰므로 그대로 둔다.
 * 사용자가 확인한 연결이 그사이 바뀌었거나 저장된 키가 그 키가 아니면 끊지 않는다.
 */
export function disconnect(seen: Seen) {
  return exclusive(async () => {
    const choice = readChoice();
    if (!isSeen(seen, choice)) return { error: "changed" };
    if (choice?.method === "key" && seen.method === "sso") {
      // 사용자가 확인한 것은 환경에 따로 둔 프로필이다. 그것만 끊고 다른 환경이 쓰는 키는 지우지 않는다.
      switchTo({ ...choice, own: Object.fromEntries(Object.entries(choice.own ?? {}).filter(([, id]) => id !== seen.id)) });
      return { ok: true };
    }
    const next = { id: randomUUID(), method: "none" } as const;
    if (choice?.method === "key") {
      const stored = await storedKey().catch(() => undefined);
      if (stored === undefined) return { error: "key-left" };
      if (stored && !isChosen(stored, choice)) {
        // 키를 바꾸다 멈춘 것이다. 저장된 키는 이미 끊은 것일 수 있어 다시 쓰지 않고, 남은 키로 확인받아 지운다.
        switchTo({ ...next, keyLeft: true });
        return { error: "changed" };
      }
    }
    return leaveKey(next, choice);
  });
}

/** 지우기 전에 사용자에게 보일, 지금 저장소에 남은 키. */
export async function leftKey(): Promise<{ tag: string | null; last4?: string } | { error: "key-left" }> {
  try {
    const stored = await storedKey();
    return { tag: stored?.tag ?? null, last4: stored?.last4 };
  } catch {
    return { error: "key-left" };
  }
}

/** 남은 키를 지운다. 지금 연결은 그대로 둔다. 확인한 뒤 저장소의 키가 바뀌었으면 지우지 않는다. */
export function forgetKey(seen: Seen) {
  return exclusive(async () => {
    const choice = readChoice();
    if (!isSeen(seen, choice) || !choice || choice.method === "key" || !choice.keyLeft) return { error: "changed" };
    try {
      const stored = await storedKey();
      if (seen.tag !== (stored?.tag ?? null)) return { error: "changed" };
      await deleteKey();
    } catch {
      return { error: "key-left" };
    }
    writeChoice({ ...choice, id: randomUUID(), keyLeft: undefined });
    return { ok: true };
  });
}

import type { GetCallerIdentityCommandOutput } from "@aws-sdk/client-sts";
import { getAllowedUser } from "./auth";
import { type AwsChoice, type AwsKey, configFilepath, keyEntryOf, loginOf, profilesOf, readChoice, savedKey } from "./aws-choice";
import { accountOf, type Env } from "./envs";
import { isLocalRequest } from "./local";
import { teamEnv } from "./team-env";

/** 브라우저로 나가는 값. 계정 번호, ARN, 오류 원문을 넣지 않는다. */
export type AwsStatus = {
  /** `failed`는 네트워크 등의 문제로 연결됐는지 알 수 없는 것이다. `mismatch`는 환경에 정한 계정이 아닌 것이다. */
  state: "connected" | "disconnected" | "failed" | "mismatch";
  /** 화면에서 고른 방식. 고르지 않았거나 연결을 끊었으면 null. */
  method: "sso" | "key" | null;
  /** 프로필 이름이나 가린 Access Key ID. 쓸 로그인이 없으면 null. */
  name: string | null;
  /** 어느 계정에서든 로그인이나 끊기를 할 때마다 바뀌는 값. 수집하거나 끊거나 키를 지울 때 화면에서 본 뒤로 바뀌었는지 확인한다. 고른 적이 없으면 없다. */
  id?: string;
  /** 저장한 키가 남아 있을 수 있어 지우라고 안내한다. */
  keyLeft?: true;
  /** 이 환경의 계정에 맞는 SSO 프로필이 이 PC에 없거나, 여러 개다. 여러 개인데 `name`이 없으면 고르지 않은 것이다. */
  profiles?: "none" | "many";
  /** AWS에 묻지 못한 이유. 배치 설정의 표가 없거나, 설정을 읽지 못했거나, 이 환경의 계정 번호가 없다. */
  setup?: "sql" | "unread" | "account";
};

/** SSO로 쓸 프로필이나 키를 주는 함수. */
export type Source = { sso: string } | (() => Promise<AwsKey>);
/** 로그인이 어느 계정의 것이어야 하는지와, STS에 물을 리전. */
export type Target = { account: string; region?: string };

const TIMEOUT = 8_000;

type Login = Omit<AwsStatus, "state" | "setup"> & { source?: Source };

/**
 * 어느 로그인을 쓸지는 여기서만 정한다. `account`에서 Key로 로그인했으면 그 키만, 아니면 그 계정의 SSO 프로필만 쓴다.
 * 쓸 것이 없으면 `source`가 없다. 다른 계정의 로그인이나 기본 자격 증명으로 넘어가지 않는다. 계정은 읽기 전에 `checkAws()`가 다시 확인한다.
 */
export function currentLogin(account: string | undefined, choice = readChoice()): Login {
  const none = { method: null, name: null, id: choice?.id };
  if (!account) return none;
  const picked = loginOf(choice, account);
  const keyLeft = picked?.keyLeft ?? choice?.oldKey;
  if (picked?.method === "none") return { ...none, keyLeft };
  if (picked?.method === "key") {
    const { id, last4 } = picked;
    return { method: "key", name: `****${last4}`, id: choice?.id, keyLeft, source: () => savedKey(keyEntryOf(account), id, last4) };
  }
  const login = { ...none, method: picked?.method ?? null, keyLeft };
  const found = profilesOf(account);
  const name = found.length === 1 ? found[0] : found.find((one) => picked?.profiles.includes(one));
  if (!name) return { ...login, profiles: found.length ? "many" : "none" };
  return { ...login, name, source: { sso: name }, profiles: found.length > 1 ? "many" : undefined };
}

/** 화면에서 본 로그인. 브라우저가 `AwsStatus`에서 받은 값을 그대로 돌려보낸다. */
export type SeenLogin = { method?: unknown; name?: unknown; id?: unknown };

/** 화면에서 본 `account`의 로그인이 지금도 그대로인지. 끝 4자리가 같은 다른 키나 같은 프로필의 재로그인도 구분한다. 프로필 이름은 쓸 때마다 찾는 것이라 보지 않는다. */
export function isSeen({ method, name, id }: SeenLogin, choice: AwsChoice | null, account: string) {
  const picked = loginOf(choice, account);
  return id === choice?.id && method === (!picked || picked.method === "none" ? null : picked.method) && (picked?.method !== "key" || name === `****${picked.last4}`);
}

const ignore = () => {};
/** SDK는 자격 증명을 갱신하지 못하면 계정 정보가 든 오류 원문을 콘솔에 찍는다. 이것을 넘기면 찍지 않는다. */
export const silent = { debug: ignore, info: ignore, warn: ignore, error: ignore };

type Providers = typeof import("@aws-sdk/credential-providers");

/** 고른 로그인으로만 자격 증명을 찾는다. SDK의 기본 체인은 못 찾으면 서버에 붙은 역할로 넘어가고, 프로필의 고정 키를 SSO보다 먼저 쓰므로 쓰지 않는다. */
export function credentialsFor(source: Source, { fromSSO }: Providers) {
  // 앱을 켠 뒤에 바꾼 설정과 로그인도 읽는다.
  return typeof source === "function" ? source : fromSSO({ profile: source.sso, ignoreCache: true, logger: silent, configFilepath: configFilepath() });
}

type Done = (error: unknown, identity?: GetCallerIdentityCommandOutput) => void;

/**
 * 자격 증명이 통하는지 AWS에 한 번 물어본다. 답을 Promise가 아니라 콜백으로 넘긴다.
 * `next dev`는 화면을 만들며 `await`한 값과 오류를 개발용 웹소켓으로 브라우저에 보내기 때문이다.
 */
function askAws(source: Source, region: string | undefined, done: Done) {
  // 가드가 꺼져 있으면 SDK를 읽지도 않도록 여기서 가져온다.
  Promise.all([import("@aws-sdk/client-sts"), import("@aws-sdk/credential-providers")])
    .then(([{ GetCallerIdentityCommand, STSClient }, providers]) => {
      const client = new STSClient({
        region: region ?? "us-east-1", // 어느 리전에 물어도 답이 같아 가까운 곳에 묻는다.
        credentials: credentialsFor(source, providers),
      });
      client.send(new GetCallerIdentityCommand(), (error, identity) => {
        client.destroy();
        done(error, identity);
      });
    })
    .catch(done);
}

/** 화면이 같은 신원을 다시 쓰는 시간. */
const RECENT = 20_000;
type Recent = { at: number; waiting?: Done[]; identity?: GetCallerIdentityCommandOutput };
declare global {
  // 화면과 API가 따로 묶여도 로그인을 바꾸면 함께 잊어야 한다.
  var batchmanAwsRecent: Map<string, Recent> | undefined;
}
const recents = () => (globalThis.batchmanAwsRecent ??= new Map());

/** AWS가 아닌 곳이 준 200 응답도 SDK는 성공으로 본다. */
const isIdentity = (identity?: GetCallerIdentityCommandOutput) => Boolean(identity?.Account?.trim() && identity.Arn?.trim() && identity.UserId?.trim());

/** 로그인을 바꿨거나 AWS가 거절했으면 전에 확인한 것을 잊는다. */
export const forgetAws = () => recents().clear();

/**
 * 화면의 상태에만 쓴다. 통한 신원은 잠깐 다시 쓰고, 묻는 중이면 그 답을 함께 받는다. AWS를 읽기 전의 확인에는 쓰지 않는다.
 * 실패는 기억하지 않고, 계정 대조는 여기서 하지 않아 볼 때마다 한다. Key는 저장소의 것이 바뀔 수 있어 언제나 새로 묻는다.
 */
export function askRecently(source: Source, region: string | undefined, done: Done) {
  if (typeof source === "function") return askAws(source, region, done);
  const known = recents();
  const key = source.sso;
  const last = known.get(key);
  const age = last ? Date.now() - last.at : 0;
  if (last?.waiting && age < TIMEOUT) return void last.waiting.push(done);
  if (last?.identity && age < RECENT) return done(null, last.identity);
  const mine: Recent = { at: Date.now(), waiting: [done] };
  known.set(key, mine);
  askAws(source, region, (error, identity) => {
    const waiting = mine.waiting ?? [];
    Object.assign(mine, { at: Date.now(), waiting: undefined, identity });
    if ((error || !isIdentity(identity)) && known.get(key) === mine) known.delete(key);
    for (const one of waiting) one(error, identity);
  });
}

export const NETWORK = /ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|TimeoutError|socket hang up/;
const NO_LOGIN =
  /^(CredentialsProviderError|TokenProviderError|ExpiredToken(Exception)?|InvalidClientTokenId|SignatureDoesNotMatch|UnrecognizedClientException|UnauthorizedException)$/;

export function stateOf(error: unknown): "disconnected" | "failed" {
  const { name, message } = error instanceof Error ? error : { name: "", message: "" };
  // SDK는 SSO 로그인 중 난 네트워크 오류도 자격 증명 오류로 감싸므로, 이름보다 먼저 본다.
  if (NETWORK.test(`${name} ${message}`)) return "failed";
  return NO_LOGIN.test(name) ? "disconnected" : "failed";
}

/** 답과 오류 원문은 이 안에서만 보고 버린다. 밖으로는 판정만 나간다. 다른 계정의 로그인이면 연결됐다고 하지 않는다. */
export function checkAws(source: Source, { account, region }: Target, ask = askAws) {
  return new Promise<AwsStatus["state"]>((resolve) => {
    const fail = (error: unknown) => {
      clearTimeout(timer);
      const state = stateOf(error);
      // 오류 원문에는 계정 번호나 ARN이 들어 있을 수 있어 이름만 남긴다.
      if (state === "failed") console.error("AWS 연결 확인 실패", error instanceof Error ? error.name : "");
      resolve(state);
    };
    const timer = setTimeout(() => fail(new DOMException("", "TimeoutError")), TIMEOUT);
    ask(source, region, (error, identity) => {
      if (error) return fail(error);
      if (!isIdentity(identity)) return fail(new Error());
      clearTimeout(timer);
      resolve(account === identity!.Account!.trim() ? "connected" : "mismatch");
    });
  });
}

/** 이 앱을 연 사람의 AWS 로그인이 `env`에서 지금 통하는지. 볼 수 없는 요청이면 null이고 AWS를 부르지 않는다. */
export async function getAwsStatus(ask = askAws, env: Env): Promise<AwsStatus | null> {
  if (!(await isLocalRequest()) || !(await getAllowedUser())) return null;

  let choice;
  try {
    choice = readChoice();
  } catch {
    // 무엇을 골랐는지 모르므로 맞는 프로필로도 묻지 않는다.
    return { state: "disconnected", method: null, name: null };
  }
  const team = await teamEnv();
  const account = "error" in team ? undefined : accountOf(env, team.vars);
  const { source, ...login } = currentLogin(account, choice);
  if ("error" in team) return { state: "failed", ...login, setup: team.error };
  if (!account) return { state: "disconnected", ...login, setup: "account" };
  if (!source) return { state: "disconnected", ...login };
  return { state: await checkAws(source, { account, region: team.vars("AWS_REGION") }, ask), ...login };
}

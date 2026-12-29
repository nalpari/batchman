import type { GetCallerIdentityCommandOutput } from "@aws-sdk/client-sts";
import { getAllowedUser } from "./auth";
import { type AwsKey, readChoice, savedKey } from "./aws-choice";
import { accountOf, type Env, ENVS, isOwnProfile, profileOf } from "./envs";
import { isLocalRequest } from "./local";

/** 브라우저로 나가는 값. 계정 번호, ARN, 오류 원문을 넣지 않는다. */
export type AwsStatus = {
  /** `failed`는 네트워크 등의 문제로 연결됐는지 알 수 없는 것이다. `mismatch`는 환경에 정한 계정이 아닌 것이다. */
  state: "connected" | "disconnected" | "failed" | "mismatch";
  /** 화면에서 고른 방식. 고르지 않아 `AWS_PROFILE`을 쓰거나 연결을 끊었으면 null. */
  method: "sso" | "key" | null;
  /** 프로필 이름이나 가린 Access Key ID. 연결을 끊었으면 null. */
  name: string | null;
  /** 고를 때마다 바뀌는 값. 연결을 끊거나 키를 지울 때 사용자가 본 것이 맞는지 확인한다. 고르지 않았으면 없다. */
  id?: string;
  /** 저장한 키가 남아 있을 수 있어 지우라고 안내한다. */
  keyLeft?: true;
  /** Key로 로그인했는데 이 환경은 프로필을 따로 둔 다른 계정이라 그 키로 볼 수 없다. */
  otherAccount?: true;
  /** 이 환경은 프로필을 따로 두어 Key로 로그인할 수 없다. */
  ssoOnly?: true;
  /** 이 환경의 계정 번호를 틀리게 적어 대조할 수 없다. 이때 `state`는 연결됨이 아니다. */
  badAccount?: true;
};

/** 프로필 이름, SSO만 쓸 프로필, 키를 주는 함수, 또는 기본 자격 증명(`undefined`). */
export type Source = string | { sso: string } | (() => Promise<AwsKey>) | undefined;

const TIMEOUT = 8_000;

/** 쓸 로그인이 없다. 비워 두면 기본 자격 증명으로 읽게 된다. */
const refuse = async () => Promise.reject(Object.assign(new Error(), { name: "CredentialsProviderError" }));

/**
 * 어느 로그인을 쓸지는 여기서만 정한다. `env`에 프로필을 따로 두었으면 그것을 쓴다. 한 번의 SSO 로그인으로 함께 열린다.
 * `env`를 주지 않으면 저장소처럼 환경과 상관없는 것에 쓰는 기본 로그인이다.
 */
export function currentLogin(choice = readChoice(), env?: Env): Omit<AwsStatus, "state" | "ssoOnly" | "badAccount"> & { source?: Source } {
  const own = env && profileOf(env);
  // 그 프로필로 로그인했으면 함께 쓰는 선택이 Key이거나 끊겼어도 연다.
  const ownId = own && choice?.own?.[env.key];
  if (ownId) return { method: "sso", name: own, id: ownId, keyLeft: choice.keyLeft, source: { sso: own } };
  if (choice?.method === "key") {
    const { id, last4 } = choice;
    // 계정마다 이름이 같을 수 있다. 다른 계정의 키로 읽으면 그 기록을 이 환경의 것으로 저장한다.
    if (own) return { method: "key", name: `****${last4}`, id, otherAccount: true, source: refuse };
    return { method: "key", name: `****${last4}`, id, source: () => savedKey(id, last4) };
  }
  if (choice) {
    const { id, keyLeft } = choice;
    if (choice.method === "none") return { method: null, name: null, id, keyLeft, source: refuse };
    // 다른 환경의 프로필로만 로그인했다. 이 환경은 고르기 전과 같다.
    if (own && !choice.profile && choice.own) return { method: null, name: own, id, keyLeft, source: own };
    if (own) return { method: "sso", name: own, id, keyLeft, source: { sso: own } };
    // 환경에 따로 둔 프로필로 로그인했어도 다른 환경까지 그 계정을 읽지 않는다.
    if (!choice.profile || isOwnProfile(choice.profile)) return { ...fallback(), id, keyLeft };
    return { method: "sso", name: choice.profile, id, keyLeft, source: { sso: choice.profile } };
  }
  return own ? { method: null, name: own, source: own } : fallback();
}

/** 화면에서 고르지 않았을 때 쓰는 로그인. */
function fallback() {
  const profile = process.env.AWS_PROFILE?.trim() || undefined;
  return { method: null, name: profile ?? "기본", source: profile };
}

/** 화면에서 본 로그인. 브라우저가 `AwsStatus`에서 받은 값을 그대로 돌려보낸다. */
export type SeenLogin = { method?: unknown; name?: unknown; id?: unknown };

/** 화면에서 본 로그인이 지금도 그대로인지. 끝 4자리가 같은 다른 키나 같은 프로필의 재로그인도 구분한다. */
export function isSeen({ method, name, id }: SeenLogin, choice = readChoice()) {
  // 이름은 보고 있던 환경마다 다르다.
  return [undefined, ...ENVS].some((env) => {
    const now = currentLogin(choice, env);
    return method === now.method && name === now.name && id === now.id;
  });
}

const ignore = () => {};
/** SDK는 자격 증명을 갱신하지 못하면 계정 정보가 든 오류 원문을 콘솔에 찍는다. 이것을 넘기면 찍지 않는다. */
export const silent = { debug: ignore, info: ignore, warn: ignore, error: ignore };

type Providers = typeof import("@aws-sdk/credential-providers");

/** 고른 로그인으로만 자격 증명을 찾는다. SDK의 기본 체인은 프로필을 못 찾으면 서버에 붙은 역할로 넘어가므로 쓰지 않는다. */
export function credentialsFor(source: Source, { createCredentialChain, fromEnv, fromIni, fromSSO }: Providers) {
  // 앱을 켠 뒤에 바꾼 설정과 로그인도 읽는다.
  const options = { ignoreCache: true, logger: silent };
  if (typeof source === "function") return source;
  // `fromIni`는 같은 이름의 고정 키가 있으면 SSO보다 먼저 쓴다. SSO를 골랐으면 SSO로만 찾는다.
  if (typeof source === "object") return fromSSO({ profile: source.sso, ...options });
  const fromProfile = fromIni({ profile: source, ...options });
  return source ? fromProfile : createCredentialChain(fromEnv(), fromProfile);
}

type Done = (error: unknown, identity?: GetCallerIdentityCommandOutput) => void;

/**
 * 자격 증명이 통하는지 AWS에 한 번 물어본다. 답을 Promise가 아니라 콜백으로 넘긴다.
 * `next dev`는 화면을 만들며 `await`한 값과 오류를 개발용 웹소켓으로 브라우저에 보내기 때문이다.
 */
function askAws(source: Source, done: Done) {
  // 가드가 꺼져 있으면 SDK를 읽지도 않도록 여기서 가져온다.
  Promise.all([import("@aws-sdk/client-sts"), import("@aws-sdk/credential-providers")])
    .then(([{ GetCallerIdentityCommand, STSClient }, providers]) => {
      const client = new STSClient({
        region: process.env.AWS_REGION?.trim() || "us-east-1", // 어느 리전에 물어도 답이 같아 가까운 곳에 묻는다.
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
export function askRecently(source: Source, done: Done) {
  if (typeof source === "function") return askAws(source, done);
  const known = recents();
  const key = JSON.stringify(source ?? null);
  const last = known.get(key);
  const age = last ? Date.now() - last.at : 0;
  if (last?.waiting && age < TIMEOUT) return void last.waiting.push(done);
  if (last?.identity && age < RECENT) return done(null, last.identity);
  const mine: Recent = { at: Date.now(), waiting: [done] };
  known.set(key, mine);
  askAws(source, (error, identity) => {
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

/** 답과 오류 원문은 이 안에서만 보고 버린다. 밖으로는 판정만 나간다. `env`에 계정을 정해 두었으면 그 계정인지도 본다. */
export function checkAws(source: Source, env?: Env, ask = askAws) {
  return new Promise<AwsStatus["state"]>((resolve) => {
    const fail = (error: unknown) => {
      clearTimeout(timer);
      const state = stateOf(error);
      // 오류 원문에는 계정 번호나 ARN이 들어 있을 수 있어 이름만 남긴다.
      if (state === "failed") console.error("AWS 연결 확인 실패", error instanceof Error ? error.name : "");
      resolve(state);
    };
    const timer = setTimeout(() => fail(new DOMException("", "TimeoutError")), TIMEOUT);
    ask(source, (error, identity) => {
      if (error) return fail(error);
      if (!isIdentity(identity)) return fail(new Error());
      clearTimeout(timer);
      const account = env && accountOf(env);
      resolve(account === undefined || account === identity!.Account!.trim() ? "connected" : "mismatch");
    });
  });
}

/** 이 앱을 연 사람의 AWS 로그인이 지금 통하는지. 볼 수 없는 요청이면 null이고 AWS를 부르지 않는다. `env`는 보고 있는 환경. */
export async function getAwsStatus(ask = askAws, env?: Env): Promise<AwsStatus | null> {
  if (!(await isLocalRequest()) || !(await getAllowedUser())) return null;

  let current;
  try {
    current = currentLogin(undefined, env);
  } catch {
    // 무엇을 골랐는지 모르므로 기본 프로필로도 묻지 않는다.
    return { state: "disconnected", method: null, name: null };
  }
  const { source, ...rest } = current;
  const login = { ...rest, ...(env && profileOf(env) && { ssoOnly: true as const }), ...(env && accountOf(env) === null && { badAccount: true as const }) };
  if (!login.name) return { state: "disconnected", ...login };
  return { state: await checkAws(source, env, ask), ...login };
}

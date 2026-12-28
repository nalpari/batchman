import type { GetCallerIdentityCommandOutput } from "@aws-sdk/client-sts";
import { getAllowedUser } from "./auth";
import { type AwsKey, readChoice, savedKey } from "./aws-choice";
import { isLocalRequest } from "./local";

/** 브라우저로 나가는 값. 계정 번호, ARN, 오류 원문을 넣지 않는다. */
export type AwsStatus = {
  /** `failed`는 네트워크 등의 문제로 연결됐는지 알 수 없는 것이다. */
  state: "connected" | "disconnected" | "failed";
  /** 화면에서 고른 방식. 고르지 않아 `AWS_PROFILE`을 쓰거나 연결을 끊었으면 null. */
  method: "sso" | "key" | null;
  /** 프로필 이름이나 가린 Access Key ID. 연결을 끊었으면 null. */
  name: string | null;
  /** 고를 때마다 바뀌는 값. 연결을 끊거나 키를 지울 때 사용자가 본 것이 맞는지 확인한다. 고르지 않았으면 없다. */
  id?: string;
  /** 저장한 키가 남아 있을 수 있어 지우라고 안내한다. */
  keyLeft?: true;
};

/** 프로필 이름, SSO만 쓸 프로필, 키를 주는 함수, 또는 기본 자격 증명(`undefined`). */
export type Source = string | { sso: string } | (() => Promise<AwsKey>) | undefined;

const TIMEOUT = 8_000;

/** 어느 로그인을 쓸지는 여기서만 정한다. */
export function currentLogin(choice = readChoice()): Omit<AwsStatus, "state"> & { source?: Source } {
  if (choice?.method === "key") {
    const { id, last4 } = choice;
    return { method: "key", name: `****${last4}`, id, source: () => savedKey(id, last4) };
  }
  if (choice) {
    const { id, keyLeft } = choice;
    if (choice.method === "none") return { method: null, name: null, id, keyLeft };
    return { method: "sso", name: choice.profile, id, keyLeft, source: { sso: choice.profile } };
  }
  const profile = process.env.AWS_PROFILE?.trim() || undefined;
  return { method: null, name: profile ?? "기본", source: profile };
}

/** 화면에서 본 로그인. 브라우저가 `AwsStatus`에서 받은 값을 그대로 돌려보낸다. */
export type SeenLogin = { method?: unknown; name?: unknown; id?: unknown };

/** 화면에서 본 로그인이 지금도 그대로인지. 끝 4자리가 같은 다른 키나 같은 프로필의 재로그인도 구분한다. */
export function isSeen({ method, name, id }: SeenLogin, choice = readChoice()) {
  const now = currentLogin(choice);
  return method === now.method && name === now.name && id === now.id;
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
        region: "us-east-1", // 어느 리전에 물어도 답이 같다.
        credentials: credentialsFor(source, providers),
      });
      client.send(new GetCallerIdentityCommand(), (error, identity) => {
        client.destroy();
        done(error, identity);
      });
    })
    .catch(done);
}

export const NETWORK = /ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|TimeoutError|socket hang up/;
const NO_LOGIN =
  /^(CredentialsProviderError|TokenProviderError|ExpiredToken(Exception)?|InvalidClientTokenId|SignatureDoesNotMatch|UnrecognizedClientException|UnauthorizedException)$/;

export function stateOf(error: unknown): AwsStatus["state"] {
  const { name, message } = error instanceof Error ? error : { name: "", message: "" };
  // SDK는 SSO 로그인 중 난 네트워크 오류도 자격 증명 오류로 감싸므로, 이름보다 먼저 본다.
  if (NETWORK.test(`${name} ${message}`)) return "failed";
  return NO_LOGIN.test(name) ? "disconnected" : "failed";
}

/** 답과 오류 원문은 이 안에서만 보고 버린다. 밖으로는 판정만 나간다. */
export function checkAws(source: Source, ask = askAws) {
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
      // AWS가 아닌 곳이 준 200 응답도 SDK는 성공으로 본다.
      if (!identity?.Account?.trim() || !identity.Arn?.trim() || !identity.UserId?.trim()) return fail(new Error());
      clearTimeout(timer);
      resolve("connected");
    });
  });
}

/** 이 앱을 연 사람의 AWS 로그인이 지금 통하는지. 볼 수 없는 요청이면 null이고 AWS를 부르지 않는다. */
export async function getAwsStatus(ask = askAws): Promise<AwsStatus | null> {
  if (!(await isLocalRequest()) || !(await getAllowedUser())) return null;

  let current;
  try {
    current = currentLogin();
  } catch {
    // 무엇을 골랐는지 모르므로 기본 프로필로도 묻지 않는다.
    return { state: "disconnected", method: null, name: null };
  }
  const { source, ...login } = current;
  if (!login.name) return { state: "disconnected", ...login };
  return { state: await checkAws(source, ask), ...login };
}

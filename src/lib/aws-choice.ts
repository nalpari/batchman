import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * 화면에서 고른 로그인. 비밀이 아닌 값만 넣는다. `none`은 사용자가 연결을 끊은 것이다.
 * `id`는 고를 때마다 새로 만든다. 저장한 키에도 같은 값을 넣어, 화면에서 본 것과 다른 키를 쓰거나 지우지 않게 한다.
 * `sso`에 `profile`이 없으면 환경에 따로 둔 프로필로만 로그인한 것이다. 다른 환경은 `AWS_PROFILE`을 쓴다.
 * `own`은 따로 둔 프로필로 로그인한 환경과 그 로그인의 `id`다. 나머지는 모든 환경이 함께 쓰는 선택이라 그 로그인으로 바꾸지 않는다.
 * `keyLeft`는 저장한 키가 남아 있거나 남았는지 모르는 것이다. 사용자가 지우라고 할 때까지 둔다.
 */
export type AwsChoice = { id: string; own?: Record<string, string> } & (
  | { method: "sso"; profile?: string; keyLeft?: true }
  | { method: "key"; last4: string; keyLeft?: undefined }
  | { method: "none"; keyLeft?: true }
);

export type AwsKey = { accessKeyId: string; secretAccessKey: string };

/** 이 PC에서 고른 것을 적는 파일. */
export const stateFile = (name: string) => join(homedir(), ".batchman", name);
const choiceFile = () => stateFile("aws-login.json");
/** SDK가 읽을 수 있는 프로필 이름. */
const PROFILE = /^[\w@+.%:/-]+$/;
const ID = /^[\da-f-]{36}$/;

export const isKey = ({ accessKeyId, secretAccessKey }: { [name in keyof AwsKey]: unknown }) =>
  typeof accessKeyId === "string" &&
  /^\w{16,128}$/.test(accessKeyId) &&
  typeof secretAccessKey === "string" &&
  /^[\w/+=]{1,256}$/.test(secretAccessKey);

/**
 * 아직 고른 것이 없으면 null. 파일이 있는데 읽지 못하면 던진다. 무엇을 골랐는지 모르는 채로 바꾸거나 지우지 않게 한다.
 * 화면을 만들 때도 부르므로 파일을 `await`하지 않는다(`aws.ts`의 `askAws` 참고).
 */
export function readChoice(): AwsChoice | null {
  let text: string;
  try {
    text = readFileSync(choiceFile(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const { id, method, profile, last4, keyLeft, own } = JSON.parse(text);
    const logins = Object.entries(own ?? {}).filter((one): one is [string, string] => typeof one[1] === "string" && ID.test(one[1]));
    const owned = logins.length > 0 && { own: Object.fromEntries(logins) };
    const left = { ...(keyLeft === true && { keyLeft }), ...owned };
    if (typeof id === "string" && ID.test(id)) {
      if (method === "none") return { id, method, ...left };
      if (method === "sso" && profile === undefined) return { id, method, ...left };
      if (method === "sso" && typeof profile === "string" && PROFILE.test(profile)) {
        return { id, method, profile, ...left };
      }
      if (method === "key" && typeof last4 === "string" && /^\w{4}$/.test(last4)) return { id, method, last4, ...owned };
    }
  } catch {}
  // 내용이 깨졌거나 예전 모양이면 끊었던 연결을 되살리지 않도록 끊긴 것으로 본다.
  return { id: "", method: "none", keyLeft: true };
}

/** 쓰다가 실패해도 전에 쓴 내용이 남는다. null이면 고른 것이 없던 때로 되돌린다. */
export function writeChoice(choice: AwsChoice | null) {
  if (!choice) return rmSync(choiceFile(), { force: true });
  writeState("aws-login.json", choice);
}

export function writeState(name: string, value: object) {
  const temporary = `${stateFile(name)}.tmp`;
  mkdirSync(dirname(temporary), { recursive: true });
  writeFileSync(temporary, JSON.stringify(value));
  renameSync(temporary, stateFile(name));
}

/**
 * `~/.aws/config`에서 `aws sso login`으로 로그인해 바로 쓸 수 있는 프로필. SDK가 읽는 대로 읽는다.
 * 쓰는 함수는 SDK 내부용으로 표시돼 있다. 바뀌면 `aws-login.test.ts`의 목록 테스트가 실패한다.
 */
export async function ssoProfiles(): Promise<string[]> {
  const { loadSharedConfigFiles, loadSsoSessionData } = await import("@smithy/core/config");
  const { configFile } = await loadSharedConfigFiles({ ignoreCache: true });
  const sessions = await loadSsoSessionData();
  return Object.entries(configFile)
    .filter(([name, profile]) => {
      const session = profile.sso_session ? sessions[profile.sso_session] : profile;
      return (
        PROFILE.test(name) &&
        // 프로필이 아닌 섹션도 이런 이름으로 함께 들어온다.
        !/^(sso-session|services)\./.test(name) &&
        session?.sso_start_url &&
        session.sso_region &&
        profile.sso_account_id &&
        profile.sso_role_name
      );
    })
    .map(([name]) => name);
}

/** Windows 자격 증명 관리자나 macOS 키체인의 항목. 쓸 때만 라이브러리를 읽는다. */
export async function vaultEntry(account: string) {
  // 네이티브 모듈은 묶을 수 없어 node_modules에서 바로 읽는다.
  const { Entry } = await import(/* turbopackIgnore: true */ "@napi-rs/keyring");
  return new Entry("batchman", account);
}
const keyEntry = () => vaultEntry("aws-key");

export async function saveKey(id: string, key: AwsKey) {
  (await keyEntry()).setPassword(JSON.stringify({ id, ...key }));
}

/** `saveKey`가 쓴 모양이 아니면 null. */
function parseKey(saved: string): (AwsKey & { id: string }) | null {
  try {
    const key = JSON.parse(saved);
    return ID.test(key.id) && isKey(key) ? key : null;
  } catch {
    return null;
  }
}

declare global {
  // `next dev`가 모듈을 다시 읽어도 같은 항목의 `tag`가 그대로여야 한다.
  var batchmanTagSecret: Buffer | undefined;
}

/**
 * 저장소에 실제로 있는 항목. 없으면 null이다. 비밀 키는 돌려주지 않는다.
 * `tag`는 같은 항목인지 견주는 값이다. 서버를 켤 때마다 달라지고, 여기서 키를 알아낼 수 없다.
 * `id`와 `last4`는 모양이 맞는 키일 때만 있다.
 */
export async function storedKey(): Promise<{ tag: string; id?: string; last4?: string } | null> {
  const saved = (await keyEntry()).getPassword();
  if (saved === null) return null;
  const tag = createHmac("sha256", (globalThis.batchmanTagSecret ??= randomBytes(32))).update(saved).digest("hex");
  const key = parseKey(saved);
  return key ? { tag, id: key.id, last4: key.accessKeyId.slice(-4) } : { tag };
}

/** 화면을 만드는 코드에서 `await`하지 않는다. SDK에만 넘긴다. */
export async function savedKey(id: string, last4: string): Promise<AwsKey> {
  const saved = (await keyEntry()).getPassword();
  const key = saved === null ? null : parseKey(saved);
  // 화면에 보이는 키가 아니면 쓰지 않는다. 이 이름의 오류는 "연결 안 됨"으로 본다.
  if (key?.id !== id || !key.accessKeyId.endsWith(last4)) {
    throw Object.assign(new Error(), { name: "CredentialsProviderError" });
  }
  return { accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey };
}

export async function deleteKey() {
  const entry = await keyEntry();
  // 거짓은 지울 항목이 없었다는 뜻이다. 그런데도 남아 있으면 지우지 못한 것이다.
  if (!entry.deletePassword() && entry.getPassword() !== null) throw new Error("delete failed");
}

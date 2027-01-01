import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * 화면에서 고른 한 계정의 로그인. 비밀이 아닌 값만 넣는다. `none`은 사용자가 연결을 끊은 것이다.
 * 키의 `id`는 저장할 때마다 새로 만든다. 저장한 키에도 같은 값을 넣어, 짝이 맞지 않는 키를 쓰거나 지우지 않게 한다.
 * `profiles`는 로그인한 프로필의 이름. 쓸 때마다 계정으로 다시 찾으므로 다른 계정에는 쓰이지 않는다.
 * `keyLeft`는 이 계정에 저장한 키가 남아 있거나 남았는지 모르는 것이다. 사용자가 지우라고 할 때까지 둔다.
 */
export type AccountLogin =
  | { method: "sso"; profiles: string[]; keyLeft?: true }
  | { method: "key"; id: string; last4: string; keyLeft?: undefined }
  | { method: "none"; keyLeft?: true };
/**
 * 계정마다의 로그인. 계정 번호가 들어 있으므로 통째로 밖에 내보내지 않는다.
 * `id`는 쓸 때마다 새로 만들어, 화면에서 본 뒤로 바뀌었는지 안다.
 * `rest`는 따로 적지 않은 계정의 로그인. 계정마다 나누기 전의 파일에서 온다. 없으면 아직 고르지 않은 것이다.
 * `oldKey`는 그때 쓰던 항목(`OLD_KEY`)이 저장소에 남아 있거나 남았는지 모르는 것이다.
 */
export type AwsChoice = { id: string; accounts: Record<string, AccountLogin>; rest?: Exclude<AccountLogin, { method: "key" }>; oldKey?: true };

/** 그 계정에서 고른 것. 고르지 않았으면 null. */
export const loginOf = (choice: AwsChoice | null, account: string): AccountLogin | null => choice?.accounts[account] ?? choice?.rest ?? null;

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

/** 파일에서 읽은 한 계정의 로그인. 모양이 틀리면 던진다. */
function parseLogin({ method, id, profiles, last4, keyLeft }: Record<string, unknown>): AccountLogin {
  const left = keyLeft === true ? { keyLeft: true as const } : {};
  if (method === "none") return { method, ...left };
  if (method === "sso" && Array.isArray(profiles) && profiles.every((one) => typeof one === "string" && PROFILE.test(one))) return { method, profiles, ...left };
  if (method === "key" && typeof id === "string" && ID.test(id) && typeof last4 === "string" && /^\w{4}$/.test(last4)) return { method, id, last4 };
  throw new Error();
}

/** 계정마다 나누기 전의 파일. 어느 계정의 키인지 적혀 있지 않아, Key로 로그인했으면 끊긴 것으로 보고 다시 로그인하게 한다. */
function parseOld({ profile, profiles = profile === undefined ? [] : [profile], ...old }: Record<string, unknown>): Pick<AwsChoice, "rest" | "oldKey"> {
  const { keyLeft, ...login } = parseLogin({ ...old, profiles }); // 더 전에는 `profile` 하나만 적었다.
  if (login.method === "key") return { rest: { method: "none" }, oldKey: true };
  return { rest: login, ...(keyLeft && { oldKey: true }) };
}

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
    const file = JSON.parse(text);
    const { id, accounts, rest: written, oldKey } = file;
    if (typeof id === "string" && ID.test(id)) {
      if (accounts === undefined) return { id, accounts: {}, ...parseOld(file) };
      const logins = Object.entries(accounts).map(([account, login]) => [account, parseLogin(login as Record<string, unknown>)]);
      const rest = written === undefined ? undefined : parseLogin(written);
      if (!Array.isArray(accounts) && logins.every(([account]) => /^\d{12}$/.test(account as string)) && rest?.method !== "key") {
        return { id, accounts: Object.fromEntries(logins), ...(rest && { rest }), ...(oldKey === true && { oldKey }) };
      }
    }
  } catch {}
  // 내용이 깨졌으면 끊었던 연결을 되살리지 않도록 모든 계정을 끊긴 것으로 본다.
  return { id: "", accounts: {}, rest: { method: "none", keyLeft: true }, oldKey: true };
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

/** AWS 설정 파일의 위치. SDK에도 이것을 넘긴다. SDK는 `~/`로 시작하는 `AWS_CONFIG_FILE`을 SSO 세션을 읽을 때 풀지 않아 미리 푼다. */
export const configFilepath = () => process.env.AWS_CONFIG_FILE?.replace(/^~(?=\/)/, () => homedir()) || join(homedir(), ".aws", "config");

/** 섹션마다의 값. SDK의 파서처럼 읽는다. 값 아래에 들여 쓴 하위 항목은 쓰지 않아 뺀다. */
function parseConfig(text: string) {
  const sections = new Map<string, Map<string, string>>();
  let section: Map<string, string> | undefined;
  let nested = false;
  for (const written of text.split(/\r?\n/)) {
    const line = written.split(/(?:^|\s)[;#]/)[0].trim();
    if (/^\[.*\]$/.test(line)) {
      const name = line.slice(1, -1).replace(/^([\w-]+)\s(["']?)([\w@+.%:/-]+)\2$/, "$1 $3");
      sections.set(name, (section = sections.get(name) ?? new Map()));
      nested = false;
      continue;
    }
    const [, key, value] = line.match(/^([^=]+?)\s*=\s*(.*)$/) ?? [];
    if (!key) continue;
    if (nested && /^\s/.test(written)) continue;
    nested = value === "";
    if (value) section?.set(key, value);
  }
  return sections;
}

/**
 * `~/.aws/config`에서 `aws sso login`으로 로그인해 바로 쓸 수 있는 프로필 중 `account` 계정의 것.
 * 화면을 만들 때도 부른다. 파일에는 다른 계정의 번호도 있으므로 비동기로 읽지 않는다. Promise로 받으면 `then`으로 받아도 `next dev`가 그 값을 브라우저에 보낸다.
 */
export function profilesOf(account: string): string[] {
  let sections;
  try {
    sections = parseConfig(readFileSync(/* turbopackIgnore: true */ configFilepath(), "utf8"));
  } catch {
    return [];
  }
  return [...sections].flatMap(([section, profile]) => {
    const name = section === "default" ? section : (section.match(/^profile (.+)$/)?.[1] ?? "");
    const session = profile.has("sso_session") ? sections.get(`sso-session ${profile.get("sso_session")}`) : profile;
    const usable = PROFILE.test(name) && session?.has("sso_start_url") && session.has("sso_region") && profile.get("sso_account_id") === account && profile.has("sso_role_name");
    return usable ? [name] : [];
  });
}

/** 쓸 때만 라이브러리를 읽는다. 네이티브 모듈은 묶을 수 없어 node_modules에서 바로 읽는다. */
const keyring = () => import(/* turbopackIgnore: true */ "@napi-rs/keyring");
/** Windows 자격 증명 관리자나 macOS 키체인의 항목. */
export async function vaultEntry(account: string) {
  const { Entry } = await keyring();
  return new Entry("batchman", account);
}
/** 그 계정의 키를 두는 항목의 이름. */
export const keyEntryOf = (account: string) => `aws-key-${account}`;
/** 계정마다 나누기 전에 쓰던 항목. 이제 읽어 쓰지 않고, 남았으면 지우게만 한다. */
export const OLD_KEY = "aws-key";

export async function saveKey(entry: string, id: string, key: AwsKey) {
  (await vaultEntry(entry)).setPassword(JSON.stringify({ id, ...key }));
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
export async function storedKey(entry: string): Promise<{ tag: string; id?: string; last4?: string } | null> {
  const saved = (await vaultEntry(entry)).getPassword();
  if (saved === null) return null;
  const tag = createHmac("sha256", (globalThis.batchmanTagSecret ??= randomBytes(32))).update(saved).digest("hex");
  const key = parseKey(saved);
  return key ? { tag, id: key.id, last4: key.accessKeyId.slice(-4) } : { tag };
}

/**
 * 화면을 만드는 코드에서 `await`하지 않는다. SDK에만 넘긴다.
 * 항목의 이름에 계정 번호가 있어 `vaultEntry()`도 쓰지 않는다. `next dev`가 Promise로 받은 항목을 브라우저에 보낸다.
 */
export async function savedKey(entry: string, id: string, last4: string): Promise<AwsKey> {
  const { Entry } = await keyring();
  const saved = new Entry("batchman", entry).getPassword();
  const key = saved === null ? null : parseKey(saved);
  // 화면에 보이는 키가 아니면 쓰지 않는다. 이 이름의 오류는 "연결 안 됨"으로 본다.
  if (key?.id !== id || !key.accessKeyId.endsWith(last4)) {
    throw Object.assign(new Error(), { name: "CredentialsProviderError" });
  }
  return { accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey };
}

export async function deleteKey(name: string) {
  const entry = await vaultEntry(name);
  // 거짓은 지울 항목이 없었다는 뜻이다. 그런데도 남아 있으면 지우지 못한 것이다.
  if (!entry.deletePassword() && entry.getPassword() !== null) throw new Error("delete failed");
}

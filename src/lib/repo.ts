import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { checkAws, credentialsFor, currentLogin } from "./aws";
import { stateFile, vaultEntry, writeState } from "./aws-choice";
import { type CodeCommitRepo, isCodeCommit, parseCodeCommit } from "./code-repo";
import { openCodeCommit } from "./codecommit";
import type { Vars } from "./env-vars";
import { repoAccount } from "./envs";
import { isGithub, isGithubToken, openGithub, parseGithub } from "./github";
import { type RepoClient, RepoError } from "./repo-client";
import { teamEnv } from "./team-env";
import { within } from "./within";

/**
 * 참조하는 저장소. 팀 설정의 것이거나 이 PC에서 연결한 것이다. 비밀이 아닌 값만 넣는다. `token`은 GitHub 토큰을 자격 증명 저장소에 뒀는지다.
 * `id`는 연결할 때마다 새로 만들고, 팀 설정의 것은 `TEAM`이다. 토큰에도 같은 값을 넣어 다른 연결의 토큰을 쓰지 않게 한다.
 */
export type Repo = { id: string } & (({ kind: "codecommit" } & CodeCommitRepo) | { kind: "github"; name: string; token: boolean });

/** 브라우저로 나가는 값. 토큰이나 오류 원문을 넣지 않는다. */
export type RepoResult = { ok: true } | { error: "address" | "vault" | "changed" | "setup" | "live" | RepoError["reason"] };

const TIMEOUT = 20_000;
const FILE = "repo.json";
const ID = /^[\da-f-]{36}$/;
const TOKEN = "github-token";
const TEAM = "team";
const CODE = "code.json";

/** 이 PC에서 연결한 저장소. 없거나 파일의 모양이 틀리면 null. */
export function connectedRepo(): Repo | null {
  try {
    const { id, kind, region, name, account, token } = JSON.parse(readFileSync(stateFile(FILE), "utf8"));
    if (typeof id !== "string" || !ID.test(id)) return null;
    if (kind === "codecommit" && isCodeCommit({ region, name, account })) return { id, kind, region, name, account };
    if (kind === "github" && isGithub(name) && typeof token === "boolean") return { id, kind, name, token };
  } catch {}
  return null;
}

async function dropToken() {
  const entry = await vaultEntry(TOKEN);
  if (!entry.deletePassword() && entry.getPassword() !== null) throw new Error("delete failed");
}
/** 파일이 있는데 읽지 못하면 토큰이 남았는지 모르므로 있는 것으로 본다. */
function mayHaveToken() {
  const repo = connectedRepo();
  if (repo) return repo.kind === "github" && repo.token;
  try {
    readFileSync(stateFile(FILE));
    return true;
  } catch {
    return false;
  }
}

/** 팀 설정의 저장소. 없거나, 라이브에만 쓰는 계정의 것이면 null. */
export function teamRepo(vars: Vars): Repo | null {
  const repo = parseCodeCommit(vars("CODE_REPO"), vars("AWS_REGION") ?? "");
  return repo && repoAccount(vars, repo.account) ? { id: TEAM, kind: "codecommit", ...repo } : null;
}

/** 분석할 때 코드도 보는지. 처음에는 켜져 있다. 껐는지 알 수 없으면 끈 것으로 본다. */
export function readsCode() {
  try {
    return JSON.parse(readFileSync(stateFile(CODE), "utf8"))?.on === true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}
export function setReadsCode(on: unknown): RepoResult {
  if (typeof on !== "boolean") return { error: "failed" };
  try {
    writeState(CODE, { on });
    return { ok: true };
  } catch (error) {
    console.error("코드 보기 저장 실패", (error as NodeJS.ErrnoException).code ?? "");
    return { error: "failed" };
  }
}

/** 분석할 때 볼 저장소. 이 PC에서 연결한 것을 먼저 쓴다. */
export const currentRepo = (vars: Vars) => (readsCode() ? (connectedRepo() ?? teamRepo(vars)) : null);
/** `repo`를 읽기 시작한 뒤로 코드 보기를 끄거나, 연결을 끊거나 바꾸지 않았는지. 다른 프로세스에서 바꾼 것도 알아야 해 파일을 본다. */
export const isConnected = ({ id }: Repo) => readsCode() && (connectedRepo()?.id ?? TEAM) === id;

/** 저장소의 계정에 맞는 로그인. SSO는 그 계정의 프로필만 고르고, Key는 어느 계정의 것인지 먼저 확인한다. */
async function credentialsOf({ account: written }: CodeCommitRepo, vars: Vars) {
  const account = repoAccount(vars, written);
  const source = account && currentLogin(account).source;
  if (!source || (typeof source === "function" && (await checkAws(source, { account, region: vars("AWS_REGION") })) !== "connected")) throw new RepoError("aws");
  return credentialsFor(source, await import("@aws-sdk/credential-providers"));
}

/** 저장소를 읽을 준비를 한다. CodeCommit은 앱의 AWS 로그인을, GitHub는 저장한 토큰을 쓴다. 코드 보기를 끄거나 연결을 바꾸면 그 뒤의 요청은 보내지 않는다. */
export async function openRepo(repo: Repo, vars: Vars): Promise<RepoClient> {
  const check = () => {
    if (!isConnected(repo)) throw new RepoError("changed");
  };
  if (repo.kind === "codecommit") return openCodeCommit(repo, await credentialsOf(repo, vars), check);
  if (!repo.token) return openGithub(repo.name, null, check);
  let saved;
  try {
    saved = JSON.parse((await vaultEntry(TOKEN)).getPassword() ?? "null");
  } catch {}
  if (saved?.id !== repo.id || !isGithubToken(saved.token)) throw new RepoError("token");
  return openGithub(repo.name, saved.token, check);
}

declare global {
  // `aws-login.ts`의 `batchmanAwsWork`와 같은 이유로 전역에 둔다.
  var batchmanRepoChange: Promise<unknown> | undefined;
}
/** 토큰과 파일을 함께 바꾸는 일은 차례로 한다. 겹치면 서로 다른 연결의 것이 남아 토큰을 쓸 수 없다. */
function inTurn(job: () => Promise<RepoResult>) {
  const mine = (globalThis.batchmanRepoChange ?? Promise.resolve()).then(job, job);
  globalThis.batchmanRepoChange = mine;
  return mine;
}

const failed = (error: unknown): RepoResult => {
  const reason = error instanceof RepoError ? error.reason : "failed";
  // 오류 원문에는 계정 정보나 토큰이 들어 있을 수 있어 분류한 이름만 남긴다.
  console.error("저장소 처리 실패", reason);
  return { error: reason };
};

/** 코드를 읽을 수 있는지 확인한 뒤에만 바꾼다. `seen`은 화면에서 본 연결의 `id`. */
export async function connectRepo(kind: unknown, address: unknown, token: unknown, seen: unknown): Promise<RepoResult> {
  const id = randomUUID();
  const secret = typeof token === "string" ? token.trim() : (token ?? "");
  let repo: Repo;
  let open: () => Promise<RepoClient> | RepoClient;
  if (kind === "codecommit") {
    if (!parseCodeCommit(address, "us-east-1")) return { error: "address" };
    const team = await teamEnv();
    const parsed = "error" in team ? null : parseCodeCommit(address, team.vars("AWS_REGION") ?? "");
    if ("error" in team || !parsed || !repoAccount(team.vars)) return { error: "setup" };
    if (!repoAccount(team.vars, parsed.account)) return { error: "live" };
    repo = { id, kind, ...parsed };
    // 아직 연결하기 전이라 `openRepo()`를 쓰지 않는다.
    open = async () => openCodeCommit(parsed, await credentialsOf(parsed, team.vars));
  } else {
    const name = kind === "github" ? parseGithub(address) : null;
    if (!name) return { error: "address" };
    if (secret !== "" && !isGithubToken(secret)) return { error: "token" };
    repo = { id, kind: "github", name, token: secret !== "" };
    open = () => openGithub(name, secret === "" ? null : (secret as string));
  }

  try {
    const signal = AbortSignal.timeout(TIMEOUT);
    repo.name = await within(signal, (async () => (await open()).verify(signal))()).catch((error) => {
      throw signal.aborted ? new RepoError("unreachable") : error;
    });
  } catch (error) {
    return failed(error);
  }
  return inTurn(async () => {
    if (seen !== connectedRepo()?.id) return { error: "changed" };
    try {
      if (repo.kind === "github" && repo.token) (await vaultEntry(TOKEN)).setPassword(JSON.stringify({ id, token: secret }));
      else if (mayHaveToken()) await dropToken();
    } catch {
      return { error: "vault" };
    }
    writeState(FILE, repo);
    return { ok: true };
  });
}

/** 분석할 때 볼 저장소를 지금 읽을 수 있는지. 볼 저장소가 없으면 확인할 것도 없다. */
export async function checkRepo(): Promise<RepoResult> {
  const team = await teamEnv();
  if ("error" in team) return { error: "setup" };
  const repo = currentRepo(team.vars);
  if (!repo) return { ok: true };
  const signal = AbortSignal.timeout(TIMEOUT);
  try {
    await within(signal, (async () => (await openRepo(repo, team.vars)).verify(signal))());
    return { ok: true };
  } catch (error) {
    return failed(signal.aborted ? new RepoError("unreachable") : error);
  }
}

export function disconnectRepo(seen: unknown): Promise<RepoResult> {
  return inTurn(async () => {
    if (seen !== connectedRepo()?.id) return { error: "changed" };
    try {
      if (mayHaveToken()) await dropToken();
    } catch {
      return { error: "vault" };
    }
    rmSync(stateFile(FILE), { force: true });
    return { ok: true };
  });
}

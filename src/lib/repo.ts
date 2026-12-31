import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { credentialsFor, currentLogin, type Source } from "./aws";
import { stateFile, vaultEntry, writeState } from "./aws-choice";
import { type CodeCommitRepo, isCodeCommit, openCodeCommit, parseCodeCommit } from "./codecommit";
import { isGithub, isGithubToken, openGithub, parseGithub } from "./github";
import { type RepoClient, RepoError } from "./repo-client";
import { within } from "./within";

/**
 * 이 PC에서 참조하는 저장소. 비밀이 아닌 값만 넣는다. `token`은 GitHub 토큰을 자격 증명 저장소에 뒀는지다.
 * `id`는 연결할 때마다 새로 만든다. 토큰에도 같은 값을 넣어 다른 연결의 토큰을 쓰지 않게 한다.
 */
export type Repo = { id: string } & (({ kind: "codecommit" } & CodeCommitRepo) | { kind: "github"; name: string; token: boolean });

/** 브라우저로 나가는 값. 토큰이나 오류 원문을 넣지 않는다. */
export type RepoResult = { ok: true } | { error: "address" | "vault" | "changed" | RepoError["reason"] };

const TIMEOUT = 20_000;
const FILE = "repo.json";
const ID = /^[\da-f-]{36}$/;
const TOKEN = "github-token";

/** 연결한 저장소. 없거나 파일의 모양이 틀리면 null. */
export function connectedRepo(): Repo | null {
  try {
    const { id, kind, region, name, token } = JSON.parse(readFileSync(stateFile(FILE), "utf8"));
    if (typeof id !== "string" || !ID.test(id)) return null;
    if (kind === "codecommit" && isCodeCommit({ region, name })) return { id, kind, region, name };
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

/** `repo`를 연결한 뒤로 끊거나 바꾸지 않았는지. 다른 프로세스에서 바꾼 것도 알아야 해 파일을 본다. */
export const isConnected = ({ id }: Repo) => connectedRepo()?.id === id;

/** 저장소를 읽을 준비를 한다. CodeCommit은 앱의 AWS 로그인을, GitHub는 저장한 토큰을 쓴다. 연결을 끊거나 바꾸면 그 뒤의 요청은 보내지 않는다. */
export async function openRepo(repo: Repo, source: Source = currentLogin().source): Promise<RepoClient> {
  const check = () => {
    if (!isConnected(repo)) throw new RepoError("changed");
  };
  if (repo.kind === "codecommit") return openCodeCommit(repo, credentialsFor(source, await import("@aws-sdk/credential-providers")), check);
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
  if (kind === "codecommit") {
    const parsed = parseCodeCommit(address, process.env.AWS_REGION?.trim() ?? "");
    if (!parsed) return { error: "address" };
    if (!currentLogin().name) return { error: "aws" };
    repo = { id, kind, ...parsed };
  } else {
    const name = kind === "github" ? parseGithub(address) : null;
    if (!name) return { error: "address" };
    if (secret !== "" && !isGithubToken(secret)) return { error: "token" };
    repo = { id, kind: "github", name, token: secret !== "" };
  }

  try {
    const signal = AbortSignal.timeout(TIMEOUT);
    // 아직 연결하기 전이라 `openRepo()`를 쓰지 않는다.
    const client =
      repo.kind === "github"
        ? openGithub(repo.name, repo.token ? (secret as string) : null)
        : await openCodeCommit(repo, credentialsFor(currentLogin().source, await import("@aws-sdk/credential-providers")));
    repo.name = await within(signal, client.verify(signal)).catch((error) => {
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

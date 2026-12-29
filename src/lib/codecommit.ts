import type { CodeCommitClientConfig, File, Folder } from "@aws-sdk/client-codecommit";
import { forgetAws, NETWORK, silent, stateOf } from "./aws";
import { isPath, MAX_FILE, pickOne, type RepoClient, RepoError, SKIP } from "./repo-client";

export type CodeCommitRepo = { region: string; name: string };

const REGION = /^[a-z]{2}(?:-[a-z]{2,12}){1,3}-\d{1,2}$/;
/** CodeCommit의 이름 규칙. `.git`으로 끝날 수 없다. */
const NAME = /^(?!\.{1,2}$)(?!.*\.git$)[\w.-]{1,100}$/;
export const isCodeCommit = ({ region, name }: { region?: unknown; name?: unknown }) =>
  typeof region === "string" && REGION.test(region) && typeof name === "string" && NAME.test(name);

/** HTTPS 복제 주소나 저장소 이름. 이름만 적으면 앱의 리전을 쓴다. 리전과 이름만 뽑아 쓰므로 다른 주소로는 가지 않는다. */
export function parseCodeCommit(address: unknown, region: string): CodeCommitRepo | null {
  if (typeof address !== "string") return null;
  const text = address.trim();
  const url = text.match(/^https:\/\/git-codecommit\.([a-z0-9-]+)\.amazonaws\.com\/v1\/repos\/([^/?#%]+)\/?$/);
  const repo = url ? { region: url[1], name: url[2] } : { region, name: text };
  return isCodeCommit(repo) ? repo : null;
}

function toRepoError(error: unknown) {
  if (error instanceof RepoError) return error;
  const { name, message } = error instanceof Error ? error : { name: "", message: "" };
  if (NETWORK.test(`${name} ${message}`)) return new RepoError("unreachable");
  if (name === "RepositoryDoesNotExistException") return new RepoError("notfound");
  if (name === "CommitDoesNotExistException") return new RepoError("empty");
  if (/^AccessDenied|^EncryptionKey/.test(name)) return new RepoError("denied");
  if (stateOf(error) !== "disconnected") return new RepoError("failed");
  forgetAws();
  return new RepoError("aws");
}

/** 한 실행에서 폴더를 이만큼만 본다. 폴더마다 한 번씩 물어야 해서 큰 저장소를 끝까지 볼 수 없다. */
const MAX_FOLDERS = 55;
const LANGUAGES = /^(?:java|kotlin|groovy|scala)$/;

/** 지금 AWS 로그인으로 읽는다. 읽기 명령 세 가지(`GetRepository`, `GetFolder`, `GetFile`)만 쓴다. `check`는 요청할 때마다 먼저 부른다. */
export async function openCodeCommit({ region, name }: CodeCommitRepo, credentials: CodeCommitClientConfig["credentials"], check = () => {}): Promise<RepoClient> {
  // 쓸 때만 SDK를 읽는다.
  const { CodeCommitClient, GetFileCommand, GetFolderCommand, GetRepositoryCommand } = await import("@aws-sdk/client-codecommit");
  const client = new CodeCommitClient({ region, credentials, logger: silent });
  const repositoryName = name;
  const guard = <T>(job: Promise<T>) => job.catch((error) => Promise.reject(toRepoError(error)));

  type Listing = { commitId: string; files: string[]; folders: string[] };
  /** 같은 폴더는 한 번만 읽는다. 없는 폴더는 null. */
  const listings = new Map<string, Promise<Listing | null>>();
  /** 이번 실행에서 본 폴더. 전에 읽어 둔 폴더도 센다. 그래야 같은 저장소에서 실행 순서와 상관없이 같은 곳까지 본다. */
  const seen = new Set<string>();
  /** 한도에 걸려 보지 못한 폴더가 있다. `find`가 찾기 전에 내린다. */
  let cut = false;
  function folder(commitSpecifier: string, folderPath: string, abortSignal: AbortSignal) {
    const key = `${commitSpecifier} ${folderPath}`;
    if (!seen.has(key)) {
      if (seen.size >= MAX_FOLDERS) {
        cut = true;
        return Promise.resolve(null);
      }
      seen.add(key);
    }
    const known = listings.get(key);
    if (known) return known;
    check();
    const names = (list: (File | Folder)[] = []) => list.filter((one) => !("fileMode" in one) || one.fileMode !== "SYMLINK").map(({ relativePath }) => relativePath ?? "").filter(isPath);
    const job = client
      .send(new GetFolderCommand({ repositoryName, commitSpecifier, folderPath: folderPath || "/" }), { abortSignal })
      .then(({ commitId, files, subFolders }) => ({ commitId: commitId!, files: names(files), folders: names(subFolders) }))
      .catch((error) => {
        if (error?.name === "FolderDoesNotExistException") return null;
        listings.delete(key); // 잠깐의 오류를 기억하지 않는다.
        throw error;
      });
    listings.set(key, job);
    return job;
  }

  let head: Promise<string> | undefined;
  const headOf = (abortSignal: AbortSignal) =>
    (head ??= (async () => {
      check();
      const { repositoryMetadata } = await client.send(new GetRepositoryCommand({ repositoryName }), { abortSignal });
      if (!repositoryMetadata?.defaultBranch) throw new RepoError("empty");
      const root = await folder(`refs/heads/${repositoryMetadata.defaultBranch}`, "", abortSignal);
      if (!root) throw new RepoError("empty");
      return root.commitId;
    })().catch((error) => {
      head = undefined;
      throw error;
    }));

  /** 소스가 시작되는 폴더들(`src/main/java`). 모듈로 나뉜 저장소도 두 단계까지 본다. */
  async function* roots(ref: string, signal: AbortSignal) {
    const queue = [{ path: "", depth: 0 }];
    for (const { path, depth } of queue) {
      const at = (child: string) => (path ? `${path}/${child}` : child);
      const here = await folder(ref, path, signal);
      if (here?.folders.includes("src")) {
        const main = await folder(ref, at("src/main"), signal);
        for (const language of main?.folders.filter((child) => LANGUAGES.test(child)) ?? []) yield { root: at(`src/main/${language}`), main: true };
        if (!main) yield { root: at("src"), main: false };
      }
      if (depth < 2) queue.push(...(here?.folders ?? []).filter((child) => child !== "src" && !SKIP.test(child)).map((child) => ({ path: at(child), depth: depth + 1 })));
    }
  }

  return {
    async verify(signal) {
      await guard(headOf(signal));
      return name;
    },

    async resolve(tag, signal) {
      seen.clear(); // 실행마다 여기서 시작한다.
      // 커밋 ID는 40자 전체여야 한다. 이름이 같은 브랜치는 그 이미지를 만든 커밋이 아닐 수 있어 태그만 찾는다.
      const full = tag?.match(/(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/)?.[0];
      const specifier = full ?? (tag && /^[\w.-]{1,128}$/.test(tag) && !tag.includes("..") ? `refs/tags/${tag}` : null);
      return guard(
        (async () => {
          if (specifier) {
            const root = await folder(specifier, "", signal).catch((error) => {
              if (/^(?:CommitDoesNotExist|InvalidCommit)Exception$/.test(error?.name)) return null;
              throw error;
            });
            if (root) return { ref: root.commitId, built: true };
          }
          return { ref: await headOf(signal), built: false };
        })(),
        // 커밋을 찾느라 연 폴더는 세지 않는다. 기본 브랜치는 처음 한 번만 물어서, 세면 실행마다 남는 횟수가 달라진다.
      ).finally(() => seen.clear());
    },

    find: (ref, path, signal) =>
      guard(
        (async () => {
          const parts = path.split("/");
          const file = parts.pop()!;
          const found: { path: string; main: boolean }[] = [];
          cut = false;
          next: for await (const { root, main } of roots(ref, signal)) {
            // 위 폴더의 목록에 있는 것만 연다. 저장소에 없는 라이브러리의 이름은 대개 첫 단계에서 끝난다.
            let at = root;
            for (const part of parts) {
              if (!(await folder(ref, at, signal))?.folders.includes(part)) continue next;
              at = `${at}/${part}`;
            }
            if ((await folder(ref, at, signal))?.files.includes(file)) found.push({ path: `${at}/${file}`, main });
          }
          // 끝까지 보지 못했으면 다른 후보가 더 있을 수 있어 고르지 않는다.
          return cut ? null : pickOne(found);
        })(),
      ),

    async read(ref, filePath, abortSignal) {
      check();
      const { fileContent, fileSize } = await guard(client.send(new GetFileCommand({ repositoryName, commitSpecifier: ref, filePath }), { abortSignal }));
      if (!fileContent || Math.max(fileSize ?? 0, fileContent.byteLength) > MAX_FILE) throw new RepoError("failed");
      return new TextDecoder().decode(fileContent);
    },
  };
}

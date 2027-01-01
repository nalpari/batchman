import { isPath, MAX_FILE, pickOne, type RepoClient, RepoError, SKIP } from "./repo-client";

const API = "https://api.github.com";
const TIMEOUT = 10_000;

/** `owner/repo`. */
const NAME = /^[A-Za-z\d][A-Za-z\d-]{0,38}\/(?!\.{1,2}$)(?!.*\.git$)[\w.-]{1,100}$/;
export const isGithub = (name: unknown) => typeof name === "string" && NAME.test(name);
/** 토큰은 헤더에 들어가므로 모양을 확인한 뒤에만 쓴다. */
export const isGithubToken = (token: unknown): token is string => typeof token === "string" && /^\w{20,255}$/.test(token);

export function parseGithub(address: unknown) {
  if (typeof address !== "string") return null;
  const name = address.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "").replace(/(?<=[^/])\.git$/, "");
  return isGithub(name) ? name : null;
}

/** 정해 둔 주소의 `/repos/<이름>/…`만 읽는다. 다른 주소로 옮겨 가라는 답은 따르지 않는다. */
async function request(name: string, path: string, accept: string, token: string | null, signal: AbortSignal) {
  if (path && !isPath(path.replace(/\?.*$/, ""))) throw new RepoError("failed");
  let response: Response;
  try {
    response = await fetch(new URL(`/repos/${name}${path && `/${path}`}`, API), {
      headers: { accept, "x-github-api-version": "2022-11-28", ...(token && { authorization: `Bearer ${token}` }) },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
    });
  } catch {
    throw new RepoError("unreachable");
  }
  if (response.ok) return response;
  await response.body?.cancel();
  const { status, headers } = response;
  if (status === 429 || (status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")))) throw new RepoError("limited");
  if (status === 401) throw new RepoError("token");
  if (status === 403) throw new RepoError("denied");
  if (status === 409) throw new RepoError("empty");
  // 볼 수 없는 비공개 저장소도 GitHub는 없다고 답한다.
  throw new RepoError(status >= 500 ? "unreachable" : "notfound");
}

const JSON_TYPE = "application/vnd.github+json";

/** 공개 저장소는 토큰 없이 읽는다. `check`는 요청할 때마다 먼저 부른다. 연결을 끊었으면 던진다. */
export function openGithub(name: string, token: string | null, check = () => {}): RepoClient {
  const get = async (repo: string, path: string, accept: string, signal: AbortSignal) => {
    check();
    return request(repo, path, accept, token, signal);
  };
  const commit = async (repo: string, ref: string, signal: AbortSignal) => {
    const sha = (await (await get(repo, `commits/${ref}`, "application/vnd.github.sha", signal)).text()).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new RepoError("failed");
    return sha;
  };
  /** 실패는 기억하지 않는다. */
  const once = <T>(memo: Map<string, Promise<T>>, key: string, job: () => Promise<T>) => {
    const known = memo.get(key) ?? job();
    memo.set(key, known);
    known.catch(() => memo.delete(key));
    return known;
  };

  const heads = new Map<string, Promise<{ name: string; ref: string }>>();
  const head = (signal: AbortSignal) =>
    once(heads, "", async () => {
      const { full_name, default_branch } = await (await get(name, "", JSON_TYPE, signal)).json().catch(() => ({}));
      if (!isGithub(full_name) || typeof default_branch !== "string") throw new RepoError("failed");
      return { name: full_name as string, ref: await commit(full_name, `heads/${default_branch}`, signal) };
    });

  /** 보통 파일의 경로와 내용의 SHA. 링크와 하위 저장소는 넣지 않는다. */
  const trees = new Map<string, Promise<Map<string, string>>>();
  const tree = (ref: string, signal: AbortSignal) =>
    once(trees, ref, async () => {
      const body = await (await get(name, `git/trees/${ref}?recursive=1`, JSON_TYPE, signal)).json().catch(() => null);
      // 잘린 목록에서는 같은 이름의 다른 파일이 빠졌는지 알 수 없다.
      if (!Array.isArray(body?.tree) || body.truncated) throw new RepoError("failed");
      const list: { path?: unknown; type?: unknown; mode?: unknown; sha?: unknown; size?: unknown }[] = body.tree;
      return new Map(
        list
          .filter(({ path, type, mode, sha, size }) => type === "blob" && /^100\d{3}$/.test(String(mode)) && /^[0-9a-f]{40,64}$/.test(String(sha)) && typeof path === "string" && isPath(path) && Number(size) <= MAX_FILE)
          .map(({ path, sha }) => [path as string, sha as string]),
      );
    });

  return {
    verify: async (signal) => (await head(signal)).name,

    async resolve(tag, signal) {
      const id = tag?.match(/(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])/)?.[0];
      const named = tag && /^[\w.-]{1,128}$/.test(tag) && !tag.includes("..") ? `tags/${tag}` : null;
      for (const ref of [id, named]) {
        if (!ref) continue;
        try {
          return { ref: await commit(name, ref, signal), built: true };
        } catch (error) {
          if (!(error instanceof RepoError) || error.reason !== "notfound") throw error;
        }
      }
      return { ref: (await head(signal)).ref, built: false };
    },

    async find(ref, path, signal) {
      const roots = [...(await tree(ref, signal)).keys()].filter((file) => file === path || file.endsWith(`/${path}`)).map((file) => ({ path: file, root: file.slice(0, -path.length) }));
      return pickOne(
        roots
          .filter(({ root }) => !root.split("/").some((folder) => SKIP.test(folder)))
          .map(({ path, root }) => ({ path, main: /(?:^|\/)src\/main\/(?:java|kotlin|groovy|scala)\/$/.test(root) })),
      );
    },

    async read(ref, path, signal) {
      // 경로로 읽으면 링크를 따라간다. 목록에서 본 그 파일의 내용만 받는다.
      const sha = (await tree(ref, signal)).get(path);
      if (!sha) throw new RepoError("notfound");
      const text = await (await get(name, `git/blobs/${sha}`, "application/vnd.github.raw+json", signal)).text();
      if (Buffer.byteLength(text) > MAX_FILE) throw new RepoError("failed");
      return text;
    },
  };
}

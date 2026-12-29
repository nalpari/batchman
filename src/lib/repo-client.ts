/** 연결할 수 있는 저장소의 종류와 화면에 보이는 이름. */
export const REPO_KINDS = { codecommit: "CodeCommit", github: "GitHub" } as const;
export type RepoKind = keyof typeof REPO_KINDS;

/** 저장소를 읽는 방법. 읽기만 한다. 실패하면 `RepoError`를 던진다. */
export type RepoClient = {
  /** 지금 로그인이나 토큰으로 코드를 읽을 수 있는지 확인하고, 저장소가 쓰는 이름을 돌려준다. */
  verify(signal: AbortSignal): Promise<string>;
  /** 볼 커밋. `tag`(실행한 이미지의 태그)로 찾으면 `built`가 참이고, 못 찾으면 기본 브랜치의 최신 커밋이다. */
  resolve(tag: string | null, signal: AbortSignal): Promise<{ ref: string; built: boolean }>;
  /** `com/sample/A.java`처럼 패키지로 끝나는 파일의 저장소 안 경로. 없거나 어느 것인지 알 수 없으면 null. */
  find(ref: string, path: string, signal: AbortSignal): Promise<string | null>;
  read(ref: string, path: string, signal: AbortSignal): Promise<string>;
};

/** 분류한 이유만 담는다. 오류 원문에는 계정 정보나 토큰이 들어 있을 수 있다. */
export class RepoError extends Error {
  readonly reason;
  constructor(reason: "notfound" | "denied" | "empty" | "unreachable" | "aws" | "token" | "limited" | "changed" | "failed") {
    super(reason);
    this.reason = reason;
  }
}

/** 이보다 큰 파일은 읽지 않는다. 사람이 쓴 코드는 이만큼 크지 않다. */
export const MAX_FILE = 1024 * 1024;
/** 저장소 안의 경로로 써도 되는 모양. `..`이나 공백이 든 이름은 쓰지 않는다. */
export const isPath = (path: string) => /^[\w$.@+-]+(?:\/[\w$.@+-]+)*$/.test(path) && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(path);
/** 소스를 찾지 않는 폴더. 문서나 테스트에 같은 이름의 파일이 있을 수 있다. */
export const SKIP = /^(?:\..*|node_modules|build|target|out|dist|docs?|gradle|tests?|testFixtures|integrationTest|examples?)$/;
/** 소스 폴더(`src/main/java`)의 것이 있으면 그 가운데서 고른다. 여럿이면 어느 모듈인지 알 수 없어 고르지 않는다. */
export function pickOne(paths: { path: string; main: boolean }[]) {
  const main = paths.filter((one) => one.main);
  const list = main.length ? main : paths;
  return list.length === 1 ? list[0].path : null;
}

/** `account`는 ARN으로 적었을 때만 있다. */
export type CodeCommitRepo = { region: string; name: string; account?: string };

export const REGION = /^[a-z]{2}(?:-[a-z]{2,12}){1,3}-\d{1,2}$/;
/** CodeCommit의 이름 규칙. `.git`으로 끝날 수 없다. */
const NAME = /^(?!\.{1,2}$)(?!.*\.git$)[\w.-]{1,100}$/;
export const isCodeCommit = ({ region, name, account }: { region?: unknown; name?: unknown; account?: unknown }) =>
  typeof region === "string" &&
  REGION.test(region) &&
  typeof name === "string" &&
  NAME.test(name) &&
  (account === undefined || (typeof account === "string" && /^\d{12}$/.test(account)));

/** ARN, HTTPS 복제 주소, 저장소 이름. 이름만 적으면 앱의 리전을 쓴다. 필요한 값만 뽑아 쓰므로 다른 주소로는 가지 않는다. */
export function parseCodeCommit(address: unknown, region: string): CodeCommitRepo | null {
  if (typeof address !== "string") return null;
  const text = address.trim();
  const arn = text.match(/^arn:aws[a-z-]*:codecommit:([a-z0-9-]+):(\d{12}):([^:/]+)$/);
  const url = text.match(/^https:\/\/git-codecommit\.([a-z0-9-]+)\.amazonaws\.com\/v1\/repos\/([^/?#%]+)\/?$/);
  const repo = arn ? { region: arn[1], name: arn[3], account: arn[2] } : url ? { region: url[1], name: url[2] } : { region, name: text };
  return isCodeCommit(repo) ? repo : null;
}

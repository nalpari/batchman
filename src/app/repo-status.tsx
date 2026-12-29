import { isLocalRequest } from "@/lib/local";
import { connectedRepo } from "@/lib/repo";
import { RepoForm } from "./repo-form";

/** 이 PC에서 켠 앱일 때만 보인다. 토큰이 있는지는 넘기지 않는다. */
export async function RepoConnection() {
  if (!(await isLocalRequest())) return null;
  const repo = connectedRepo();
  return <RepoForm key={repo?.id} repo={repo && { id: repo.id, kind: repo.kind, name: repo.name }} />;
}

import { aiSettings } from "@/lib/analyze";
import { ENVS, missingVars } from "@/lib/envs";
import { isLocalRequest } from "@/lib/local";
import { connectedRepo } from "@/lib/repo";
import { version } from "../../package.json";
import { Settings } from "./settings";

/** 이 PC에서 켠 앱일 때만 보인다. 토큰이 있는지와 설정의 값은 넘기지 않는다. AI 프로그램은 여기서 확인하지 않는다. */
export async function SettingsMenu() {
  if (!(await isLocalRequest())) return null;
  const repo = connectedRepo();
  return <Settings ai={aiSettings()} repo={repo && { id: repo.id, kind: repo.kind, name: repo.name }} envs={ENVS.map((env) => ({ name: env.name, missing: missingVars(env) }))} version={version} />;
}

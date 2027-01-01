import { aiSettings } from "@/lib/analyze";
import { ENVS, missingVars } from "@/lib/envs";
import { isLocalRequest } from "@/lib/local";
import { connectedRepo, readsCode, teamRepo } from "@/lib/repo";
import { teamEnv } from "@/lib/team-env";
import { version } from "../../package.json";
import { Settings } from "./settings";

/** 이 PC에서 켠 앱일 때만 보인다. 토큰이 있는지와 설정의 값은 넘기지 않는다. 저장소는 이름만 넘긴다. AI 프로그램은 여기서 확인하지 않는다. */
export async function SettingsMenu() {
  if (!(await isLocalRequest())) return null;
  const repo = connectedRepo();
  const env = await teamEnv();
  const vars = "vars" in env ? env.vars : null;
  const team = vars && teamRepo(vars);
  const code = {
    name: "코드 저장소",
    missing: vars?.("CODE_REPO") && !team ? ["CODE_REPO (라이브의 AWS 계정이거나 그런지 알 수 없어 쓰지 않음)"] : [],
    note: team ? undefined : "정하지 않음 (CODE_REPO). 코드 없이 분석합니다.",
  };
  return (
    <Settings
      ai={aiSettings()}
      repo={repo && { id: repo.id, kind: repo.kind, name: repo.name }}
      team={team?.name ?? null}
      code={readsCode()}
      envProblem={"error" in env ? env.error : null}
      envs={vars ? [...ENVS.map((one) => ({ name: one.name, missing: missingVars(one, vars) })), code] : []}
      version={version}
    />
  );
}

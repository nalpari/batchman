import { redirect } from "next/navigation";
import { getFailures, isUnfinished } from "@/lib/analyses";
import { analyzeBlock, analyzeProgress } from "@/lib/analyze";
import { getAllowedUser } from "@/lib/auth";
import { envOf, hrefFor } from "@/lib/envs";
import { isLocalRequest } from "@/lib/local";
import { currentTime, getRecentRuns } from "@/lib/runs";
import { teamEnv } from "@/lib/team-env";
import { Account } from "./account";
import { AnalysisWatch } from "./analysis-watch";
import { AwsConnection, Collecting } from "./aws-status";
import { Brand } from "./brand";
import { EnvSwitch } from "./env-switch";
import { Failures } from "./failures";
import { Lead } from "./lead";
import { Night } from "./night";
import { SettingsMenu } from "./settings-status";

// 허용 여부를 확인할 때까지 보여 줄 화면이 없어, 바로 뜨는지 검사하는 대상에서 뺀다.
export const instant = false;

export default async function Home({ searchParams }: PageProps<"/">) {
  const user = await getAllowedUser();
  if (!user) redirect("/auth/denied");

  const env = envOf((await searchParams).env);
  const now = currentTime();
  const progress = analyzeProgress(); // 결과를 읽기 전에 확인한다.
  const local = await isLocalRequest();
  const [recent, failures, team] = await Promise.all([getRecentRuns(env.code, now), getFailures(env.code, now), teamEnv()]);

  return (
    <div className="wrap">
      <header className="top">
        <Brand href={hrefFor("/", env)} />
        <EnvSwitch env={env} vars={"vars" in team ? team.vars : undefined} />
        <AwsConnection env={env} />
        <Account name={user.name} email={user.email} />
        <SettingsMenu />
      </header>
      <main>
        <Lead recent={recent}>
          {/* `next dev`는 넘긴 값을 통째로 브라우저에 보내므로 시각만 넘긴다. */}
          <Collecting env={env} collected={recent && { at: recent.lastCollectedAt, now: recent.now }} />
        </Lead>
        {recent && (
          <Night rows={recent.rows} now={recent.now} lastCollectedAt={recent.lastCollectedAt} />
        )}
        {recent && <Failures env={env} failures={failures} blocked={local ? analyzeBlock() : null} />}
        {local && (
          <AnalysisWatch {...progress} unfinished={failures?.items.filter((item) => isUnfinished(item.analysis)).map(({ id }) => id).join() ?? ""} />
        )}
      </main>
    </div>
  );
}

import { redirect } from "next/navigation";
import { getFailures, isUnfinished } from "@/lib/analyses";
import { analyzeProgress } from "@/lib/analyze";
import { getAllowedUser } from "@/lib/auth";
import { envOf, hrefFor } from "@/lib/envs";
import { isLocalRequest } from "@/lib/local";
import { currentTime, getRecentRuns } from "@/lib/runs";
import { AnalysisWatch } from "./analysis-watch";
import { AwsConnection } from "./aws-status";
import { Brand } from "./brand";
import { EnvSwitch } from "./env-switch";
import { Failures } from "./failures";
import { Lead } from "./lead";
import { Night } from "./night";
import { RepoConnection } from "./repo-status";

// 허용 여부를 확인할 때까지 보여 줄 화면이 없어, 바로 뜨는지 검사하는 대상에서 뺀다.
export const instant = false;

export default async function Home({ searchParams }: PageProps<"/">) {
  const user = await getAllowedUser();
  if (!user) redirect("/auth/denied");

  const env = envOf((await searchParams).env);
  const now = currentTime();
  const progress = analyzeProgress(); // 결과를 읽기 전에 확인한다.
  const [recent, failures] = await Promise.all([getRecentRuns(env.code, now), getFailures(env.code, now)]);

  return (
    <div className="wrap">
      <header className="top">
        <Brand href={hrefFor("/", env)} />
        <EnvSwitch env={env} />
        <RepoConnection />
        {/* `next dev`는 넘긴 값을 통째로 브라우저에 보내므로 시각만 넘긴다. */}
        <AwsConnection env={env} collected={recent && { at: recent.lastCollectedAt, now: recent.now }} />
      </header>
      <main>
        <Lead recent={recent} />
        {recent && (
          <Night rows={recent.rows} now={recent.now} lastCollectedAt={recent.lastCollectedAt} />
        )}
        {recent && <Failures env={env} failures={failures} />}
        {(await isLocalRequest()) && (
          <AnalysisWatch {...progress} unfinished={failures?.items.filter((item) => isUnfinished(item.analysis)).map(({ id }) => id).join() ?? ""} />
        )}
        {/* 계정 메뉴가 들어오기 전의 임시 자리. */}
        <section className="py-10">
          <p className="font-bold">{user.name}</p>
          <p className="dim">{user.email}</p>
          <form action="/auth/signout" method="post" className="mt-4">
            <button className="btn line" type="submit">
              로그아웃
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}

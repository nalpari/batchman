import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { getFailure, isUnfinished } from "@/lib/analyses";
import { aiSettings, analyzeProgress } from "@/lib/analyze";
import { getAllowedUser } from "@/lib/auth";
import { envOf, hrefFor } from "@/lib/envs";
import { isLocalRequest } from "@/lib/local";
import { teamEnv } from "@/lib/team-env";
import { Account } from "../../account";
import { AnalysisWatch } from "../../analysis-watch";
import { Brand } from "../../brand";
import { EnvSwitch } from "../../env-switch";
import { SettingsMenu } from "../../settings-status";
import { Cause } from "./cause";
import { Redo } from "./redo";

export const metadata: Metadata = { title: "실패 상세" };

// 첫 화면과 같은 이유로 바로 뜨는지 검사하는 대상에서 뺀다.
export const instant = false;

export default async function RunPage({ params, searchParams }: PageProps<"/runs/[task]">) {
  const user = await getAllowedUser();
  if (!user) redirect("/auth/denied");
  const { task } = await params;
  const env = envOf((await searchParams).env);
  const progress = analyzeProgress(); // 결과를 읽기 전에 확인한다.
  const [failure, team] = await Promise.all([/^[\w-]{1,64}$/.test(task) ? getFailure(env.code, task) : null, teamEnv()]);
  if (!failure) notFound();
  const local = await isLocalRequest();
  const { blocked, auto } = local ? aiSettings() : { blocked: null, auto: true };
  // 같은 실행이라도 다시 받기 시작할 때마다 새로 기다린다.
  const unfinished = failure === "error" ? "" : failure.redo.running ? `${task}@${failure.redo.since}` : isUnfinished(failure.analysis) ? task : "";

  return (
    <div className="wrap">
      <link
        rel="stylesheet"
        href="https://cdn.jsdelivr.net/gh/joungkyun/font-d2coding@1.3.2/d2coding.css"
        precedence="default"
      />
      <header className="top">
        <Brand href={hrefFor("/", env)} />
        <Link className="dim" href={hrefFor("/", env)}>
          지난 24시간 실행
        </Link>
        <EnvSwitch env={env} vars={"vars" in team ? team.vars : undefined} />
        <Account name={user.name} email={user.email} />
        <SettingsMenu />
      </header>
      <main>
        {failure === "error" ? (
          <p className="py-10">실행 기록을 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.</p>
        ) : (
          <Cause
            failure={failure}
            blocked={blocked}
            auto={auto}
            local={local}
            redo={
              local && (
                // AWS의 답은 늦을 수 있어 결과가 기다리지 않게 한다.
                <Suspense>
                  <Redo env={env} task={task} failure={failure} blocked={blocked} />
                </Suspense>
              )
            }
          />
        )}
      </main>
      {local && <AnalysisWatch {...progress} unfinished={unfinished} />}
    </div>
  );
}

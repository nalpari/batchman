import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getFailure, isUnfinished } from "@/lib/analyses";
import { analyzeBlock, analyzeProgress } from "@/lib/analyze";
import { getAllowedUser } from "@/lib/auth";
import { isLocalRequest } from "@/lib/local";
import { ENV } from "@/lib/runs";
import { AnalysisWatch } from "../../analysis-watch";
import { Brand } from "../../brand";
import { Cause } from "./cause";

export const metadata: Metadata = { title: "실패 상세" };

// 첫 화면과 같은 이유로 바로 뜨는지 검사하는 대상에서 뺀다.
export const instant = false;

export default async function RunPage({ params }: PageProps<"/runs/[task]">) {
  if (!(await getAllowedUser())) redirect("/auth/denied");
  const { task } = await params;
  const progress = analyzeProgress(); // 결과를 읽기 전에 확인한다.
  const failure = /^[\w-]{1,64}$/.test(task) ? await getFailure(ENV, task) : null;
  if (!failure) notFound();

  return (
    <div className="wrap">
      <link
        rel="stylesheet"
        href="https://cdn.jsdelivr.net/gh/joungkyun/font-d2coding@1.3.2/d2coding.css"
        precedence="default"
      />
      <header className="top">
        <Brand href="/" />
        <Link className="dim" href="/">
          지난 24시간 실행
        </Link>
        <span className="dim ml-auto">{ENV.toUpperCase()} 환경</span>
      </header>
      <main>
        {failure === "error" ? (
          <p className="py-10">실행 기록을 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.</p>
        ) : (
          <Cause failure={failure} blocked={analyzeBlock()} />
        )}
      </main>
      {(await isLocalRequest()) && (
        <AnalysisWatch {...progress} unfinished={failure !== "error" && isUnfinished(failure.analysis) ? task : ""} />
      )}
    </div>
  );
}

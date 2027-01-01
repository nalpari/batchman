import type { ReactNode } from "react";
import { type Analysis, type getFailure, isUnfinished } from "@/lib/analyses";
import type { analyzeBlock } from "@/lib/analyze";
import { type Point, PROMPT_WITHHELD } from "@/lib/diagnose";
import { REPO_KINDS } from "@/lib/repo-client";
import { failureReason } from "@/lib/run-lanes";
import { dateTime } from "../../lead";
import { OpenSettings } from "../../settings";
import styles from "./cause.module.css";
import { Prompt } from "./prompt";

export type Failure = Exclude<Awaited<ReturnType<typeof getFailure>>, null | "error">;

// 데이터베이스에서 온 이름으로 찾으므로 객체 대신 Map을 쓴다.
const ERROR = new Map([
  ["aws", "AWS에서 로그를 읽지 못했습니다."],
  ["key", "분석하던 PC에서 AI 프로그램을 찾지 못했거나 로그인이 풀렸습니다."],
  ["credit", "분석하던 AI 구독의 한도가 찼습니다."],
  ["cancelled", "분석하는 중에 멈췄습니다."],
  ["nolog", "이 실행의 로그를 찾지 못했습니다."],
  ["long", "로그가 너무 길거나 읽는 데 오래 걸려 분석하지 못했습니다."],
  ["ai", "AI가 답하지 않았습니다."],
  ["interrupted", "AI의 답을 기다리는 중에 멈췄습니다."],
  ["refused", "AI가 이 로그를 받지 않았습니다."],
  ["withheld", "AI의 답에 다시 실행하라는 말이 있어 보류했습니다."],
  ["invalid", "AI의 답에서 로그로 확인되는 원인을 찾지 못했습니다."],
]);

/** 근거 번호가 다음 줄로 혼자 떨어지지 않게 마지막 낱말과 묶는다. */
function Cited({ text, lines, numbers }: Point & { numbers: Map<number, number> }) {
  const last = text.lastIndexOf(" ") + 1;
  return (
    <p>
      {text.slice(0, last)}
      <span className={styles.keep}>
        {text.slice(last)}
        {lines.map(
          (n) =>
            numbers.has(n) && (
              <a key={n} className={styles.chip} href={`#line-${n}`} aria-label={`근거 ${numbers.get(n)} 로그 보기`}>
                {numbers.get(n)}
              </a>
            ),
        )}
      </span>
    </p>
  );
}

type Blocked = ReturnType<typeof analyzeBlock>;
export const BLOCKED: Record<NonNullable<Blocked>, string> = {
  nochoice: "이 PC에서 분석할 AI를 고르지 않았습니다. AI를 고른 PC에서 분석하면 여기에 나옵니다.",
  install: "고른 AI 프로그램을 이 PC에서 찾지 못했습니다. 설치한 뒤 설정에서 다시 확인하세요.",
  login: "고른 AI에 구독 계정으로 로그인해야 합니다. API 키로 로그인한 것은 쓰지 않습니다. 로그인한 뒤 설정에서 다시 확인하세요.",
  limit: "고른 AI의 구독 한도가 찼습니다. 다른 AI를 고르거나 나중에 설정에서 다시 확인하세요.",
  sql: "분석을 저장할 준비가 되지 않았습니다. Supabase의 SQL Editor에서 supabase/migrations/20261228013000_analyses.sql을 다시 실행하세요.",
};

/** 결과가 없을 때의 제목과 설명. */
function describe(analysis: Exclude<Analysis, { state: "done" }>, blocked: Blocked, auto: boolean): [title: string, text: string] {
  const next = blocked ? BLOCKED[blocked] : auto ? "다음 수집이 끝나면 분석합니다." : "이 PC의 자동 분석이 꺼져 있습니다.";
  switch (analysis.state) {
    case "analyzing":
      return ["로그에서 원인을 찾고 있습니다", "끝나면 이 화면에 원인과 로그 근거가 나옵니다."];
    case "waiting":
      return ["아직 원인을 분석하지 않았습니다", next];
    case "failed":
      return [
        "원인을 분석하지 못했습니다",
        `${ERROR.get(analysis.error) ?? "분석하는 중에 문제가 생겼습니다."} ${analysis.final ? "더 분석하지 않습니다." : next}`,
      ];
    case "nolog":
      return ["시작하지 못해 로그가 없습니다", "컨테이너가 뜨기 전에 멈춰 분석할 로그가 없습니다."];
    case "old":
      return ["원인을 분석하지 않았습니다", "지난 24시간 안에 실패한 실행만 자동으로 분석합니다."];
  }
}

/** 실패한 실행의 원인, 로그 근거, 확인한 점이나 확인하지 못한 점, 수정 프롬프트. AI가 쓴 글은 모두 글자로만 보인다. `local`은 이 PC에서 켠 앱인지, `redo`는 다시 받는 버튼. */
export function Cause({ failure, blocked, auto = true, local = false, redo }: { failure: Failure; blocked: Blocked; auto?: boolean; local?: boolean; redo?: ReactNode }) {
  const { name, stoppedAt, ended, unread, points, unknowns, confirmed, source, prompt, evidence, model, analyzedAt } = failure;
  const analysis = failure.analysis;
  const done = analysis.state === "done";
  const [title, text] = done
    ? [analysis.title, ""]
    : unread
      ? ["분석 결과를 불러오지 못했습니다", "supabase/migrations/20261228013000_analyses.sql을 실행했는지 확인하고 새로고침하세요."]
      : describe(analysis, blocked, auto);
  const dropped = points[0]?.dropped;
  const numbers = new Map(evidence.map(({ n }, i) => [n, i + 1]));

  return (
    <>
      <div className={styles.hero}>
        <p className={styles.meta}>
          <b>{name}</b> {dateTime(stoppedAt)}에 멈춤, {failureReason(ended)}
        </p>
        <h1>{title}</h1>
        <div className={styles.why}>
          {text && <p>{text}</p>}
          {local && blocked && blocked !== "sql" && !unread && analysis.state !== "analyzing" && isUnfinished(analysis) && <OpenSettings blocked={blocked} />}
          {done &&
            points.map((point, i) => <Cited key={i} {...point} numbers={numbers} />)}
        </div>
        {/* 권유를 걸러도 놓칠 수 있어 언제나 보인다. */}
        {done && <p className={styles.notice}>AI가 쓴 설명입니다. 다시 실행할지는 직접 확인하고 판단하세요.</p>}
        {done && typeof dropped === "number" && <p className={styles.redo}>다시 실행하라거나 위험한 지시로 보이는 문장 {dropped}개를 뺐습니다.</p>}
        {done && failure.redo.error && (
          <p className={styles.stale}>새 결과를 받지 못해 이전 결과를 보입니다. {ERROR.get(failure.redo.error) ?? "분석하는 중에 문제가 생겼습니다."}</p>
        )}
        {redo}
      </div>
      {done && (
        <div className={styles.work}>
          <div>
            <section aria-labelledby="unknowns">
              <h2 id="unknowns">{confirmed ? "확인한 점" : "로그로 확인하지 못한 점"}</h2>
              {confirmed?.length ? (
                <ul className={styles.unknowns}>
                  {confirmed.map(({ text, refs }, i) => (
                    <li key={i}>
                      {text}
                      {refs.map(({ file, line }) => (
                        <code key={`${file}:${line}`}>
                          {file}:{line}
                        </code>
                      ))}
                    </li>
                  ))}
                </ul>
              ) : confirmed ? (
                <p className={styles.unknowns}>코드를 봤지만 더 확인한 것이 없습니다.</p>
              ) : unknowns.length > 0 ? (
                <ul className={styles.unknowns}>
                  {unknowns.map((unknown, i) => (
                    <li key={i}>{unknown}</li>
                  ))}
                </ul>
              ) : (
                <p className={styles.unknowns}>따로 적힌 것이 없습니다.</p>
              )}
              <p className={styles.by}>
                {confirmed ? "로그와 오류가 난 줄의 앞뒤 코드만" : "로그만"} 읽고 쓴 글이라 틀릴 수 있습니다. 로그 근거와 함께 보세요.
                <br />
                {source && (
                  <>
                    {REPO_KINDS[source.kind]} · {source.repo}
                    {source.ref
                      ? `, 커밋 ${source.ref.slice(0, 8)} (${source.built ? "실행한 이미지의 커밋" : "기본 브랜치의 최신 커밋이라 줄 번호가 다를 수 있음"})`
                      : "에서 이 로그의 코드를 찾지 못해 로그만 봤습니다."}
                    <br />
                  </>
                )}
                {model}
                {analyzedAt && `, ${dateTime(analyzedAt)}`}
              </p>
            </section>
            {prompt === PROMPT_WITHHELD ? (
              <section className={styles.prompt} aria-labelledby="prompt">
                <h2 id="prompt">수정 프롬프트</h2>
                <p>{prompt}</p>
              </section>
            ) : (
              prompt && <Prompt text={prompt} />
            )}
          </div>
          <section className={styles.tape} aria-labelledby="evidence">
            <header>
              <h2 id="evidence">로그 근거</h2>
              <p>원래 로그의 줄 번호입니다. *는 가린 글자이고, 비밀번호와 토큰은 길이와 상관없이 ***로 적습니다. 문장에 섞인 이름처럼 모양으로 알 수 없는 것은 남았을 수 있습니다.</p>
            </header>
            <ol>
              {evidence.map(({ n, time, level, logger, text, cause }) => (
                <li key={n} id={`line-${n}`} className={cause ? styles.cause : undefined}>
                  <i>{n}</i>
                  <time>{time}</time>
                  <p className={level ? undefined : styles.exception}>
                    {level && <span className={level === "ERROR" ? styles.error : styles.level}>{level} </span>}
                    {logger && <em>{logger} </em>}
                    {text}
                  </p>
                  <div className={styles.note}>
                    <span className={styles.chip} aria-hidden="true">
                      {numbers.get(n)}
                    </span>
                    {cause ? "최초 원인" : <span className="sr-only">근거 {numbers.get(n)}</span>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </>
  );
}

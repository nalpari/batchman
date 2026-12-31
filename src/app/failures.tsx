import Link from "next/link";
import { type Analysis, type getFailures, LIST_LIMIT } from "@/lib/analyses";
import type { analyzeBlock } from "@/lib/analyze";
import { type Env, hrefFor } from "@/lib/envs";
import styles from "./failures.module.css";
import { dateTime } from "./lead";
import { BLOCKED } from "./runs/[task]/cause";
import { OpenSettings } from "./settings";

type Props = { env: Env; failures: Awaited<ReturnType<typeof getFailures>>; blocked?: ReturnType<typeof analyzeBlock> };

const STATE: Record<Exclude<Analysis["state"], "done">, string> = {
  analyzing: "분석 중",
  waiting: "분석 전",
  failed: "분석하지 못함",
  nolog: "시작하지 못해 로그가 없음",
  old: "분석하지 않음",
};

/** 지난 24시간 동안 실패한 실행과 AI가 찾은 원인 한 줄. `blocked`는 이 PC가 분석하지 않는 이유. */
export function Failures({ env, failures, blocked }: Props) {
  if (failures?.items.length === 0) return null;
  return (
    <section className={styles.failures} aria-labelledby="failures">
      <h2 id="failures">멈춘 실행</h2>
      {!failures ? (
        <p className="dim">멈춘 실행을 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.</p>
      ) : (
        <>
          {failures.unread && <p className="dim">분석 결과를 불러오지 못했습니다.</p>}
          {blocked && (
            <div className={styles.blocked}>
              <p className="dim">{BLOCKED[blocked]}</p>
              {blocked !== "sql" && <OpenSettings blocked={blocked} />}
            </div>
          )}
          <ul>
            {failures.items.map(({ id, name, stoppedAt, analysis }) => (
              <li key={id}>
                <Link href={hrefFor(`/runs/${encodeURIComponent(id)}`, env)}>
                  <time dateTime={stoppedAt.toISOString()}>{dateTime(stoppedAt)}</time>
                  <span>{name}</span>
                  {analysis.state === "done" ? (
                    <b>{analysis.title}</b>
                  ) : (
                    <span className="dim">{failures.unread ? "알 수 없음" : STATE[analysis.state]}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          {failures.more && <p className="dim">최근 {LIST_LIMIT}건만 보입니다.</p>}
        </>
      )}
    </section>
  );
}

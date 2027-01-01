import type { ReactNode } from "react";
import { isStale, type RunSummary } from "@/lib/run-summary";
import styles from "./lead.module.css";

const count = (n: number) => n.toLocaleString("ko-KR");

export const dateTime = (date: Date) =>
  date.toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

type Recent = { summary: RunSummary; lastCollectedAt: Date | null; now: Date };

/** 첫 화면 맨 위 문구. `recent`가 null이면 조회에 실패한 것이다. `children`은 문구 아래의 수집 버튼이고, 조회에 실패해도 그린다. */
export function Lead({ recent, children }: { recent: Recent | null; children?: ReactNode }) {
  if (!recent) {
    return (
      <div className={styles.lead}>
        <h1>
          실행 기록을
          <br />
          불러오지 못했습니다
        </h1>
        <div className={styles.side}>
          <p>잠시 뒤 새로고침해 주세요.</p>
          {children}
        </div>
      </div>
    );
  }

  const { summary, lastCollectedAt, now } = recent;
  const { failedJobs, total, succeeded, stopped, unknown } = summary;
  // 끝까지 모은 적이 없거나, 수집이 멈췄거나, 결과를 모르는 실행이 있으면 실패가 없어도 멈춘 배치가 없다고 할 수 없다.
  const stale = lastCollectedAt !== null && isStale(lastCollectedAt, now);
  const incomplete = !lastCollectedAt || stale || unknown > 0;

  return (
    <div className={styles.lead}>
      <h1>
        지난 24시간 동안
        <br />
        {failedJobs > 0 ? (
          <>
            배치 <em>{count(failedJobs)}개</em>가 멈췄습니다
          </>
        ) : total + stopped + unknown === 0 ? (
          "수집된 기록이 없습니다"
        ) : incomplete ? (
          "기록이 다 모이지 않았습니다"
        ) : (
          "멈춘 배치가 없습니다"
        )}
      </h1>
      <div className={styles.side}>
        {total > 0 && (
          <p>
            {failedJobs > 0
              ? `${count(total)}번 실행해서 ${count(succeeded)}번은 끝까지 돌았습니다.`
              : incomplete
                ? `지금까지 모인 ${count(total)}번은 모두 끝까지 돌았습니다.`
                : `${count(total)}번 실행했습니다.`}
          </p>
        )}
        {stopped > 0 && <p>도중에 중지된 {count(stopped)}번은 세지 않았습니다.</p>}
        {unknown > 0 && (
          <p className={styles.stale}>{count(unknown)}번은 결과를 확인하지 못했습니다.</p>
        )}
        {!lastCollectedAt ? (
          <p className={styles.stale}>아직 수집을 끝까지 마친 적이 없습니다.</p>
        ) : (
          stale && (
            <p className={styles.stale}>
              수집이 멈췄습니다. 마지막 수집은 {dateTime(lastCollectedAt)}입니다.
            </p>
          )
        )}
        {children}
      </div>
    </div>
  );
}

import { hourTicks, type LaneRow, toLanes } from "@/lib/run-lanes";
import { Cells } from "./cells";
import styles from "./night.module.css";

const count = (n: number) => n.toLocaleString("ko-KR");

function Hours({ now }: { now: Date }) {
  return (
    <div className={styles.hours} aria-hidden="true">
      {hourTicks(now).map(({ cell, label }) => (
        <span key={cell} style={{ gridColumn: cell + 1 }}>
          {label}
        </span>
      ))}
    </div>
  );
}

function Key() {
  return (
    <p className={styles.key} aria-hidden="true">
      <span><i className={styles.ok} />실행</span>
      <span><i className={styles.failed} />실패</span>
      <span><i className={styles.empty} />실행 없음</span>
      <span><i className={styles.unknown} />아직 모름</span>
    </p>
  );
}

type Props = { rows: LaneRow[]; now: Date; lastCollectedAt: Date | null };

/** 지난 24시간의 실행 도표. 30분을 한 칸으로 묶는다. 멈춘 배치는 크게 그리고, 나머지는 접어 둔다. */
export function Night({ rows, now, lastCollectedAt }: Props) {
  const { failed, passed } = toLanes(rows, now, lastCollectedAt);
  if (failed.length + passed.length === 0) return null;

  return (
    <div className={styles.night} role="group" aria-label="지난 24시간 실행 도표, 한 칸은 30분">
      {failed.length > 0 && (
        <div className={styles.bad}>
          {failed.map((lane) => (
            <div key={lane.name}>
              <div className={styles.head}>
                <b>{lane.name}</b>
                <p>
                  <b>
                    {lane.last!.at} {lane.last!.reason}
                  </b>{" "}
                  · {count(lane.total)}번 중 {count(lane.failures)}번 실패
                </p>
              </div>
              <Cells name={lane.name} cells={lane.cells} />
            </div>
          ))}
          <Hours now={now} />
        </div>
      )}
      {failed.length > 0 && <Key />}
      {passed.length > 0 && (
        <details>
          <summary>정상 배치 {count(passed.length)}개</summary>
          {failed.length === 0 && <Key />}
          {/* 줄이 많아 아래에 두면 화면 밖으로 나간다. */}
          <Hours now={now} />
          {passed.map((lane) => (
            <div key={lane.name} className={styles.lane}>
              <span title={lane.name}>{lane.name}</span>
              <Cells name={lane.name} cells={lane.cells} />
              <span className="sr-only">
                {[
                  `${count(lane.total)}번 끝까지 돌았습니다`,
                  lane.stopped > 0 && `${count(lane.stopped)}번은 중지됐습니다`,
                  lane.unknown > 0 && `${count(lane.unknown)}번은 결과를 확인하지 못했습니다`,
                ]
                  .filter(Boolean)
                  .join(". ")}
              </span>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

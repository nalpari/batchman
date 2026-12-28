import { isUnfinished } from "@/lib/analyses";
import type { analyzeBlock } from "@/lib/analyze";
import { getAwsStatus } from "@/lib/aws";
import { BLOCKED, type Failure } from "./cause";
import styles from "./cause.module.css";
import { RedoButton } from "./redo-button";

/** 이 PC가 분석할 수 있으면 버튼을, 없으면 이유를 보인다. 이 PC에서 켠 앱이 아니면 아무것도 보이지 않는다. */
export async function Redo({ task, failure, blocked }: { task: string; failure: Failure; blocked: ReturnType<typeof analyzeBlock> }) {
  const { analysis, redo, hasLog, unread } = failure;
  if (!hasLog || unread || analysis.state === "analyzing") return null;
  // 결과를 기다리는 화면에는 막힌 이유가 이미 나와 있다.
  if (blocked) return isUnfinished(analysis) ? null : <p className={styles.redo}>{BLOCKED[blocked]}</p>;
  const button = <RedoButton task={task} done={analysis.state === "done"} running={redo.running} />;
  if (redo.running) return button;
  const aws = await getAwsStatus();
  if (!aws) return null;
  if (aws.state === "connected") return button;
  return (
    <p className={styles.redo}>
      {aws.state === "disconnected" ? "이 PC가 AWS에 연결돼 있지 않아 다시 받을 수 없습니다. 첫 화면에서 연결하세요." : "AWS 연결을 확인하지 못해 다시 받을 수 없습니다. 네트워크를 확인하고 새로고침하세요."}
    </p>
  );
}

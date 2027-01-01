import { isUnfinished } from "@/lib/analyses";
import type { analyzeBlock } from "@/lib/analyze";
import { askRecently, getAwsStatus } from "@/lib/aws";
import type { Env } from "@/lib/envs";
import { OpenSettings } from "../../settings";
import { BLOCKED, type Failure } from "./cause";
import styles from "./cause.module.css";
import { RedoButton } from "./redo-button";

/** 이 PC가 분석할 수 있으면 버튼을, 없으면 이유를 보인다. 이 PC에서 켠 앱이 아니면 아무것도 보이지 않는다. */
export async function Redo({ env, task, failure, blocked }: { env: Env; task: string; failure: Failure; blocked: ReturnType<typeof analyzeBlock> }) {
  const { analysis, redo, hasLog, unread } = failure;
  if (!hasLog || unread || analysis.state === "analyzing") return null;
  // 결과를 기다리는 화면에는 막힌 이유가 이미 나와 있다.
  // SQL을 실행했는지는 다시 눌러 봐야 안다. 버튼을 감추면 풀 방법이 없다.
  if (blocked && blocked !== "sql") {
    if (isUnfinished(analysis)) return null;
    return (
      <div className={styles.redo}>
        <p>{BLOCKED[blocked]}</p>
        <OpenSettings blocked={blocked} />
      </div>
    );
  }
  const button = <RedoButton task={task} env={env.key} done={analysis.state === "done"} running={redo.running} />;
  if (redo.running) return button;
  const aws = await getAwsStatus(askRecently, env);
  if (!aws) return null;
  if (aws.state === "connected") return button;
  return (
    <p className={styles.redo}>
      {aws.setup ? "배치 설정에서 이 환경의 AWS 계정을 확인하지 못해 다시 받을 수 없습니다. 첫 화면에서 확인하세요." : aws.state === "mismatch" && aws.method === "key" ? "로그인한 Key가 이 환경의 AWS 계정이 아니어서 다시 받을 수 없습니다. 첫 화면에서 SSO로 로그인하세요." : aws.state === "mismatch" ? "연결한 AWS 계정이 이 환경에 정한 계정이 아니어서 다시 받을 수 없습니다. 첫 화면에서 확인하세요." : aws.state === "disconnected" ? "이 PC가 AWS에 연결돼 있지 않아 다시 받을 수 없습니다. 첫 화면에서 연결하세요." : "AWS 연결을 확인하지 못해 다시 받을 수 없습니다. 네트워크를 확인하고 새로고침하세요."}
    </p>
  );
}

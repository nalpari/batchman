import { Suspense } from "react";
import { getAwsStatus } from "@/lib/aws";
import { ssoProgress } from "@/lib/aws-login";
import { collectingJob, missingSetup } from "@/lib/collect";
import { isLocalRequest } from "@/lib/local";
import { AwsLogin } from "./aws-login";
import styles from "./aws-status.module.css";
import { Collect } from "./collect";

/** 마지막 수집 시각과 기준 시각. 조회에 실패했으면 null이다. */
type Props = { collected: { at: Date | null; now: Date } | null };

async function Checked({ collected }: Props) {
  const status = await getAwsStatus();
  if (!status) return null;
  const { state, method, name, id } = status;
  return (
    <>
      <Collect
        state={state}
        login={{ method, name, id }}
        missing={state === "connected" ? await missingSetup() : null}
        collecting={collectingJob()}
        collected={collected && { at: collected.at?.getTime() ?? null, now: collected.now.getTime() }}
      />
      <AwsLogin {...status} pending={"pending" in ssoProgress()} />
    </>
  );
}

/** 이 PC에서 켠 앱일 때만 보인다. AWS의 답은 늦을 수 있어 화면의 나머지가 기다리지 않게 한다. */
export async function AwsConnection({ collected }: Props) {
  if (!(await isLocalRequest())) return null;
  return (
    <div role="status" className={styles.bar}>
      <Suspense
        fallback={
          <span className={styles.status}>
            <i className={styles.off} aria-hidden="true" />
            AWS 확인 중
          </span>
        }
      >
        <Checked collected={collected} />
      </Suspense>
    </div>
  );
}

import { Suspense } from "react";
import { getAwsStatus } from "@/lib/aws";
import { ssoProgress } from "@/lib/aws-login";
import { isLocalRequest } from "@/lib/local";
import { AwsLogin } from "./aws-login";
import styles from "./aws-status.module.css";

async function Checked() {
  const status = await getAwsStatus();
  if (!status) return null;
  return <AwsLogin {...status} pending={"pending" in ssoProgress()} />;
}

/** 이 PC에서 켠 앱일 때만 보인다. AWS의 답은 늦을 수 있어 화면의 나머지가 기다리지 않게 한다. */
export async function AwsConnection() {
  if (!(await isLocalRequest())) return null;
  return (
    <div role="status">
      <Suspense
        fallback={
          <span className={styles.status}>
            <i className={styles.off} aria-hidden="true" />
            AWS 확인 중
          </span>
        }
      >
        <Checked />
      </Suspense>
    </div>
  );
}

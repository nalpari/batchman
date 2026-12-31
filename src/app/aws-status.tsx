import { Suspense } from "react";
import { askRecently, getAwsStatus } from "@/lib/aws";
import { ssoProgress } from "@/lib/aws-login";
import { canCollect, collectFailures, collectingJob, missingSetup } from "@/lib/collect";
import { type Env, ENVS } from "@/lib/envs";
import { isLocalRequest } from "@/lib/local";
import { AwsLogin } from "./aws-login";
import styles from "./aws-status.module.css";
import { Collect } from "./collect";

async function Checked({ env }: { env: Env }) {
  const status = await getAwsStatus(askRecently, env);
  return status && <AwsLogin env={env.key} {...status} pending={"pending" in ssoProgress()} />;
}

/** 이 PC에서 켠 앱일 때만 보인다. AWS의 답은 늦을 수 있어 화면의 나머지가 기다리지 않게 한다. */
export async function AwsConnection({ env }: { env: Env }) {
  if (!(await isLocalRequest())) return null;
  return (
    <div role="status" className={styles.aws}>
      {/* 환경을 바꾸면 새로 확인하는 동안 "AWS 확인 중"을 보인다. key가 없으면 AWS가 답할 때까지 화면이 바뀌지 않는다. */}
      <Suspense
        key={env.key}
        fallback={
          <span className={styles.status}>
            <i className={styles.off} aria-hidden="true" />
            AWS 확인 중
          </span>
        }
      >
        <Checked env={env} />
      </Suspense>
    </div>
  );
}

/** 마지막 수집 시각과 기준 시각. 조회에 실패했으면 null이다. */
type Props = { env: Env; collected: { at: Date | null; now: Date } | null };

async function Ready({ env, collected }: Props) {
  const [status, setup] = await Promise.all([getAwsStatus(askRecently, env), missingSetup(env)]);
  if (!status) return null;
  const { state, method, name, id, badAccount } = status;
  const missing = state === "connected" || badAccount ? setup : null;
  // 보고 있는 환경을 수집하지 못해도 다른 환경은 수집한다. 연결을 끊었으면 어느 환경도 하지 않는다.
  const ready =
    (state === "connected" && !missing) ||
    (name !== null && (await Promise.all(ENVS.map((one) => one !== env && canCollect(one)))).includes(true));
  return (
    <Collect
      env={env.key}
      state={state}
      login={{ method, name, id }}
      missing={missing}
      ready={ready}
      failures={collectFailures()}
      collecting={collectingJob()}
      collected={collected && { at: collected.at?.getTime() ?? null, now: collected.now.getTime() }}
    />
  );
}

/** 지금 수집하는 버튼과 자동 수집. 자동 수집의 타이머가 이 안에 있어, 첫 화면에 늘 붙어 있어야 한다. */
export async function Collecting({ env, collected }: Props) {
  if (!(await isLocalRequest())) return null;
  return (
    <Suspense key={env.key}>
      <Ready env={env} collected={collected} />
    </Suspense>
  );
}

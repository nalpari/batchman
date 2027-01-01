import type { Aws } from "./aws.ts";
import type { BatchEnv } from "./config.ts";
import { fromLogs, fromTask, hasBatchContainer, taskId } from "./runs.ts";
import type { UnknownRun } from "./runs.ts";
import type { Store } from "./store.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** ECS는 끝난 태스크를 약 1시간만 보여 준다. 그보다 조금 일찍 로그로 채우기 시작한다. */
const MAX_GAP = 50 * MINUTE;
/**
 * 끝났다는 로그 줄을 기다리는 시간. 로그는 보통 몇 초 안에 도착하지만 늦을 수 있다.
 * 수집 주기(10분)보다 길어야 한 번은 더 확인한 뒤에 정한다.
 */
const LOG_GRACE = 15 * MINUTE;

/**
 * 오류를 분류한 이름. 원문에는 계정 번호나 ARN이 들어 있을 수 있어 데이터베이스에도 콘솔에도 남기지 않는다.
 * 이름은 앱의 `src/lib/collect.ts`와 같다. 앞의 두 가지는 수집기가 던지는 문구다.
 */
function reasonOf(error: unknown) {
  const { name, message } = error instanceof Error ? error : { name: "", message: "" };
  if (/^(Supabase|environments) /.test(message)) return "save";
  if (/컨테이너 .*설정을 확인하세요/.test(message)) return "config";
  if (/^(ClusterNotFound|ResourceNotFound|InvalidParameter)Exception$/.test(name)) return "config";
  if (/^AccessDenied(Exception)?$/.test(name)) return "denied";
  // SDK는 로그인 중 난 네트워크 오류도 자격 증명 오류로 감싸므로 먼저 본다.
  if (/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|TimeoutError|socket hang up/.test(`${name} ${message}`)) return "unreachable";
  if (/^(CredentialsProviderError|TokenProviderError|ExpiredToken(Exception)?|InvalidClientTokenId|UnrecognizedClientException|UnauthorizedException)$/.test(name)) return "aws";
  return "failed";
}
const nameOf = (error: unknown) => (error instanceof Error ? error.name : "");

/** 환경 하나를 한 번 수집한다. 앱은 이것만 부른다. */
export async function collectEnv(env: BatchEnv, aws: Aws, store: Store, now: Date) {
  const since = new Date(now.getTime() - DAY);
  const last = await store.lastCollectedAt(env.code);
  const unknown = await store.unknownRuns(env.code, since);

  // 실행 중인 목록을 먼저 읽는다. 그 뒤에 끝난 태스크는 끝난 목록에 나오므로 빠지지 않는다.
  const running = await aws.runningTaskArns(env);
  const { tasks: stopped, missing } = await aws.stoppedTasks(env);

  const readable = stopped.filter((task) => hasBatchContainer(env, task));
  const runs = readable.map((task) => fromTask(env, task)).filter((run) => run !== null);
  await store.saveEcsRuns(runs);
  // 못 읽은 실행은 먼저 결과를 모른다고 남긴다. 아래에서 실패해도 다음 수집이 다시 찾는다.
  await store.addMissingRuns(
    missing.map(
      (taskArn): UnknownRun => ({
        env: env.code,
        task_id: taskId({ taskArn }),
        source: "ecs",
        stopped_at: now.toISOString(),
        status: "UNKNOWN",
      }),
    ),
  );
  if (readable.length < stopped.length) {
    throw new Error(
      `컨테이너 ${env.container}이(가) 없는 태스크가 ${stopped.length - readable.length}개 있습니다. 설정을 확인하세요.`,
    );
  }
  for (const run of runs) unknown.delete(run.task_id);
  for (const taskArn of missing) {
    const id = taskId({ taskArn });
    if (!unknown.has(id)) unknown.set(id, now);
  }

  let restored = 0;
  // 시계가 빠른 PC가 남긴 미래의 시각이면 언제 수집했는지 모르는 것이다.
  const hasGap = !last || last > now || now.getTime() - last.getTime() > MAX_GAP;
  if (hasGap || unknown.size > 0) {
    const events = await aws.logEvents(env, since, now);
    // 아직 도는 실행은 상태 줄이 없어 실패로 보인다. ECS에 보이는 실행은 모두 뺀다.
    const inEcs = new Set([...running.map((taskArn) => taskId({ taskArn })), ...stopped.map(taskId)]);
    const fromLog = fromLogs(env, events)
      .filter((run) => !inEcs.has(run.task_id))
      .map((run) => {
        if (run.status !== "UNKNOWN") return run;
        // 오래 돈 실행은 마지막 줄이 오래됐어도 방금 끝났을 수 있어, 끝난 것을 알아챈 시각도 본다.
        const seen = Math.max(Date.parse(run.stopped_at), unknown.get(run.task_id)?.getTime() ?? 0);
        // 기다려도 끝났다는 줄이 없으면 도중에 죽은 것이다.
        return now.getTime() - seen > LOG_GRACE ? { ...run, status: "FAILED" as const } : run;
      });
    const settled = fromLog.filter((run) => run.status !== "UNKNOWN");
    await store.resolveRuns(settled.filter((run) => unknown.has(run.task_id)));
    await store.addMissingRuns(fromLog.filter((run) => !unknown.has(run.task_id)));
    restored = settled.length;
    for (const run of fromLog) unknown.set(run.task_id, now);
    for (const run of settled) unknown.delete(run.task_id);
  }

  await store.markCollected(env.code, now);
  return { saved: runs.length, restored, unread: unknown.size };
}

/** 모든 환경을 한 번씩 수집한다. 한 환경이 실패해도 나머지는 계속하고, 모두 성공했는지 돌려준다. */
export async function collectAll(envs: BatchEnv[], aws: Aws, store: Store, now = new Date()) {
  let ok = true;
  for (const env of envs) {
    try {
      const { saved, restored, unread } = await collectEnv(env, aws, store, now);
      console.log(
        `${now.toISOString()} ${env.code}: ECS ${saved}건, 로그로 채움 ${restored}건, 결과 모름 ${unread}건`,
      );
    } catch (error) {
      ok = false;
      const reason = reasonOf(error);
      console.error(`${now.toISOString()} ${env.code}: 수집 실패: ${reason} ${nameOf(error)}`);
      await store
        .markFailed(env.code, reason)
        .catch((e) => console.error(`${env.code}: 실패 기록도 남기지 못함: ${reasonOf(e)} ${nameOf(e)}`));
    }
  }
  return ok;
}

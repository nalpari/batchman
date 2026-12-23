import type { Aws } from "./aws.ts";
import type { BatchEnv } from "./config.ts";
import { fromLogs, fromTask, hasBatchContainer, taskId } from "./runs.ts";
import type { UnknownRun } from "./runs.ts";
import type { Store } from "./store.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** ECS는 끝난 태스크를 약 1시간만 보여 준다. 그보다 조금 일찍 로그로 채우기 시작한다. */
const MAX_GAP = 50 * MINUTE;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function collectEnv(env: BatchEnv, aws: Aws, store: Store, now: Date) {
  const since = new Date(now.getTime() - DAY);
  const last = await store.lastCollectedAt(env.code);
  const unknown = new Set(await store.unknownTaskIds(env.code, since));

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
  for (const taskArn of missing) unknown.add(taskId({ taskArn }));

  let restored = 0;
  const hasGap = !last || now.getTime() - last.getTime() > MAX_GAP;
  if (hasGap || unknown.size > 0) {
    const events = await aws.logEvents(env, since, now);
    // 아직 도는 실행은 상태 줄이 없어 실패로 보인다. ECS에 보이는 실행은 모두 뺀다.
    const inEcs = new Set([...running.map((taskArn) => taskId({ taskArn })), ...stopped.map(taskId)]);
    const fromLog = fromLogs(env, events).filter((run) => !inEcs.has(run.task_id));
    await store.resolveRuns(fromLog.filter((run) => unknown.has(run.task_id)));
    await store.addMissingRuns(fromLog.filter((run) => !unknown.has(run.task_id)));
    restored = fromLog.length;
    for (const run of fromLog) unknown.delete(run.task_id);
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
      console.error(`${now.toISOString()} ${env.code}: 수집 실패: ${message(error)}`);
      await store
        .markFailed(env.code, message(error))
        .catch((e) => console.error(`${env.code}: 실패 기록도 남기지 못함: ${message(e)}`));
    }
  }
  return ok;
}

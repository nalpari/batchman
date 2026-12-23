import { CloudWatchLogsClient, paginateFilterLogEvents } from "@aws-sdk/client-cloudwatch-logs";
import type { FilteredLogEvent } from "@aws-sdk/client-cloudwatch-logs";
import { DescribeTasksCommand, ECSClient, paginateListTasks } from "@aws-sdk/client-ecs";
import type { DesiredStatus, Task } from "@aws-sdk/client-ecs";
import type { BatchEnv } from "./config.ts";
import { LOG_FILTER } from "./runs.ts";

/** AWS 조회. 읽기 명령만 쓴다. */
export function createAws(region: string) {
  const ecs = new ECSClient({ region });
  const logs = new CloudWatchLogsClient({ region });

  async function listTasks(env: BatchEnv, desiredStatus: DesiredStatus) {
    const arns: string[] = [];
    const pages = paginateListTasks(
      { client: ecs },
      { cluster: env.cluster, family: env.family, desiredStatus },
    );
    for await (const page of pages) arns.push(...(page.taskArns ?? []));
    return arns;
  }

  return {
    runningTaskArns: (env: BatchEnv) => listTasks(env, "RUNNING"),

    async stoppedTasks(env: BatchEnv) {
      const arns = await listTasks(env, "STOPPED");
      const tasks: Task[] = [];
      const missing: string[] = []; // 목록에는 있었지만 상세를 읽지 못한 태스크
      // DescribeTasks는 한 번에 100개까지 받는다.
      for (let i = 0; i < arns.length; i += 100) {
        const page = await ecs.send(
          new DescribeTasksCommand({ cluster: env.cluster, tasks: arns.slice(i, i + 100) }),
        );
        tasks.push(...(page.tasks ?? []));
        missing.push(...(page.failures ?? []).map((failure) => failure.arn!));
      }
      return { tasks, missing };
    },

    async logEvents(env: BatchEnv, since: Date, until: Date) {
      const events: FilteredLogEvent[] = [];
      const pages = paginateFilterLogEvents(
        { client: logs },
        {
          logGroupName: env.logGroup,
          startTime: since.getTime(),
          endTime: until.getTime(),
          filterPattern: LOG_FILTER,
        },
      );
      for await (const page of pages) events.push(...(page.events ?? []));
      return events;
    },
  };
}

export type Aws = ReturnType<typeof createAws>;

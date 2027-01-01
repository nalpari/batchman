import { CloudWatchLogsClient, paginateFilterLogEvents, paginateGetLogEvents } from "@aws-sdk/client-cloudwatch-logs";
import type { FilteredLogEvent } from "@aws-sdk/client-cloudwatch-logs";
import { DescribeTasksCommand, ECSClient, paginateListTasks } from "@aws-sdk/client-ecs";
import type { DesiredStatus, ECSClientConfig, Task } from "@aws-sdk/client-ecs";
import type { BatchEnv } from "./config.ts";
import { LOG_FILTER } from "./runs.ts";

/** 메모리를 다 쓰지 않게 이보다 긴 로그는 읽다가 그만둔다. 보통은 수백 줄, 수십 KB다. */
const MAX_LINES = 200_000;
const MAX_BYTES = 20 * 1024 * 1024;
/** 조건 없이 스트림을 찾을 때 읽는 양과 시간. 한 쪽은 1MB까지다. 로그가 많은 그룹을 끝까지 훑지 않는다. */
const MAX_PAGES = 30;
const SEARCH_LIMIT = 60_000;
/** 조건으로 찾는 시간. 다른 실행의 줄이 많으면 끝나지 않을 수 있다. 앱의 분석은 5분이면 멈추므로 뒤의 일에도 시간을 남긴다. */
const FILTER_LIMIT = 120_000;
/** 수집이 한 번에 읽는 양. 판정에 쓰는 줄만 읽으므로 보통은 훨씬 적다. */
const MAX_EVENTS = 300_000;
const MAX_EVENT_BYTES = 100 * 1024 * 1024;

const tooLong = () => Object.assign(new Error("로그가 너무 깁니다."), { name: "LogTooLong" });

/**
 * AWS 조회. 읽기 명령만 쓴다. `client`의 자격 증명을 비우면 SDK의 기본 순서로 찾는다.
 * `abortSignal`이 끝나면 하던 요청도 멈춘다.
 */
export function createAws(
  region: string,
  client: Pick<ECSClientConfig, "credentials" | "logger"> = {},
  abortSignal?: AbortSignal,
) {
  const ecs = new ECSClient({ region, ...client });
  const logs = new CloudWatchLogsClient({ region, ...client });

  async function listTasks(env: BatchEnv, desiredStatus: DesiredStatus) {
    const arns: string[] = [];
    const pages = paginateListTasks(
      { client: ecs },
      { cluster: env.cluster, family: env.family, desiredStatus },
      { abortSignal },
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
          { abortSignal },
        );
        tasks.push(...(page.tasks ?? []));
        missing.push(...(page.failures ?? []).map((failure) => failure.arn!));
      }
      return { tasks, missing };
    },

    async logEvents(env: BatchEnv, since: Date, until: Date) {
      const events: FilteredLogEvent[] = [];
      let bytes = 0;
      const pages = paginateFilterLogEvents(
        { client: logs },
        {
          logGroupName: env.logGroup,
          startTime: since.getTime(),
          endTime: until.getTime(),
          filterPattern: LOG_FILTER,
        },
        { abortSignal },
      );
      for await (const page of pages) {
        for (const event of page.events ?? []) {
          events.push(event);
          bytes += Buffer.byteLength(event.message ?? "");
        }
        // 일부만 읽고 판정하면 끝난 실행을 실패로 볼 수 있어, 읽은 것을 쓰지 않고 멈춘다.
        if (events.length > MAX_EVENTS || bytes > MAX_EVENT_BYTES) throw tooLong();
      }
      return events;
    },

    /**
     * 실행 한 건의 로그 전체. 앱의 원인 분석만 쓴다. 못 찾거나, 찾은 스트림이 보관 기간이 지나 없어졌으면 null.
     * 로그 그룹이 없으면 스트림을 찾을 때 던진다.
     * 스트림 이름의 접두사는 설정에 없어, 그 시간대의 줄에서 태스크 ID로 끝나는 스트림을 찾는다.
     * 앱이 뜨다가 멈추면 판정에 쓰는 줄이 하나도 없을 수 있다. 그때는 조건 없이 한 번 더 찾는다.
     */
    async runLog(env: BatchEnv, id: string, since: Date, until: Date) {
      const find = async (filterPattern?: string) => {
        const pages = paginateFilterLogEvents(
          { client: logs },
          { logGroupName: env.logGroup, startTime: since.getTime(), endTime: until.getTime(), filterPattern },
          { abortSignal },
        );
        const deadline = Date.now() + (filterPattern ? FILTER_LIMIT : SEARCH_LIMIT);
        let count = 0;
        for await (const { events } of pages) {
          const name = events?.find((e) => e.logStreamName?.endsWith(`/${env.container}/${id}`))?.logStreamName;
          if (name) return name;
          if ((!filterPattern && ++count >= MAX_PAGES) || Date.now() >= deadline) return;
        }
      };
      const logStreamName = (await find(LOG_FILTER)) ?? (await find());
      if (!logStreamName) return null;

      const lines: { at: number; message: string }[] = [];
      let count = 0;
      let bytes = 0;
      const pages = paginateGetLogEvents(
        { client: logs, stopOnSameToken: true }, // 끝에 닿으면 같은 토큰을 돌려준다.
        { logGroupName: env.logGroup, logStreamName, startFromHead: true },
        { abortSignal },
      );
      try {
        for await (const { events } of pages) {
          for (const { timestamp, message = "" } of events ?? []) {
            lines.push({ at: timestamp!, message });
            // 이벤트 하나에 여러 줄이 들어 있을 수 있다.
            count += message.split("\n").length;
            bytes += Buffer.byteLength(message);
          }
          if (count > MAX_LINES || bytes > MAX_BYTES) throw tooLong();
        }
      } catch (error) {
        if (error instanceof Error && error.name === "ResourceNotFoundException") return null;
        throw error;
      }
      return lines;
    },
  };
}

/** 수집에 쓰는 조회. */
export type Aws = Omit<ReturnType<typeof createAws>, "runLog">;

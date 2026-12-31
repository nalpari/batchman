import type { FilteredLogEvent } from "@aws-sdk/client-cloudwatch-logs";
import type { Task } from "@aws-sdk/client-ecs";
import type { BatchEnv } from "./config.ts";

export type Status = "SUCCEEDED" | "FAILED" | "STOPPED" | "UNKNOWN";

type RunKey = { env: string; task_id: string };

export type EcsRun = RunKey & {
  source: "ecs";
  job_name: string | null;
  schedule_name: string | null;
  scheduled_at: string | null;
  started_at: string | null;
  stopped_at: string;
  status: Status;
  exit_code: number | null;
  stop_code: string | null;
  stop_reason: string | null;
  commit: string | null;
};

/** 끝났지만 ECS에서도 로그에서도 결과를 읽지 못한 실행. */
export type UnknownRun = RunKey & { source: "ecs"; stopped_at: string; status: "UNKNOWN" };

export type LogRun = RunKey & {
  source: "log";
  job_name: string | null;
  schedule_name: string | null;
  scheduled_at: string | null;
  started_at: string;
  stopped_at: string;
  status: Status;
  job_execution_id: number | null;
};

const lastPart = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export const taskId = (task: Task) => lastPart(task.taskArn!);

/** `잡 이름` 또는 `잡 이름-구분` 꼴인 스케줄 이름에서 잡 이름을 얻는다. 다른 꼴이면 null. */
const jobFromSchedule = (scheduleName: string | null) =>
  scheduleName?.match(/^\w+Job(?=-|$)/)?.[0] ?? null;

/**
 * DB가 받을 수 있는 UTC 시각으로 바꾸고, 아니면 null. 잘못된 값이 하나라도 있으면 묶음 저장이 모두 실패한다.
 * JS는 2월 30일을 3월 2일로 넘기므로 날짜가 달라졌는지도 본다.
 */
function utcTime(value: string | null) {
  const date = value?.match(/^([1-9]\d{3}-\d{2}-\d{2})T[\d:.]+Z$/)?.[1];
  const time = new Date(date ? value! : NaN);
  if (Number.isNaN(time.getTime())) return null;
  const iso = time.toISOString();
  return iso.startsWith(date!) ? iso : null;
}

/** 시작한 태스크에 설정한 배치 컨테이너가 있는지. 없으면 종료 코드를 읽을 수 없으므로 설정이 틀린 것이다. */
export const hasBatchContainer = (env: BatchEnv, task: Task) =>
  !task.startedAt || Boolean(task.containers?.some((c) => c.name === env.container));

/** 스스로 끝났을 때만 종료 코드를 믿는다. AWS가 중단시켰으면 종료 코드가 0이어도 다 돌았다고 할 수 없다. */
export function judge(stopCode: string | undefined, exitCode: number | undefined): Status {
  if (stopCode === "UserInitiated") return "STOPPED";
  if (stopCode && stopCode !== "EssentialContainerExited") return "FAILED";
  return exitCode === 0 ? "SUCCEEDED" : "FAILED";
}

/**
 * AWS가 쓴 글에서 ARN과 계정 번호를 가린다. 시작에 실패한 이유에는 역할의 ARN이나 이미지 주소가 들어 있을 수 있다.
 * 저장한 글은 개발용 웹소켓으로 브라우저에도 나간다.
 */
const mask = (text: string | null) =>
  text?.replace(/arn:aws[\w-]*:[^\s"'`,;()[\]]+/gi, "[ARN]").replace(/(?<!\d)\d{12}(?!\d)/g, "[계정]") ?? null;

/** 끝난 태스크를 실행 기록으로 바꾼다. 아직 정리 중이라 종료 시각이 없으면 null. */
export function fromTask(env: BatchEnv, task: Task): EcsRun | null {
  if (!task.stoppedAt) return null;

  // 보조 컨테이너의 종료 코드로 판정하지 않도록 이름으로 고른다.
  const override = task.overrides?.containerOverrides?.find((c) => c.name === env.container);
  const container = task.containers?.find((c) => c.name === env.container);
  const variable = (name: string) =>
    override?.environment?.find((v) => v.name === name)?.value || null;

  const scheduleName = variable("BATCH_SCHEDULE_NAME");

  return {
    env: env.code,
    task_id: taskId(task),
    source: "ecs",
    job_name: variable("SPRING_BATCH_JOB_NAME") ?? jobFromSchedule(scheduleName),
    schedule_name: scheduleName,
    scheduled_at: utcTime(variable("SCHEDULED_TIME")),
    started_at: task.startedAt?.toISOString() ?? null,
    stopped_at: task.stoppedAt.toISOString(),
    status: judge(task.stopCode, container?.exitCode),
    exit_code: container?.exitCode ?? null,
    stop_code: task.stopCode ?? null,
    stop_reason: mask(container?.reason ?? task.stoppedReason ?? null),
    commit: container?.image?.match(/:([^:/@]+)$/)?.[1] ?? null,
  };
}

/** `fromLogs`가 읽는 줄만 가져오는 CloudWatch 필터. */
export const LOG_FILTER = [
  "JAVA_TOOL_OPTIONS",
  "using Java",
  "launched with the following parameters",
  "completed with the following parameters",
  "jobExecutionId=",
  "Encountered an error executing step",
  "SIGTERM",
]
  .map((text) => `?"${text}"`)
  .join(" ");

/**
 * 완료 기록의 상태로 정한다. 실패해도 "completed"라고 찍히므로 뒤의 상태 값을 본다. 정하지 못하면 null.
 * 기록은 `Job: [이름] launched|completed with the following parameters: [인자]`이고, 완료면 ` and the following status: [상태]`가 붙는다.
 * 인자에 같은 문구가 있을 수 있어 줄마다 첫 문구로만 기록을 나누고, 상태는 줄의 마지막 것만 본다.
 * 한 태스크가 잡을 여러 개 돌릴 수 있어, 모두 성공이고 그 뒤에 새로 시작하거나 실패한 것이 없어야 성공이다.
 */
function endOf(messages: string[]): Status | null {
  const ends: string[] = [];
  let launched = 0;
  let open = false; // 마지막 완료 뒤에 새로 시작하거나 실패한 것이 있다.
  let unsure = false; // 상태가 잘렸거나 엇갈리는 완료 기록이 있다.
  for (const message of messages) {
    let record: string | undefined;
    let end: string | undefined;
    let named = false;
    for (const line of message.split("\n")) {
      const start = line.match(/(launched|completed) with the following parameters/);
      // 이름 없는 문구는 여러 줄 인자의 글일 수 있다.
      const job = Boolean(start && line.slice(0, start.index).includes("Job: ["));
      if (start && (job || (!record && start[1] === "completed"))) {
        if (named && record === "completed" && !end) unsure = true;
        named = job;
        [, record] = start;
        end = undefined;
        open = true;
        if (record === "launched") launched++;
      }
      const status = record === "completed" ? [...line.matchAll(/\] and the following status: \[(\w+)\]/g)].at(-1)?.[1] : undefined;
      if (status) {
        if (end) ends.pop();
        if (end && end !== status) unsure = true;
        ends.push((end = status));
        open = false;
      } else if ((record !== "completed" || end) && line.includes("Encountered an error executing step")) open = true;
    }
    if (named && record === "completed" && !end) unsure = true;
  }
  if (ends.some((status) => status !== "COMPLETED" && status !== "STOPPED")) return "FAILED";
  if (ends.includes("STOPPED")) return "STOPPED";
  return ends.length > 0 && launched <= ends.length && !open && !unsure ? "SUCCEEDED" : null;
}

/**
 * 로그 줄로 실행을 되살린다. 스트림 하나가 실행 하나이고, 이름은 `접두사/컨테이너/태스크 ID`다.
 * 끝났다는 줄이 없거나 판정이 엇갈리면 `UNKNOWN`이다.
 */
export function fromLogs(env: BatchEnv, events: FilteredLogEvent[]): LogRun[] {
  const own = events.filter((e) => e.logStreamName!.split("/").at(-2) === env.container);
  if (events.length > 0 && own.length === 0) {
    throw new Error(`로그에 컨테이너 ${env.container}이(가) 없습니다. 설정을 확인하세요.`);
  }
  const streams = Map.groupBy(own, (e) => e.logStreamName!);

  return [...streams].map(([stream, unsorted]) => {
    const lines = unsorted.toSorted((a, b) => a.timestamp! - b.timestamp!);
    const find = (pattern: RegExp) => {
      for (const { message } of lines) {
        const value = message?.match(pattern)?.[1];
        if (value && value !== "null") return value;
      }
      return null;
    };

    const scheduleName = find(/scheduleName=([^\s,]+)/);
    // 밖에서 중지하면 상태 줄 없이 SIGTERM을 받았다는 줄이 남는다.
    // 사람이 중지했는지 시스템이 종료시켰는지는 로그로 알 수 없다.
    const status = endOf(lines.map((line) => line.message ?? "")) ?? (find(/(SIGTERM)/) ? "STOPPED" : "UNKNOWN");
    // 없으면 NaN이다. DB의 범위를 넘거나 정확히 담지 못하는 값도 비운다.
    const executionId = Number(find(/jobExecutionId=(\d+)/) ?? NaN);

    return {
      env: env.code,
      task_id: lastPart(stream),
      source: "log",
      // 일부 잡은 이름 대신 클래스 주소가 찍힌다. 그때는 스케줄 이름에서 얻는다.
      job_name:
        find(/Job: \[\w+: \[name=(\w+)\]\]/) ??
        find(/Encountered an error executing step \S+ in job (\w+)/) ??
        jobFromSchedule(scheduleName),
      schedule_name: scheduleName,
      scheduled_at: utcTime(find(/scheduledTime=([^\s,]+)/)),
      started_at: new Date(lines[0].timestamp!).toISOString(),
      stopped_at: new Date(lines.at(-1)!.timestamp!).toISOString(),
      status,
      job_execution_id: Number.isSafeInteger(executionId) ? executionId : null,
    };
  });
}

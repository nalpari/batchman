import type { Task } from "@aws-sdk/client-ecs";
import { expect, test } from "vitest";
import { fromLogs, fromTask, hasBatchContainer, judge, LOG_FILTER } from "./runs.ts";

const START = Date.parse("2026-01-01T00:00:00Z");
const ENV = { code: "qa", cluster: "c", family: "f", container: "app", logGroup: "g" };

const task = (over: Partial<Task> = {}): Task => ({
  taskArn: "arn:aws:ecs:region:account:task/cluster/task1",
  startedAt: new Date(START),
  stoppedAt: new Date(START + 60_000),
  stopCode: "EssentialContainerExited",
  stoppedReason: "Essential container in task exited",
  containers: [{ name: "app", exitCode: 0, image: "registry.example.com/repo:abc1234" }],
  overrides: {
    containerOverrides: [
      {
        name: "app",
        command: ["sh", "-c", "exec java -jar app.jar password=hunter2"],
        environment: [
          { name: "SPRING_BATCH_JOB_NAME", value: "orderJob" },
          { name: "BATCH_SCHEDULE_NAME", value: "orderJob-1" },
          { name: "SCHEDULED_TIME", value: "2025-12-31T23:59:00Z" },
        ],
      },
    ],
  },
  ...over,
});

test.each([
  ["EssentialContainerExited", 0, "SUCCEEDED"],
  ["EssentialContainerExited", 1, "FAILED"],
  ["EssentialContainerExited", 137, "FAILED"],
  ["EssentialContainerExited", undefined, "FAILED"],
  [undefined, 0, "SUCCEEDED"],
  ["UserInitiated", 143, "STOPPED"],
  ["UserInitiated", 0, "STOPPED"],
  ["TaskFailedToStart", undefined, "FAILED"],
  ["SpotInterruption", 0, "FAILED"],
  ["TerminationNotice", 0, "FAILED"],
  ["InfrastructureHealth", 0, "FAILED"],
  ["ServiceSchedulerInitiated", 0, "FAILED"],
  ["나중에 생긴 코드", 0, "FAILED"],
] as const)("%s, 종료 코드 %s → %s", (stopCode, exitCode, status) => {
  expect(judge(stopCode, exitCode)).toBe(status);
});

test("명령 인자는 비밀 값이 섞일 수 있어 저장하지 않는다", () => {
  expect(JSON.stringify(fromTask(ENV, task()))).not.toContain("hunter2");
});

test("시작한 태스크에 설정한 컨테이너가 없으면 알아챈다", () => {
  const containers = [{ name: "other", exitCode: 0 }];
  expect(hasBatchContainer(ENV, task())).toBe(true);
  expect(hasBatchContainer(ENV, task({ containers }))).toBe(false);
  expect(hasBatchContainer(ENV, task({ containers: [], startedAt: undefined }))).toBe(true);
});

test("끝난 태스크를 실행 기록으로 바꾼다", () => {
  expect(fromTask(ENV, task())).toEqual({
    env: "qa",
    task_id: "task1",
    source: "ecs",
    job_name: "orderJob",
    schedule_name: "orderJob-1",
    scheduled_at: "2025-12-31T23:59:00.000Z",
    started_at: "2026-01-01T00:00:00.000Z",
    stopped_at: "2026-01-01T00:01:00.000Z",
    status: "SUCCEEDED",
    exit_code: 0,
    stop_code: "EssentialContainerExited",
    stop_reason: "Essential container in task exited",
    commit: "abc1234",
  });
});

test("보조 컨테이너가 아니라 배치 컨테이너의 종료 코드로 판정한다", () => {
  const containers = [
    { name: "sidecar", exitCode: 0 },
    { name: "app", exitCode: 1 },
  ];
  expect(fromTask(ENV, task({ containers }))).toMatchObject({ status: "FAILED", exit_code: 1 });
  expect(fromTask(ENV, task({ containers, overrides: undefined }))?.status).toBe("FAILED");
});

test("아직 정리 중인 태스크는 건너뛴다", () => {
  expect(fromTask(ENV, task({ stoppedAt: undefined }))).toBeNull();
});

test.each([
  ["orderJob-1", "orderJob"],
  ["orderJob-2", "orderJob"],
  ["orderJob", "orderJob"],
  ["nightly-order", null],
])("잡 이름이 없으면 스케줄 이름에서 얻는다: %s → %s", (schedule, job) => {
  const environment = [{ name: "BATCH_SCHEDULE_NAME", value: schedule }];
  const overrides = { containerOverrides: [{ name: "app", environment }] };
  expect(fromTask(ENV, task({ overrides }))).toMatchObject({
    job_name: job,
    schedule_name: schedule,
  });
});

test("시작하지 못했거나 값이 없는 태스크도 기록한다", () => {
  const run = fromTask(
    ENV,
    task({
      startedAt: undefined,
      stopCode: "TaskFailedToStart",
      containers: [{ name: "app", image: "localhost:5000/repo", reason: "CannotPullContainerError" }],
      overrides: undefined,
    }),
  );
  expect(run).toMatchObject({
    job_name: null,
    schedule_name: null,
    scheduled_at: null,
    started_at: null,
    status: "FAILED",
    exit_code: null,
    stop_reason: "CannotPullContainerError",
    commit: null,
  });
});

test.each([
  [
    "ResourceInitializationError: unable to pull secrets: User: arn:aws:sts::123456789012:assumed-role/sample/abc is not authorized to perform: x on resource: arn:aws:secretsmanager:r:123456789012:secret:sample",
    "ResourceInitializationError: unable to pull secrets: User: [ARN] is not authorized to perform: x on resource: [ARN]",
  ],
  [
    "CannotPullContainerError: 123456789012.dkr.ecr.r.example.com/sample:1 not found (arn:aws-cn:iam::123456789012:role/x)",
    "CannotPullContainerError: [계정].dkr.ecr.r.example.com/sample:1 not found ([ARN])",
  ],
  ["exit 1234567890123 after 60 seconds", "exit 1234567890123 after 60 seconds"],
])("종료 사유의 ARN과 계정 번호는 가리고 저장한다", (reason, saved) => {
  expect(fromTask(ENV, task({ stoppedReason: reason }))?.stop_reason).toBe(saved);
  const containers = [{ name: "app", exitCode: 1, reason }];
  expect(fromTask(ENV, task({ containers }))?.stop_reason).toBe(saved);
});

const events = (stream: string, ...messages: string[]) =>
  messages.map((message, i) => ({
    logStreamName: `prefix/app/${stream}`,
    timestamp: START + i * 1000,
    message,
  }));

const BOOT = "INFO 1 --- [main] Application : Starting Application v1 using Java 21";
const launched = (job: string) => `Job: [${job}] launched with the following parameters: [{}]`;
const completed = (job: string, status: string) =>
  `Job: [${job}] completed with the following parameters: [{}] and the following status: [${status}] in 1s`;
const recorded = (schedule: string, time: string) =>
  `jobExecutionId=42, taskArn=x, scheduledTime=${time}, scheduleName=${schedule}`;

test("성공한 실행을 로그로 되살린다", () => {
  const job = "SimpleJob: [name=orderJob]";
  expect(
    fromLogs(
      ENV,
      events(
        "t1",
        BOOT,
        launched(job),
        recorded("orderJob-1", "2025-12-31T23:59:00Z"),
        completed(job, "COMPLETED"),
      ),
    ),
  ).toEqual([
    {
      env: "qa",
      task_id: "t1",
      source: "log",
      job_name: "orderJob",
      schedule_name: "orderJob-1",
      scheduled_at: "2025-12-31T23:59:00.000Z",
      started_at: "2026-01-01T00:00:00.000Z",
      stopped_at: "2026-01-01T00:00:03.000Z",
      status: "SUCCEEDED",
      job_execution_id: 42,
    },
  ]);
});

test("completed라고 찍혀도 상태가 FAILED면 실패다", () => {
  const job = "SimpleJob: [name=orderJob]";
  expect(fromLogs(ENV, events("t1", BOOT, completed(job, "FAILED")))[0].status).toBe("FAILED");
});

test("중지된 실행은 실패로 세지 않는다", () => {
  const [bySignal, byStatus, finished] = fromLogs(ENV, [
    ...events("t1", BOOT, "WARN 중지 요청(SIGTERM)으로 잡 실행을 닫았습니다."),
    ...events("t2", BOOT, completed("SimpleJob: [name=orderJob]", "STOPPED")),
    ...events("t3", BOOT, completed("SimpleJob: [name=orderJob]", "COMPLETED"), "WARN SIGTERM"),
  ]);
  expect(bySignal.status).toBe("STOPPED");
  expect(byStatus.status).toBe("STOPPED");
  expect(finished.status).toBe("SUCCEEDED");
});

const ORDER = "SimpleJob: [name=orderJob]";
const PAY = "SimpleJob: [name=payJob]";
const STEP_ERROR = "Encountered an error executing step payStep in job payJob";

test.each([
  ["입력에 섞인 완료 문구 뒤에 실패로 끝남", [launched(ORDER), `입력: ${completed("x", "COMPLETED")}`, completed(ORDER, "FAILED")], "FAILED"],
  ["첫 잡은 성공, 둘째 잡은 실패", [launched(ORDER), completed(ORDER, "COMPLETED"), launched(PAY), completed(PAY, "FAILED")], "FAILED"],
  ["실패한 뒤에 다른 잡이 성공", [launched(ORDER), completed(ORDER, "FAILED"), launched(PAY), completed(PAY, "COMPLETED")], "FAILED"],
  ["첫 잡은 성공, 둘째 잡은 중지", [completed(ORDER, "COMPLETED"), completed(PAY, "STOPPED")], "STOPPED"],
  ["둘째 잡이 시작한 뒤 끝났다는 줄이 없음", [launched(ORDER), completed(ORDER, "COMPLETED"), launched(PAY)], "UNKNOWN"],
  ["나란히 돈 잡 하나만 끝남", [launched(ORDER), launched(PAY), completed(ORDER, "COMPLETED")], "UNKNOWN"],
  ["완료 문구 뒤에 단계가 실패하고 끊김", [launched(PAY), completed("x", "COMPLETED"), STEP_ERROR], "UNKNOWN"],
  ["완료 줄의 상태가 잘림", [completed(ORDER, "COMPLETED"), "Job: [x] completed with the following parameters: [{"], "UNKNOWN"],
  ["인자에 완료 상태를 흉내 낸 글이 있음", ["Job: [x] completed with the following parameters: [{a=following status: [COMPLETED]}] and the following status: [FAILED]"], "FAILED"],
  ["두 잡 중 하나만 끝났고 인자에 완료 상태를 흉내 낸 글이 있음", [launched(ORDER), launched(PAY), completed(ORDER, "COMPLETED").replace("{}", "{a=following status: [COMPLETED]}")], "UNKNOWN"],
  ["인자에 완료 상태를 흉내 낸 글이 있고 진짜 상태는 잘림", ["Job: [x] completed with the following parameters: [{a=following status: [COMPLETED]"], "UNKNOWN"],
  ["한 이벤트의 앞 잡은 상태가 잘리고 뒤 잡은 성공", [`Job: [x] completed with the following parameters: [{\n${completed(PAY, "COMPLETED")}`], "UNKNOWN"],
  ["실패로 끝난 줄 뒤에 성공을 흉내 낸 글이 붙음", [`${completed(ORDER, "FAILED")}\n입력: [] and the following status: [COMPLETED]`], "UNKNOWN"],
  ["한 이벤트에서 끝난 줄 뒤에 단계가 실패함", [`${completed(ORDER, "COMPLETED")}\n${STEP_ERROR}`], "UNKNOWN"],
  ["한 이벤트에 두 잡의 줄이 있음", [`${completed(ORDER, "COMPLETED")}\n${completed(PAY, "FAILED")}`], "FAILED"],
])("판정이 엇갈리거나 확실하지 않으면 성공으로 보지 않는다: %s", (_, messages, status) => {
  expect(fromLogs(ENV, events("t1", BOOT, ...messages))[0].status).toBe(status);
});

test.each([
  ["잡 하나", [launched(ORDER), completed(ORDER, "COMPLETED")]],
  ["잡 둘이 차례로", [launched(ORDER), completed(ORDER, "COMPLETED"), launched(PAY), completed(PAY, "COMPLETED")]],
  ["잡 안에서 다른 잡을 부름", [launched(ORDER), launched(PAY), completed(PAY, "COMPLETED"), completed(ORDER, "COMPLETED")]],
  ["시작 줄이 읽는 구간 밖에 있음", [completed(ORDER, "COMPLETED")]],
  ["실패한 단계를 흐름에서 처리하고 끝까지 돎", [launched(PAY), STEP_ERROR, completed(PAY, "COMPLETED")]],
  ["인자가 여러 줄", [launched(ORDER), completed(ORDER, "COMPLETED").replace("{}", "{a=1\nb=2}")]],
  ["앱이 인자를 따로 찍음", [launched(ORDER), "a=launched with the following parameters", "a=completed with the following parameters", completed(ORDER, "COMPLETED")]],
  ["한 이벤트에 시작과 끝이 있음", [`${launched(ORDER)}\n${completed(ORDER, "COMPLETED")}`]],
])("정상 배치의 판정은 그대로 성공이다: %s", (_, messages) => {
  expect(fromLogs(ENV, events("t1", BOOT, ...messages))[0].status).toBe("SUCCEEDED");
});

const FAKES = [
  "following status: [FAILED]",
  "following status: [COMPLETED]",
  "x] and the following status: [STOPPED]",
  "launched with the following parameters",
  "completed with the following parameters",
  "Job: [x] launched with the following parameters: [{}]",
  STEP_ERROR,
];
test.each(FAKES.flatMap((fake) => [`{a=${fake}}`, `{a=1\nb=${fake}\nc=2}`].filter((text) => !/\n.*(Job: \[|\] and)/.test(text)).map((text) => [text])))(
  "인자에 든 글은 판정에 쓰지 않고 기록 끝의 상태만 쓴다: %j",
  (parameters) => {
    for (const [status, expected] of [["COMPLETED", "SUCCEEDED"], ["FAILED", "FAILED"], ["STOPPED", "STOPPED"]]) {
      const lines = [launched(ORDER), completed(ORDER, status)].map((line) => line.replace("{}", () => parameters));
      expect(fromLogs(ENV, events("t1", BOOT, ...lines))[0].status).toBe(expected);
      expect(fromLogs(ENV, events("t1", BOOT, lines.join("\n")))[0].status).toBe(expected);
    }
  },
);

test("같은 문구가 되풀이되는 긴 줄도 금방 읽는다", () => {
  const started = performance.now();
  // 약 1MB. CloudWatch 이벤트 하나의 한도다.
  for (const text of ["completed with the following parameters ", "Job: [", "Job: [x] completed with the following parameters: [\n", "] and the following status: ["]) {
    const long = completed("x", "COMPLETED").slice(0, 50) + text.repeat(1_000_000 / text.length);
    expect(fromLogs(ENV, events("t1", long))[0].status).toBe("UNKNOWN");
  }
  expect(performance.now() - started).toBeLessThan(2_000);
});

test.each([
  ["42", 42],
  ["9007199254740991", 9007199254740991],
  ["9007199254740993", null],
  ["9999999999999999999999", null],
])("실행 번호가 정확히 담을 수 없는 값이면 비운다: %s", (raw, id) => {
  expect(fromLogs(ENV, events("t1", `jobExecutionId=${raw}, x`))[0].job_execution_id).toBe(id);
});

test("판정에 쓰는 줄은 모두 로그 필터에 걸린다", () => {
  const terms = [...LOG_FILTER.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  for (const line of [
    BOOT,
    launched("x"),
    completed("x", "FAILED"),
    recorded("null", "null"),
    "Encountered an error executing step payStep in job payJob",
    "WARN 중지 요청(SIGTERM)으로 잡 실행을 닫았습니다.",
  ]) {
    expect(terms.some((term) => line.includes(term)), line).toBe(true);
  }
});

test.each([
  ["2026-01-01T09:00:00Z", "2026-01-01T09:00:00.000Z"],
  ["2028-02-29T00:00:00Z", "2028-02-29T00:00:00.000Z"],
  ["2026-13-40T25:00:00Z", null],
  ["2026-02-30T00:00:00Z", null],
  ["0000-01-01T00:00:00Z", null],
  ["2026-01-01", null],
  ["<scheduled-time>", null],
])("예정 시각은 두 경로에서 똑같이 DB가 받을 수 있는 값으로 바꾼다: %s → %s", (raw, expected) => {
  const environment = [{ name: "SCHEDULED_TIME", value: raw }];
  const overrides = { containerOverrides: [{ name: "app", environment }] };
  expect(fromTask(ENV, task({ overrides }))?.scheduled_at).toBe(expected);
  expect(fromLogs(ENV, events("t1", recorded("orderJob", raw)))[0].scheduled_at).toBe(expected);
});

test("보조 컨테이너의 로그는 읽지 않는다", () => {
  const sidecar = events("t1", BOOT).map((e) => ({ ...e, logStreamName: "prefix/sidecar/t1" }));
  expect(fromLogs(ENV, [...sidecar, ...events("t2", BOOT)]).map((r) => r.task_id)).toEqual(["t2"]);
  // 전부 다른 컨테이너의 로그면 설정이 틀린 것이다.
  expect(() => fromLogs(ENV, sidecar)).toThrow("컨테이너 app");
});

test("끝났다는 줄이 없으면 결과를 모른다고 한다", () => {
  expect(fromLogs(ENV, events("t1", BOOT))[0]).toMatchObject({
    status: "UNKNOWN",
    job_name: null,
    job_execution_id: null,
  });
});

test("로그에 잡 이름이 없으면 오류 줄이나 스케줄 이름에서 찾고, 그래도 없으면 비운다", () => {
  const wrapped = "com.example.OneOffJob@1a2b3c";
  const [bySchedule, byError, unknown] = fromLogs(ENV, [
    ...events("t1", launched(wrapped), recorded("payJob-daily", "2026-01-01T00:00:00Z")),
    ...events(
      "t2",
      recorded("null", "null"),
      "Encountered an error executing step payStep in job payJob",
    ),
    ...events("t3", launched(wrapped), recorded("null", "null")),
  ]);
  expect(bySchedule.job_name).toBe("payJob");
  expect(byError).toMatchObject({ job_name: "payJob", schedule_name: null, scheduled_at: null });
  expect(unknown.job_name).toBeNull();
});

test("섞여 들어온 줄을 실행별로 나누고 시각 순서로 읽는다", () => {
  const mixed = [...events("t1", BOOT, BOOT), ...events("t2", BOOT, BOOT)].reverse();
  const runs = fromLogs(ENV, mixed);
  expect(runs.map((r) => r.task_id).sort()).toEqual(["t1", "t2"]);
  expect(runs.every((r) => r.started_at < r.stopped_at)).toBe(true);
});

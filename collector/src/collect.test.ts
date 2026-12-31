import { beforeEach, expect, test, vi } from "vitest";
import type { Aws } from "./aws.ts";
import { collectAll } from "./collect.ts";
import type { Store } from "./store.ts";

const NOW = new Date("2026-01-02T00:00:00Z");
const env = (code: string) => ({ code, cluster: "c", family: "f", container: "app", logGroup: "g" });
const arn = (id: string) => `arn:aws:ecs:region:account:task/cluster/${id}`;
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000);

const aws = {
  runningTaskArns: vi.fn<Aws["runningTaskArns"]>(),
  stoppedTasks: vi.fn<Aws["stoppedTasks"]>(),
  logEvents: vi.fn<Aws["logEvents"]>(),
};
const store = {
  lastCollectedAt: vi.fn<Store["lastCollectedAt"]>(),
  saveEcsRuns: vi.fn<Store["saveEcsRuns"]>(),
  addMissingRuns: vi.fn<Store["addMissingRuns"]>(),
  resolveRuns: vi.fn<Store["resolveRuns"]>(),
  unknownRuns: vi.fn<Store["unknownRuns"]>(),
  markCollected: vi.fn<Store["markCollected"]>(),
  markFailed: vi.fn<Store["markFailed"]>(),
};

const log = (id: string, message: string, minutes = 0) => ({
  logStreamName: `p/app/${id}`,
  timestamp: minutesAgo(minutes).getTime(),
  message,
});
const BOOT = "using Java";
const COMPLETED =
  "completed with the following parameters: [{}] and the following status: [COMPLETED]";

const added = () =>
  store.addMissingRuns.mock.calls.flatMap(([runs]) => runs.map((r) => `${r.task_id}:${r.status}`));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  aws.runningTaskArns.mockResolvedValue([arn("running")]);
  aws.stoppedTasks.mockResolvedValue({
    tasks: [{ taskArn: arn("done"), stoppedAt: NOW }, { taskArn: arn("stopping") }],
    missing: [],
  });
  aws.logEvents.mockResolvedValue(
    ["running", "done", "stopping", "old"].flatMap((id) => [log(id, BOOT, 1), log(id, COMPLETED)]),
  );
  store.unknownRuns.mockResolvedValue(new Map());
  store.markFailed.mockResolvedValue();
});

test("50분 안에 수집했으면 로그를 읽지 않는다", async () => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(50));
  expect(await collectAll([env("qa")], aws, store, NOW)).toBe(true);
  expect(store.saveEcsRuns.mock.calls[0][0].map((r) => r.task_id)).toEqual(["done"]);
  expect(aws.logEvents).not.toHaveBeenCalled();
  expect(store.markCollected).toHaveBeenCalledWith("qa", NOW);
});

test.each([
  ["처음 실행", null],
  ["50분 넘게 비었을 때", minutesAgo(51)],
  ["마지막 수집이 미래일 때", minutesAgo(-60)],
])("%s: ECS에 보이지 않는 실행만 로그로 채운다", async (_, last) => {
  store.lastCollectedAt.mockResolvedValue(last);
  await collectAll([env("qa")], aws, store, NOW);
  expect(aws.logEvents).toHaveBeenCalledWith(env("qa"), minutesAgo(24 * 60), NOW);
  expect(added()).toEqual(["old:SUCCEEDED"]);
});

test("상세를 읽지 못한 태스크는 결과를 모른다고 남긴 뒤 로그에서 찾은 결과로 바꾼다", async () => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  aws.stoppedTasks.mockResolvedValue({ tasks: [], missing: [arn("old"), arn("gone")] });
  await collectAll([env("qa")], aws, store, NOW);
  expect(store.addMissingRuns.mock.calls[0][0].map((r) => `${r.task_id}:${r.status}`)).toEqual([
    "old:UNKNOWN",
    "gone:UNKNOWN",
  ]);
  expect(store.resolveRuns.mock.calls[0][0].map((r) => r.task_id)).toEqual(["old"]);
});

test.each([
  ["로그 조회가 실패해도", () => aws.logEvents.mockRejectedValue(new Error("조회 제한"))],
  [
    "컨테이너 이름이 틀려도",
    () =>
      aws.stoppedTasks.mockResolvedValue({
        tasks: [{ taskArn: arn("other"), startedAt: NOW, stoppedAt: NOW, containers: [] }],
        missing: [arn("gone")],
      }),
  ],
])("%s 못 읽은 태스크는 이미 남아 있다", async (_, breakIt) => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  aws.stoppedTasks.mockResolvedValue({ tasks: [], missing: [arn("gone")] });
  breakIt();
  expect(await collectAll([env("qa")], aws, store, NOW)).toBe(false);
  expect(added()).toEqual(["gone:UNKNOWN"]);
  expect(store.markCollected).not.toHaveBeenCalled();
});

test("결과를 모르던 태스크가 ECS에서 사라져도 로그가 생기면 결과를 채운다", async () => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  store.unknownRuns.mockResolvedValue(
    new Map([
      ["old", minutesAgo(10)],
      ["gone", minutesAgo(10)],
    ]),
  );
  aws.stoppedTasks.mockResolvedValue({ tasks: [], missing: [] });
  await collectAll([env("qa")], aws, store, NOW);
  expect(store.resolveRuns.mock.calls[0][0].map((r) => r.task_id)).toEqual(["old"]);
  expect(added()).not.toContain("old:SUCCEEDED");
});

test.each([
  ["방금 시작했으면", 1, null, "UNKNOWN"],
  ["마지막 줄에서 15분까지는", 15, null, "UNKNOWN"],
  ["마지막 줄에서 15분이 넘으면", 16, null, "FAILED"],
  ["오래 돌았어도 방금 끝난 것을 알았으면", 120, 10, "UNKNOWN"],
  ["끝난 것을 안 지 15분이 넘으면", 120, 16, "FAILED"],
])("끝났다는 줄이 없을 때 %s %#", async (_, lastLine, noticed, status) => {
  store.lastCollectedAt.mockResolvedValue(null);
  aws.logEvents.mockResolvedValue([log("cut", BOOT, lastLine)]);
  if (noticed) store.unknownRuns.mockResolvedValue(new Map([["cut", minutesAgo(noticed)]]));
  await collectAll([env("qa")], aws, store, NOW);
  const saved = [store.resolveRuns, store.addMissingRuns].flatMap((save) =>
    save.mock.calls.flatMap(([runs]) => runs.map((r) => r.status)),
  );
  // 이미 결과를 모른다고 남긴 실행은 그대로 둔다.
  expect(saved).toEqual(noticed && status === "UNKNOWN" ? [] : [status]);
});

test("완료 줄이 다음 수집에 도착하면 성공으로 바꾼다", async () => {
  const runs = new Map<string, { status: string; stopped_at: string }>();
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  store.unknownRuns.mockImplementation(
    async () =>
      new Map(
        [...runs].filter(([, r]) => r.status === "UNKNOWN").map(([id, r]) => [id, new Date(r.stopped_at)]),
      ),
  );
  store.addMissingRuns.mockImplementation(async (added) => {
    for (const run of added) if (!runs.has(run.task_id)) runs.set(run.task_id, run);
  });
  store.resolveRuns.mockImplementation(async (resolved) => {
    for (const run of resolved) {
      if (runs.get(run.task_id)?.status === "UNKNOWN") runs.set(run.task_id, run);
    }
  });

  // 2시간 돈 배치. 1회차에는 상세를 읽지 못했고 시작 줄만 있다.
  aws.stoppedTasks.mockResolvedValueOnce({ tasks: [], missing: [arn("late")] });
  aws.logEvents.mockResolvedValueOnce([log("late", BOOT, 120)]);
  await collectAll([env("qa")], aws, store, NOW);
  expect(runs.get("late")?.status).toBe("UNKNOWN");

  aws.stoppedTasks.mockResolvedValueOnce({ tasks: [], missing: [] });
  aws.logEvents.mockResolvedValueOnce([log("late", BOOT, 120), log("late", COMPLETED, 1)]);
  await collectAll([env("qa")], aws, store, new Date(NOW.getTime() + 10 * 60_000));
  expect(runs.get("late")?.status).toBe("SUCCEEDED");
});

test("예정 시각이 잘못된 실행이 섞여도 모두 저장할 수 있는 값으로 넘긴다", async () => {
  store.lastCollectedAt.mockResolvedValue(null);
  const recorded = (time: string) => `jobExecutionId=1, scheduledTime=${time}, scheduleName=orderJob`;
  aws.logEvents.mockResolvedValue([
    log("good", recorded("2026-01-01T22:00:00Z"), 60),
    log("good", COMPLETED, 59),
    log("bad", recorded("2026-13-40T25:00:00Z"), 60),
    log("bad", COMPLETED, 59),
  ]);
  await collectAll([env("qa")], aws, store, NOW);
  const saved = store.addMissingRuns.mock.calls.flatMap(([runs]) => runs);
  expect(saved).toMatchObject([
    { task_id: "good", status: "SUCCEEDED", scheduled_at: "2026-01-01T22:00:00.000Z" },
    { task_id: "bad", status: "SUCCEEDED", scheduled_at: null },
  ]);
});

test("결과를 모르던 태스크를 ECS에서 읽었으면 로그를 찾지 않는다", async () => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  store.unknownRuns.mockResolvedValue(new Map([["done", minutesAgo(10)]]));
  await collectAll([env("qa")], aws, store, NOW);
  expect(aws.logEvents).not.toHaveBeenCalled();
});

test("컨테이너 이름이 틀리면 그 태스크를 저장하지 않고 오류로 남긴다", async () => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  aws.stoppedTasks.mockResolvedValue({
    tasks: [
      { taskArn: arn("done"), startedAt: NOW, stoppedAt: NOW, containers: [{ name: "app", exitCode: 0 }] },
      { taskArn: arn("other"), startedAt: NOW, stoppedAt: NOW, containers: [{ name: "x", exitCode: 0 }] },
    ],
    missing: [],
  });
  expect(await collectAll([env("qa")], aws, store, NOW)).toBe(false);
  expect(store.saveEcsRuns.mock.calls[0][0].map((r) => r.task_id)).toEqual(["done"]);
  expect(store.markFailed).toHaveBeenCalledWith("qa", "config");
  expect(store.markCollected).not.toHaveBeenCalled();
});

test("한 환경이 실패해도 이유를 남기고 다음 환경을 수집한다", async () => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  aws.stoppedTasks.mockRejectedValueOnce(new Error("로그인이 만료됨"));
  expect(await collectAll([env("qa"), env("qd")], aws, store, NOW)).toBe(false);
  expect(store.markFailed).toHaveBeenCalledWith("qa", "failed");
  expect(store.markCollected.mock.calls).toEqual([["qd", NOW]]);
});

test("실패 기록을 남기지 못해도 멈추지 않는다", async () => {
  store.lastCollectedAt.mockRejectedValueOnce(new Error("연결 끊김"));
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  store.markFailed.mockRejectedValue(new Error("연결 끊김"));
  await collectAll([env("qa"), env("qd")], aws, store, NOW);
  expect(store.markCollected).toHaveBeenCalledWith("qd", NOW);
});

const fail = (name: string, message: string) => Object.assign(new Error(message), { name });
const ARN = "arn:aws:sts::123456789012:assumed-role/sample";
test.each([
  ["aws", fail("ExpiredTokenException", ARN)],
  ["aws", fail("CredentialsProviderError", `SSO session for ${ARN} has expired`)],
  ["unreachable", fail("CredentialsProviderError", `getaddrinfo ENOTFOUND ${ARN}`)],
  ["denied", fail("AccessDeniedException", `User: ${ARN} is not authorized`)],
  ["config", fail("ClusterNotFoundException", ARN)],
  ["save", new Error(`Supabase 조회 실패: ${ARN}`)],
  ["failed", fail("SomethingException", ARN)],
  ["failed", ARN],
])("오류 원문은 데이터베이스에도 콘솔에도 남기지 않고 분류한 이름만 남긴다: %s", async (reason, error) => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  aws.stoppedTasks.mockRejectedValue(error);
  store.markFailed.mockRejectedValue(new Error(ARN));
  await collectAll([env("qa")], aws, store, NOW);
  expect(store.markFailed).toHaveBeenCalledWith("qa", reason);
  const printed = JSON.stringify(vi.mocked(console.error).mock.calls);
  expect(printed).toContain(reason);
  expect(printed).not.toMatch(/arn:|123456789012/);
});

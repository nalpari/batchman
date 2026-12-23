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
  unknownTaskIds: vi.fn<Store["unknownTaskIds"]>(),
  markCollected: vi.fn<Store["markCollected"]>(),
  markFailed: vi.fn<Store["markFailed"]>(),
};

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
    ["running", "done", "stopping", "old"].map((id) => ({
      logStreamName: `p/app/${id}`,
      timestamp: NOW.getTime(),
      message: "using Java",
    })),
  );
  store.unknownTaskIds.mockResolvedValue([]);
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
])("%s: ECS에 보이지 않는 실행만 로그로 채운다", async (_, last) => {
  store.lastCollectedAt.mockResolvedValue(last);
  await collectAll([env("qa")], aws, store, NOW);
  expect(aws.logEvents).toHaveBeenCalledWith(env("qa"), minutesAgo(24 * 60), NOW);
  expect(added()).toEqual(["old:FAILED"]);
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
  store.unknownTaskIds.mockResolvedValue(["old", "gone"]);
  aws.stoppedTasks.mockResolvedValue({ tasks: [], missing: [] });
  await collectAll([env("qa")], aws, store, NOW);
  expect(store.resolveRuns.mock.calls[0][0].map((r) => r.task_id)).toEqual(["old"]);
  expect(added()).not.toContain("old:FAILED");
});

test("결과를 모르던 태스크를 ECS에서 읽었으면 로그를 찾지 않는다", async () => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  store.unknownTaskIds.mockResolvedValue(["done"]);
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
  expect(store.markFailed.mock.calls[0][1]).toContain("컨테이너 app");
  expect(store.markCollected).not.toHaveBeenCalled();
});

test("한 환경이 실패해도 이유를 남기고 다음 환경을 수집한다", async () => {
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  aws.stoppedTasks.mockRejectedValueOnce(new Error("로그인이 만료됨"));
  expect(await collectAll([env("qa"), env("qd")], aws, store, NOW)).toBe(false);
  expect(store.markFailed).toHaveBeenCalledWith("qa", "로그인이 만료됨");
  expect(store.markCollected.mock.calls).toEqual([["qd", NOW]]);
});

test("실패 기록을 남기지 못해도 멈추지 않는다", async () => {
  store.lastCollectedAt.mockRejectedValueOnce(new Error("연결 끊김"));
  store.lastCollectedAt.mockResolvedValue(minutesAgo(10));
  store.markFailed.mockRejectedValue(new Error("연결 끊김"));
  await collectAll([env("qa"), env("qd")], aws, store, NOW);
  expect(store.markCollected).toHaveBeenCalledWith("qd", NOW);
});

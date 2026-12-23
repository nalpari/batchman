import { expect, test } from "vitest";
import { isStale, summarize } from "./run-summary";

test("같은 잡이 여러 번 실패해도 한 개로 센다", () => {
  expect(
    summarize([
      { job: "orderJob", status: "FAILED", runs: 10 },
      { job: "orderJob", status: "SUCCEEDED", runs: 90 },
      { job: "couponJob", status: "FAILED", runs: 1 },
    ]),
  ).toEqual({ failedJobs: 2, total: 101, succeeded: 90, stopped: 0, unknown: 0 });
});

test("중지됐거나 결과를 모르는 실행은 전체에도 실패에도 넣지 않는다", () => {
  expect(
    summarize([
      { job: "orderJob", status: "STOPPED", runs: 2 },
      { job: null, status: "UNKNOWN", runs: 1 },
      { job: "orderJob", status: "SUCCEEDED", runs: 3 },
    ]),
  ).toEqual({ failedJobs: 0, total: 3, succeeded: 3, stopped: 2, unknown: 1 });
});

test("이름을 모르는 실패도 센다", () => {
  expect(summarize([{ job: null, status: "FAILED", runs: 4 }]).failedJobs).toBe(1);
});

test("기록이 없으면 모두 0이다", () => {
  expect(summarize([])).toEqual({
    failedJobs: 0,
    total: 0,
    succeeded: 0,
    stopped: 0,
    unknown: 0,
  });
});

test("마지막 수집에서 30분이 넘어야 멈춘 것으로 본다", () => {
  const now = new Date("2026-01-01T01:00:00Z");
  expect(isStale(new Date("2026-01-01T00:30:00Z"), now)).toBe(false);
  expect(isStale(new Date("2026-01-01T00:29:59Z"), now)).toBe(true);
});

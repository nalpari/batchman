import { expect, test } from "vitest";
import { endedBefore, failureReason, hourTicks, type LaneRow, toCounts, toLanes } from "./run-lanes";
import { summarize } from "./run-summary";

// 한국 시간 1월 2일 10:30
const now = new Date("2026-01-02T01:30:00Z");
const ago = (hours: number) => now.getTime() / 1000 - hours * 3600;
const run = (status: string, from: number, to = from): LaneRow["runs"][number] => [
  status,
  ago(from),
  ago(to),
];
const exit = (exit_code: number | null, stop_code: string | null = null, stop_reason: string | null = null) => ({
  exit_code,
  stop_code,
  stop_reason,
});

/** 실행이 하나뿐인 배치의 칸들. */
const cellsOf = (runs: LaneRow["runs"], at = now, collected: Date | null = at) => {
  const { failed, passed } = toLanes([{ job: "orderJob", runs, last_failure: null }], at, collected);
  return [...failed, ...passed][0].cells;
};
const at = (time: string) => new Date(`2026-01-0${time}:00+09:00`);
const ended = (status: string, time: string, startedAt = at(time)): LaneRow["runs"][number] => [
  status,
  startedAt.getTime() / 1000,
  at(time).getTime() / 1000,
];

test("30분 칸 48개를 한국 시간 정각과 30분에 맞춘다", () => {
  const cells = cellsOf([ended("SUCCEEDED", "2T10:29"), ended("SUCCEEDED", "2T10:00")]);
  expect(cells).toHaveLength(48);
  expect(cells.filter((c) => c.state === "ok")).toEqual([
    { state: "ok", text: "10:00~지금 · 2번 실행" },
  ]);
  expect(cells[0]).toEqual({ state: "empty", text: "어제 10:30~11:00 · 실행 없음" });
  expect(cells[46].text).toBe("09:30~10:00 · 실행 없음");
});

test("칸 경계에 끝난 실행은 뒤 칸에 넣는다", () => {
  const cells = cellsOf([ended("SUCCEEDED", "2T08:00"), ended("SUCCEEDED", "2T08:29")]);
  expect(cells[43]).toEqual({ state: "ok", text: "08:00~08:30 · 2번 실행" });
  expect(cells[42].state).toBe("empty");
});

test("48칸보다 앞선 몇 분은 첫 칸에 합쳐 제목이 센 실행을 빠뜨리지 않는다", () => {
  const cells = cellsOf([ended("FAILED", "1T10:15")], at("2T10:10"));
  expect(cells).toHaveLength(48);
  expect(cells[0]).toEqual({ state: "failed", text: "어제 10:10~11:00 · 1번 실행, 1번 실패" });
});

test("실패가 하나라도 있으면 실패 칸이고, 오래 돌았어도 끝난 시각의 칸에만 표시한다", () => {
  const cells = cellsOf([
    ended("FAILED", "2T08:10", at("1T09:00")),
    ended("SUCCEEDED", "2T08:20"),
  ]);
  expect(cells.map((c) => c.state).filter((state) => state !== "empty")).toEqual(["failed"]);
  expect(cells[43].text).toBe("08:00~08:30 · 2번 실행, 1번 실패");
});

test("마지막 수집 뒤의 칸은 실행이 없다고 하지 않는다", () => {
  const cells = cellsOf([ended("SUCCEEDED", "2T07:40"), ended("SUCCEEDED", "2T08:05")], now, at("2T08:10"));
  expect(cells.slice(41).map((c) => [c.state, c.text])).toEqual([
    ["empty", "07:00~07:30 · 실행 없음"],
    ["ok", "07:30~08:00 · 1번 실행"],
    ["ok", "08:00~08:30 · 1번 실행 · 08:10까지 수집"],
    ["unknown", "08:30~09:00 · 수집 전"],
    ["unknown", "09:00~09:30 · 수집 전"],
    ["unknown", "09:30~10:00 · 수집 전"],
    ["unknown", "10:00~지금 · 수집 전"],
  ]);
});

test("중간까지만 수집한 칸에 실행이 없으면 모른다고 한다", () => {
  const cells = cellsOf([ended("SUCCEEDED", "2T07:00")], now, at("2T08:10"));
  expect(cells[43]).toEqual({ state: "unknown", text: "08:00~08:30 · 실행 없음 · 08:10까지 수집" });
  expect(cells[42].state).toBe("empty");
});

test("칸이 시작하고 몇 초 뒤에 수집을 마쳤으면 아직 수집하지 않은 칸으로 본다", () => {
  const collected = new Date(at("2T08:00").getTime() + 40_000);
  const cells = cellsOf([ended("SUCCEEDED", "2T07:00")], now, collected);
  expect(cells[43]).toEqual({ state: "unknown", text: "08:00~08:30 · 수집 전" });
});

const time = (hms: string) => new Date(`2026-01-02T${hms}+09:00`);

test.each([
  ["10:30:20", "10:30:10", "unknown", "10:30~지금 · 수집 전"],
  ["10:30:20", "10:30:01", "unknown", "10:30~지금 · 수집 전"],
  ["10:30:20", "10:30:20", "empty", "10:30~지금 · 실행 없음"],
  ["10:30:20", "10:30:00", "unknown", "10:30~지금 · 수집 전"],
  ["10:29:59", "10:29:00", "unknown", "10:00~지금 · 실행 없음 · 10:29까지 수집"],
  ["10:29:59", "10:29:59", "empty", "10:00~지금 · 실행 없음"],
  ["10:29:59", "09:50:00", "unknown", "10:00~지금 · 수집 전"],
])("%s에 열고 %s에 수집했으면 마지막 칸은 %s: %s", (opened, collected, state, text) => {
  const cells = cellsOf([ended("SUCCEEDED", "2T07:00")], time(opened), time(collected));
  expect(cells[47]).toEqual({ state, text });
});

test("칸의 모양과 글은 언제 열고 언제 수집했든 어긋나지 않는다", () => {
  for (let i = 0; i < 400; i++) {
    // 정각과 30분 근처, 그리고 넓게 흩어진 시각을 고루 본다.
    const opened = new Date(time("10:00:00").getTime() + ((i * 337) % 3700) * 1000);
    const collected = new Date(opened.getTime() - ((i * i * 13) % (i % 2 ? 90 : 5400)) * 1000);
    const cells = cellsOf([ended("SUCCEEDED", "2T07:00")], opened, collected);
    const context = `${opened.toISOString()} 열고 ${collected.toISOString()} 수집`;

    for (const { state, text } of cells.filter((cell) => cell.state !== "ok")) {
      const sure = text.endsWith("실행 없음");
      expect(state, `${context}: ${text}`).toBe(sure ? "empty" : "unknown");
    }
    // 마지막 칸은 연 시각까지 모두 수집했을 때만 실행이 없다고 한다.
    expect(cells[47].state, context).toBe(collected.getTime() === opened.getTime() ? "empty" : "unknown");
  }
});

test("수집을 마친 적이 없으면 확인한 실행 말고는 모두 모른다고 한다", () => {
  const cells = cellsOf([ended("FAILED", "2T08:10")], now, null);
  expect(cells.filter((c) => c.state === "unknown")).toHaveLength(47);
  expect(cells[43].state).toBe("failed");
});

test("중지된 실행만 있는 칸은 비우지 않고, 결과를 모르는 실행만 있는 칸은 모른다고 한다", () => {
  const cells = cellsOf([
    ended("SUCCEEDED", "2T06:10"),
    ended("STOPPED", "2T07:10"),
    ended("UNKNOWN", "2T08:10"),
    ended("SUCCEEDED", "2T09:10"),
    ended("UNKNOWN", "2T09:11"),
  ]);
  expect([41, 43, 45].map((i) => cells[i])).toEqual([
    { state: "ok", text: "07:00~07:30 · 1번 중지" },
    { state: "unknown", text: "08:00~08:30 · 1번 결과 모름" },
    { state: "ok", text: "09:00~09:30 · 1번 실행, 1번 결과 모름" },
  ]);
});

test("실패가 있는 배치만 골라 최근에 실패한 것부터 놓는다", () => {
  const { failed, passed } = toLanes(
    [
      {
        job: "couponJob",
        runs: [run("FAILED", 20), run("FAILED", 12), run("SUCCEEDED", 1)],
        last_failure: exit(1),
      },
      { job: "orderJob", runs: [run("SUCCEEDED", 3)], last_failure: null },
      { job: null, runs: [run("FAILED", 5)], last_failure: exit(null) },
    ],
    now,
    now,
  );
  expect(failed.map((l) => [l.name, l.failures, l.total, l.last])).toEqual([
    ["이름을 모르는 배치", 1, 1, { at: "05:30", reason: "종료 정보 없음" }],
    ["couponJob", 2, 3, { at: "어제 22:30", reason: "종료 코드 1" }],
  ]);
  expect(passed.map((l) => l.name)).toEqual(["orderJob"]);
});

test("중지됐거나 결과를 모르는 실행은 횟수에도 실패에도 넣지 않는다", () => {
  const rows: LaneRow[] = [
    { job: "orderJob", runs: [run("STOPPED", 3), run("SUCCEEDED", 2)], last_failure: null },
    { job: "payJob", runs: [run("STOPPED", 3)], last_failure: null },
    { job: null, runs: [run("UNKNOWN", 3)], last_failure: null },
  ];
  const { failed, passed } = toLanes(rows, now, now);
  expect(failed).toEqual([]);
  expect(passed.map((l) => [l.name, l.total])).toEqual([["orderJob", 1]]);
});

test("중지됐거나 결과를 모르는 실행의 횟수를 배치마다 남긴다", () => {
  const runs = [run("SUCCEEDED", 4), run("STOPPED", 3), run("UNKNOWN", 2), run("UNKNOWN", 1)];
  const { passed } = toLanes([{ job: "orderJob", runs, last_failure: null }], now, now);
  expect(passed[0]).toMatchObject({ total: 1, stopped: 1, unknown: 2 });
});

test("기준 시각 뒤에 끝난 실행은 숫자와 도표에서 똑같이 뺀다", () => {
  const rows = endedBefore(
    [
      {
        job: "orderJob",
        runs: [run("FAILED", 2), run("SUCCEEDED", 1), run("FAILED", 0), run("FAILED", -1)],
        last_failure: exit(137),
      },
      { job: "payJob", runs: [run("SUCCEEDED", 1), run("FAILED", -1)], last_failure: exit(1) },
      { job: "couponJob", runs: [run("FAILED", 3), run("SUCCEEDED", -1)], last_failure: exit(1) },
      { job: "stockJob", runs: [run("FAILED", -1)], last_failure: exit(1) },
    ],
    now,
  );
  const { failed, passed } = toLanes(rows, now, now);
  expect(summarize(toCounts(rows))).toMatchObject({ failedJobs: 2, total: 4, succeeded: 2 });
  // 가장 최근 실패가 빠졌으면 그 종료 정보를 남은 실패에 붙이지 않는다.
  expect(failed.map((l) => [l.name, l.failures, l.last])).toEqual([
    ["orderJob", 1, { at: "08:30", reason: "종료 정보 없음" }],
    ["couponJob", 1, { at: "07:30", reason: "종료 코드 1" }],
  ]);
  expect(passed.map((l) => l.name)).toEqual(["payJob"]);
});

test("실패 줄 수는 제목의 숫자와 같다", () => {
  const rows: LaneRow[] = [
    { job: "a", runs: [run("FAILED", 3), run("FAILED", 2)], last_failure: exit(1) },
    { job: "b", runs: [run("SUCCEEDED", 3), run("FAILED", 2)], last_failure: exit(1) },
    { job: null, runs: [run("FAILED", 3), run("UNKNOWN", 1)], last_failure: exit(null) },
    { job: "c", runs: [run("SUCCEEDED", 3), run("STOPPED", 1)], last_failure: null },
  ];
  const summary = summarize(toCounts(rows));
  expect(summary).toEqual({ failedJobs: 3, total: 6, succeeded: 2, stopped: 1, unknown: 1 });
  expect(toLanes(rows, now, now).failed).toHaveLength(summary.failedJobs);
});

test("기록이 없으면 줄도 없다", () => {
  expect(toLanes([], now, now)).toEqual({ failed: [], passed: [] });
});

test.each([
  [exit(1, "EssentialContainerExited", "Essential container in task exited"), "종료 코드 1"],
  [exit(137, "EssentialContainerExited"), "강제로 종료됨 (종료 코드 137)"],
  [exit(137, "EssentialContainerExited", "OutOfMemoryError: killed"), "메모리가 부족해 강제로 종료됨"],
  [exit(null, "TaskFailedToStart", "CannotPullContainerError: x"), "시작하지 못함 (CannotPullContainerError)"],
  [exit(null, "TaskFailedToStart"), "시작하지 못함"],
  [exit(0, "SpotInterruption"), "AWS가 중단시킴 (SpotInterruption)"],
  [exit(null), "종료 정보 없음"],
])("종료 정보 %j → %s", (failure, reason) => {
  expect(failureReason(failure)).toBe(reason);
});

test.each([
  ["2T10:30", [[3, "12시"], [9, "15시"], [15, "18시"], [21, "21시"], [27, "0시"], [33, "3시"], [39, "6시"], [45, "9시"]]],
  ["2T09:00", [[0, "9시"], [6, "12시"], [12, "15시"], [18, "18시"], [24, "21시"], [30, "0시"], [36, "3시"], [42, "6시"]]],
])("눈금은 한국 시간으로 3시간마다 칸의 시작에 있다: %s", (time, expected) => {
  expect(hourTicks(at(time)).map((t) => [t.cell, t.label])).toEqual(expected);
});

import { expect, test } from "vitest";
import { analysisOf } from "./analyses";

const now = new Date("2026-01-02T09:00:00Z");
const run = { started_at: "2026-01-02T08:00:00Z", stopped_at: "2026-01-02T08:01:00Z" };
const old = { started_at: "2026-01-01T08:00:00Z", stopped_at: "2026-01-01T08:01:00Z" };
const row = { task_id: "t", attempts: 1, started_at: "2026-01-02T08:55:00Z", error: null, title: null };

test.each([
  ["기록 없음", run, undefined, { state: "waiting" }],
  ["시작하지 못함", { ...run, started_at: null }, undefined, { state: "nolog" }],
  ["24시간 지남", old, undefined, { state: "old" }],
  ["하는 중", run, { ...row, status: "ANALYZING" as const }, { state: "analyzing" }],
  ["하다가 꺼짐", run, { ...row, status: "ANALYZING" as const, started_at: "2026-01-02T08:49:00Z" }, { state: "waiting" }],
  ["세 번째에 꺼짐", run, { ...row, status: "ANALYZING" as const, attempts: 3, started_at: "2026-01-02T08:49:00Z" }, { state: "failed", error: "failed", final: true }],
  ["실패", run, { ...row, status: "FAILED" as const, error: "ai" }, { state: "failed", error: "ai", final: false }],
  ["세 번 실패", run, { ...row, status: "FAILED" as const, error: "ai", attempts: 3 }, { state: "failed", error: "ai", final: true }],
  ["오래된 실패", old, { ...row, status: "FAILED" as const, error: "ai" }, { state: "failed", error: "ai", final: true }],
  ["끝남", old, { ...row, status: "DONE" as const, title: "원인" }, { state: "done", title: "원인" }],
])("%s", (_, target, found, expected) => {
  expect(analysisOf(target, found, now)).toEqual(expected);
});

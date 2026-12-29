import { createClient } from "@supabase/supabase-js";
import { afterEach, expect, test, vi } from "vitest";
import { analysisOf, getFailures, redoOf } from "./analyses";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => createClient("http://localhost:1", "test") }));
afterEach(() => vi.unstubAllGlobals());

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
  ["실패한 것을 다시 받는 중", old, { ...row, status: "FAILED" as const, error: "ai", attempts: 3, redo_started_at: "2026-01-02T08:55:00Z" }, { state: "analyzing" }],
  ["다시 받다가 꺼짐", old, { ...row, status: "FAILED" as const, error: "ai", redo_started_at: "2026-01-02T08:49:00Z" }, { state: "failed", error: "ai", final: true }],
  ["끝난 것을 다시 받는 중", old, { ...row, status: "DONE" as const, title: "원인", redo_started_at: "2026-01-02T08:55:00Z" }, { state: "done", title: "원인" }],
  ["끝남", old, { ...row, status: "DONE" as const, title: "원인" }, { state: "done", title: "원인" }],
])("%s", (_, target, found, expected) => {
  expect(analysisOf(target, found, now)).toEqual(expected);
});

test("다시 받는 중인지와, 다시 받지 못한 이유를 안다", () => {
  const done = { ...row, status: "DONE" as const };
  expect(redoOf(undefined, now)).toEqual({ running: false, error: null, since: null });
  expect(redoOf(done, now)).toEqual({ running: false, error: null, since: null });
  expect(redoOf({ ...done, redo_started_at: "2026-01-02T08:55:00Z" }, now)).toEqual({ running: true, error: null, since: "2026-01-02T08:55:00Z" });
  expect(redoOf({ ...done, redo_error: "ai" }, now)).toEqual({ running: false, error: "ai", since: null });
  // 앱이 도중에 꺼졌다.
  expect(redoOf({ ...done, redo_started_at: "2026-01-02T08:49:00Z" }, now)).toEqual({ running: false, error: "failed", since: null });
});

test("실패한 실행과 분석 결과를 나란히 읽어 실행마다 맞춘다", async () => {
  const at = new Date("2026-01-02T09:00:00Z");
  const asked: URL[] = [];
  let both = () => {};
  const ready = new Promise<void>((done) => (both = done));
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = new URL(input);
    if (asked.push(url) === 2) both();
    await ready; // 차례로 물으면 끝나지 않는다.
    const row = (id: string, title: string) => ({ task_id: id, status: "DONE", attempts: 1, started_at: "2026-01-02T08:05:00Z", error: null, title });
    if (url.pathname.endsWith("/analyses")) return Response.json([row("t2", "둘"), row("다른 실행", "아님")]);
    return Response.json(["t1", "t2"].map((task_id) => ({ ...run, task_id, job_name: "aJob", schedule_name: null, exit_code: 1, stop_code: null, stop_reason: null })));
  });
  const { items, unread } = (await getFailures("qd", at))!;
  expect(items.map(({ id, analysis }) => [id, analysis])).toEqual([["t1", { state: "waiting" }], ["t2", { state: "done", title: "둘" }]]);
  expect(unread).toBe(false);
  for (const url of asked) expect(url.searchParams.get("env")).toBe("eq.qd");
});

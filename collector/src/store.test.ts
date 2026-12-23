import { expect, test, vi } from "vitest";
import { createStore } from "./store.ts";

test("로그에서 찾은 결과는 결과를 모르던 기록에만 쓴다", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);

  await createStore("http://localhost:1", "test").resolveRuns([
    {
      env: "qa",
      task_id: "t1",
      source: "log",
      job_name: "orderJob",
      schedule_name: null,
      scheduled_at: null,
      started_at: "2026-01-01T00:00:00.000Z",
      stopped_at: "2026-01-01T00:01:00.000Z",
      status: "SUCCEEDED",
      job_execution_id: 1,
    },
  ]);

  const [url, init] = fetch.mock.calls[0];
  expect(init?.method).toBe("PATCH");
  expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
    env: "eq.qa",
    task_id: "eq.t1",
    status: "eq.UNKNOWN",
  });
});

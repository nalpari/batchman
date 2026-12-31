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

test("수집 시각이 실제로 바뀌었을 때만 성공이다", async () => {
  const answer = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", answer);
  const { markCollected } = createStore("http://localhost:1", "test");
  answer.mockResolvedValueOnce(Response.json([{ code: "qa" }]));
  await markCollected("qa", new Date());
  answer.mockResolvedValueOnce(Response.json([]));
  await expect(markCollected("qa", new Date())).rejects.toThrow("Supabase 저장 실패");
});

test("데이터베이스가 받지 못하는 글자가 한 줄에 있어도 묶음 전체가 실패하지 않게 뺀다", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  const run = {
    env: "qa",
    source: "log" as const,
    job_name: "orderJob",
    scheduled_at: null,
    started_at: "2026-01-01T00:00:00.000Z",
    stopped_at: "2026-01-01T00:01:00.000Z",
    status: "SUCCEEDED" as const,
    job_execution_id: 1,
  };
  const { addMissingRuns, resolveRuns } = createStore("http://localhost:1", "test");
  await addMissingRuns([
    { ...run, task_id: "good", schedule_name: "주문-1" },
    { ...run, task_id: "bad", schedule_name: "bad\0na\ud800me" },
  ]);
  await resolveRuns([{ ...run, task_id: "bad", schedule_name: "bad\0name" }]);

  const sent = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(sent[0].map((row: { schedule_name: string }) => row.schedule_name)).toEqual(["주문-1", "badna\ufffdme"]);
  expect(sent[1]).toMatchObject({ schedule_name: "badname", job_execution_id: 1, scheduled_at: null });
});

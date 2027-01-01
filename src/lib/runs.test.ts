import { beforeEach, expect, test, vi } from "vitest";
import { getRecentRuns } from "./runs";

const { fake } = vi.hoisted(() => ({
  fake: { last: null as string | null, error: null as { code: string; message: string } | null },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({ data: [], error: fake.error }),
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { last_collected_at: fake.last }, error: null }) }) }),
    }),
  }),
}));

const NOW = new Date("2026-01-02T00:00:00Z");
const after = (seconds: number) => new Date(NOW.getTime() + seconds * 1000).toISOString();
const lastOf = async (last: string | null) => {
  fake.last = last;
  return (await getRecentRuns("qa", NOW))?.lastCollectedAt?.toISOString() ?? null;
};
beforeEach(() => void Object.assign(fake, { last: null, error: null }));

test("시계가 빠른 PC가 남긴 미래의 수집 시각은 언제 수집했는지 모르는 것으로 본다", async () => {
  expect(await lastOf(after(2 * 60 * 60))).toBeNull();
  expect(await lastOf(after(5 * 60 + 1))).toBeNull();
});

test("이 PC의 시계가 데이터베이스보다 조금 느려도 방금 한 수집을 모른다고 하지 않는다", async () => {
  for (const seconds of [-600, 0, 0.5, 30, 5 * 60]) expect(await lastOf(after(seconds))).toBe(after(seconds));
  expect(await lastOf(null)).toBeNull();
});

test("조회 오류는 코드만 서버 로그에 남긴다", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  fake.error = { code: "42501", message: "sample-detail" };
  expect(await getRecentRuns("qa", NOW)).toBeNull();
  expect(JSON.stringify(log.mock.calls)).toContain("42501");
  expect(JSON.stringify(log.mock.calls)).not.toContain("sample-detail");
});

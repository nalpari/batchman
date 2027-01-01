import { isValidElement, type ReactElement } from "react";
import { expect, test, vi } from "vitest";
import { ENVS } from "@/lib/envs";
import Home from "./page";

vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAllowedUser: async () => ({ name: "홍길동", email: "user@example.com" }) }));
vi.mock("@/lib/team-env", () => ({ teamEnv: async () => (reads.push("env"), { error: "unread" }) }));
const { reads, gate } = vi.hoisted(() => ({ reads: [] as string[], gate: vi.fn(async () => {}) }));
vi.mock("@/lib/analyses", () => ({ getFailures: async () => (reads.push("failures"), null) }));
vi.mock("@/lib/runs", () => ({
  currentTime: () => new Date(2),
  getRecentRuns: async () => (reads.push("runs"), await gate(), {
    rows: [{ job: "a", runs: [], last_failure: { stop_reason: "원문" } }],
    summary: {},
    lastCollectedAt: new Date(1),
    now: new Date(2),
  }),
}));

const find = (node: unknown, name: string): ReactElement<object> | undefined => {
  if (Array.isArray(node)) return node.map((child) => find(child, name)).find(Boolean);
  if (!isValidElement<{ children?: unknown }>(node)) return undefined;
  if (typeof node.type === "function" && node.type.name === name) return node;
  return find(node.props.children, name);
};

// `next dev`는 서버 컴포넌트가 받은 값을 통째로 브라우저에 보낸다.
test("수집에는 실행 기록을 넘기지 않고 시각만 넘긴다", async () => {
  expect(find(await Home({ params: Promise.resolve({}), searchParams: Promise.resolve({ env: "live" }) }), "Collecting")?.props).toEqual({ env: ENVS[2], collected: { at: new Date(1), now: new Date(2) } });
});

test("서로 기다릴 필요 없는 조회는 나란히 한다", async () => {
  let open = () => {};
  gate.mockReturnValueOnce(new Promise<void>((done) => (open = done)));
  reads.length = 0;
  const page = Home({ params: Promise.resolve({}), searchParams: Promise.resolve({}) });
  await vi.waitFor(() => expect(reads.sort()).toEqual(["env", "failures", "runs"]));
  open();
  await page;
});

// 자동 수집의 타이머가 `Collecting` 안에 있다. 설정 창이나 AWS 상태 안에 들어가면 그것을 닫거나 바꿀 때 멈춘다.
test("자동 수집은 설정 창과 상관없이 본문에 늘 붙어 있다", async () => {
  const page = await Home({ params: Promise.resolve({}), searchParams: Promise.resolve({}) });
  const lead = find(page, "Lead");
  expect(find((lead!.props as { children: unknown }).children, "Collecting")).toBeDefined();
  for (const name of ["SettingsMenu", "Account", "AwsConnection"]) {
    expect(find(page, name)).toBeDefined();
    expect(find((lead!.props as { children: unknown }).children, name)).toBeUndefined();
  }
});

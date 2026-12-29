import { isValidElement, type ReactElement } from "react";
import { expect, test, vi } from "vitest";
import { ENVS } from "@/lib/envs";
import Home from "./page";

vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAllowedUser: async () => ({ name: "홍길동", email: "user@example.com" }) }));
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
test("AWS 상태에는 실행 기록을 넘기지 않고 시각만 넘긴다", async () => {
  expect(find(await Home({ params: Promise.resolve({}), searchParams: Promise.resolve({ env: "live" }) }), "AwsConnection")?.props).toEqual({ env: ENVS[2], collected: { at: new Date(1), now: new Date(2) } });
});

test("서로 기다릴 필요 없는 조회는 나란히 한다", async () => {
  let open = () => {};
  gate.mockReturnValueOnce(new Promise<void>((done) => (open = done)));
  reads.length = 0;
  const page = Home({ params: Promise.resolve({}), searchParams: Promise.resolve({}) });
  await vi.waitFor(() => expect(reads.sort()).toEqual(["failures", "runs"]));
  open();
  await page;
});

import { isValidElement, type ReactElement } from "react";
import { expect, test, vi } from "vitest";
import Home from "./page";

vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAllowedUser: async () => ({ name: "홍길동", email: "user@example.com" }) }));
vi.mock("@/lib/analyses", () => ({ getFailures: async () => null }));
vi.mock("@/lib/runs", () => ({
  ENV: "qa",
  getRecentRuns: async () => ({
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
  expect(find(await Home(), "AwsConnection")?.props).toEqual({ collected: { at: new Date(1), now: new Date(2) } });
});

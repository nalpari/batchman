import { isValidElement, type ReactElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import RunPage from "./runs/[task]/page";

const { at } = vi.hoisted(() => ({ at: { local: true } }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn(), useRouter: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAllowedUser: async () => ({ name: "홍길동", email: "user@example.com" }) }));
vi.mock("@/lib/local", () => ({ isLocalRequest: async () => at.local }));
vi.mock("@/lib/team-env", () => ({ teamEnv: async () => ({ error: "unread" }) }));
vi.mock("@/lib/analyses", () => ({ getFailure: async () => ({ analysis: { state: "waiting" }, redo: { running: false } }), isUnfinished: () => true }));
vi.mock("@/lib/analyze", () => ({ aiSettings: () => ({ choice: null, auto: false, blocked: "login" }), analyzeProgress: () => ({ running: false, done: 0, at: 0 }) }));

const find = (node: unknown, name: string): ReactElement<Record<string, unknown>> | undefined => {
  if (Array.isArray(node)) return node.map((child) => find(child, name)).find(Boolean);
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (typeof node.type === "function" && node.type.name === name) return node;
  return find(node.props.children, name);
};
const cause = async () => find(await RunPage({ params: Promise.resolve({ task: "t1" }), searchParams: Promise.resolve({}) }), "Cause")!.props;
beforeEach(() => void (at.local = true));

test("이 PC의 AI 상태는 이 PC에서 켠 앱일 때만 넘긴다", async () => {
  expect(await cause()).toMatchObject({ blocked: "login", auto: false });
  at.local = false;
  expect(await cause()).toMatchObject({ blocked: null, auto: true, redo: false });
});

import { isValidElement, type ReactElement } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AnalysisWatch } from "./analysis-watch";
import Home from "./page";
import RunPage from "./runs/[task]/page";

type Progress = { running: boolean; done: number; at: number };
// 컴포넌트를 함수로 부르고, effect는 의존 값이 바뀔 때만 정리하고 다시 돌린다.
const { hook, refresh, server } = vi.hoisted(() => ({
  hook: { refs: [] as { current: unknown }[], effects: [] as { deps: unknown[]; clean: void | (() => void) }[], ref: 0, effect: 0 },
  refresh: vi.fn(),
  server: { progress: { running: false, done: 0, at: 0 }, state: "analyzing", redo: { running: false, error: null, since: null } as object, onRead: () => {} },
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn(), useRouter: () => router }));
const router = { refresh };
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: (initial: unknown) => (hook.refs[hook.ref++] ??= { current: initial }),
  useEffect: (run: () => void | (() => void), deps: unknown[]) => {
    const at = hook.effect++;
    const old = hook.effects[at];
    if (old && deps.every((value, i) => value === old.deps[i])) return;
    old?.clean?.();
    hook.effects[at] = { deps, clean: run() };
  },
  startTransition: (update: () => void) => update(),
}));
vi.mock("@/lib/team-env", () => ({ teamEnv: async () => ({ error: "unread" }) }));
vi.mock("@/lib/auth", () => ({ getAllowedUser: async () => ({ name: "홍길동", email: "user@example.com" }) }));
vi.mock("@/lib/local", () => ({ isLocalRequest: async () => true }));
vi.mock("@/lib/analyze", () => ({ analyzeProgress: () => ({ ...server.progress }), analyzeBlock: () => null , aiSettings: () => ({ choice: null, auto: true, blocked: null })}));
vi.mock("@/lib/analyses", async (original) => ({
  ...(await original<typeof import("@/lib/analyses")>()),
  getFailures: async () => (server.onRead(), { items: [{ id: "t1", analysis: { state: server.state } }], more: false, unread: false }),
  getFailure: async () => (server.onRead(), { analysis: { state: server.state }, redo: server.redo }),
}));
vi.mock("@/lib/runs", () => ({ currentTime: () => new Date(1), getRecentRuns: async () => ({ rows: [], summary: {}, lastCollectedAt: null, now: new Date(1) }) }));

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** `POST /aws`가 답할 진행. */
let answer: () => Progress;
let asked: number;
let tab: { hidden: boolean; addEventListener: (name: string, listener: () => void) => void; removeEventListener: () => void };
/** 탭이 숨거나 보일 때 브라우저가 부른다. */
let look: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(hook, { refs: [], effects: [] });
  Object.assign(server, { progress: { running: false, done: 0, at: 0 }, state: "analyzing", redo: { running: false, error: null, since: null }, onRead: () => {} });
  refresh.mockReset();
  asked = 0;
  answer = () => ({ running: false, done: 0, at: 0 });
  tab = { hidden: false, addEventListener: (_: string, listener: () => void) => void (look = listener), removeEventListener() {} };
  vi.stubGlobal("document", tab);
  vi.stubGlobal("fetch", async () => (asked++, Response.json(answer())));
});
afterEach(() => {
  for (const { clean } of hook.effects) clean?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show(progress: Partial<Progress>, unfinished: string[]) {
  Object.assign(hook, { ref: 0, effect: 0 });
  AnalysisWatch({ running: false, done: 0, at: 0, ...progress, unfinished: unfinished.join() });
}

const find = (node: unknown): ReactElement<Parameters<typeof AnalysisWatch>[0]> | undefined => {
  if (Array.isArray(node)) return node.map(find).find(Boolean);
  if (!isValidElement<{ children?: unknown }>(node)) return undefined;
  return node.type === AnalysisWatch ? (node as never) : find(node.props.children);
};
const pages = [
  ["첫 화면", () => Home({ params: Promise.resolve({}), searchParams: Promise.resolve({}) })],
  ["상세", () => RunPage({ params: Promise.resolve({ task: "t1" }), searchParams: Promise.resolve({}) })],
] as const;

test.each(pages)("%s: 결과를 읽기 전의 진행을 넘겨, 읽는 사이에 끝난 것을 알아챈다", async (_, page) => {
  server.progress = { running: true, done: 3, at: 7 };
  server.onRead = () => void (server.progress = { running: false, done: 4, at: 8 });
  expect(find(await page())?.props).toEqual({ running: true, done: 3, at: 7, unfinished: "t1" });
});

test.each(pages)("%s: 모두 끝났으면 다시 확인하지 않는다", async (_, page) => {
  server.state = "done";
  expect(find(await page())?.props).toMatchObject({ unfinished: "" });
});

test("상세: 다시 받는 중이면 실행과 시작한 시각을 함께 넘긴다", async () => {
  Object.assign(server, { state: "done", redo: { running: true, error: null, since: "2026-01-02T08:55:00Z" } });
  expect(find(await pages[1][1]())?.props).toMatchObject({ unfinished: "t1@2026-01-02T08:55:00Z" });
});

test("읽는 사이에 마지막 분석이 끝났으면 화면을 새로 받는다", async () => {
  answer = () => ({ running: false, done: 4, at: 0 });
  show({ running: true, done: 3 }, ["t1"]);
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  expect(refresh).toHaveBeenCalledOnce();
});

test("화면을 만들 때는 돌지 않았어도, 끝나지 않은 것이 보이면 뒤에 시작해 끝난 것을 알아챈다", async () => {
  show({}, ["t1"]);
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  answer = () => ({ running: true, done: 0, at: 0 });
  await vi.advanceTimersByTimeAsync(15 * SECOND);
  expect(refresh).not.toHaveBeenCalled();
  answer = () => ({ running: false, done: 1, at: 0 });
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  expect(refresh).toHaveBeenCalledOnce();
});

test("다른 PC가 분석하면 정해 둔 횟수만 화면을 새로 받고, 그 뒤에는 묻지도 않는다", async () => {
  // 화면을 새로 받을 때마다 새 `at`이 온다.
  refresh.mockImplementation(() => show({ at: Date.now() }, ["t1"]));
  show({}, ["t1"]);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(5);
  const before = asked;
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect([refresh.mock.calls.length, asked]).toEqual([5, before]);
});

test("모두 끝났고 도는 것도 없으면 묻지 않는다", async () => {
  show({}, []);
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect([asked, refresh.mock.calls.length]).toEqual([0, 0]);
});

test("다 쓴 뒤에도 새로운 실패가 보이면 처음부터 다시 확인한다", async () => {
  let shown = ["t1"];
  refresh.mockImplementation(() => show({ at: Date.now() }, shown));
  show({}, shown);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(5);
  show({ at: 1 }, []);
  shown = ["t2"];
  show({ at: 2 }, shown);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(10);
  // 이미 본 것이 줄거나 그대로면 다시 세지 않는다.
  show({ at: 3 }, shown);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(10);
});

test("같은 실행이라도 새로 다시 받기 시작했으면 처음부터 다시 확인하고, 한 번에 다섯 번을 넘지 않는다", async () => {
  let shown = ["t1"];
  refresh.mockImplementation(() => show({ at: Date.now() }, shown));
  show({}, shown);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(5);
  for (const [i, since] of ["2026-01-02T08:55:00Z", "2026-01-02T09:55:00Z"].entries()) {
    show({ at: i + 1 }, []);
    shown = [`t1@${since}`];
    show({ at: i + 2 }, shown);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(5 * (i + 2));
  }
});

test("한 번 답을 못 받아도 이어서 묻고, 계속 못 받으면 멈춘다", async () => {
  let lost = 1;
  const reply = answer;
  answer = () => {
    if (lost-- > 0) throw new TypeError("fetch failed");
    return reply();
  };
  show({ running: true }, ["t1"]);
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  answer = () => ({ running: false, done: 1, at: 0 });
  await vi.advanceTimersByTimeAsync(15 * SECOND);
  expect(refresh).toHaveBeenCalled();

  answer = () => {
    throw new TypeError("fetch failed");
  };
  show({ running: true, at: 1 }, ["t1"]);
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  const before = asked;
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(asked).toBe(before);
});

test("끝났다는데 화면이 바뀌지 않아도 몇 번만 새로 받는다", async () => {
  answer = () => ({ running: false, done: 1, at: 0 });
  show({ running: true }, []);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(3);
});

test("숨겼던 탭을 다시 보면 화면을 한 번 새로 받는다", async () => {
  show({}, []);
  look();
  expect(refresh).not.toHaveBeenCalled();
  tab.hidden = true;
  look();
  tab.hidden = false;
  look();
  look();
  expect(refresh).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect([refresh.mock.calls.length, asked]).toEqual([1, 0]);
});

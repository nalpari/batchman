import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ago, Collect, schedule } from "./collect";

// `aws-login.test.tsx`처럼 상태를 배열에 두고 컴포넌트를 함수로 부른다. effect는 의존 값이 바뀔 때만 돌리고 정리한다.
type Effect = { run: () => void | (() => void); deps: unknown[]; clean?: void | (() => void); fresh: boolean };
const { slots, refresh } = vi.hoisted(() => ({
  slots: { values: [] as unknown[], next: 0, effects: [] as Effect[], nextEffect: 0 },
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("react", async (original) => {
  const slot = (initial: unknown) => {
    const at = slots.next++;
    if (slots.values.length <= at) slots.values.push(initial);
    return at;
  };
  return {
    ...(await original<typeof import("react")>()),
    useState: (initial: unknown) => {
      const at = slot(initial);
      return [slots.values[at], (value: unknown) => void (slots.values[at] = value)];
    },
    useRef: (initial: unknown) => slots.values[slot({ current: initial })],
    useEffect: (run: Effect["run"], deps: unknown[]) => {
      const at = slots.nextEffect++;
      const old = slots.effects[at];
      const fresh = !old || old.fresh || deps.some((value, i) => value !== old.deps[i]);
      slots.effects[at] = { run, deps, fresh, clean: old?.clean };
    },
    useEffectEvent: (callback: (...args: unknown[]) => unknown) => {
      const latest = slots.values[slot({ current: callback })] as { current: typeof callback };
      latest.current = callback;
      return (...args: unknown[]) => latest.current(...args);
    },
    startTransition: (update: () => void) => update(),
  };
});

const MINUTE = 60_000;
/** 정각에서 5분 지난 때. 다음 자동 수집은 5분 뒤다. */
const NOW = Date.parse("2026-01-02T00:05:00Z");
type Props = Parameters<typeof Collect>[0];
const LOGIN = { method: "sso", name: "sample-a", id: "a" } as const;
/** 마지막 수집이 지금부터 `minutes`분 전인 화면. */
const props = (minutes: number | null, more: Partial<Props> = {}): Props => ({
  env: "qa",
  state: "connected",
  login: LOGIN,
  missing: null,
  ready: (more.state ?? "connected") === "connected" && !more.missing,
  failures: [],
  collecting: null,
  collected: { at: minutes === null ? null : Date.now() - minutes * MINUTE, now: Date.now() },
  ...more,
});

type Any = ReactElement<{ children?: ReactNode; disabled?: boolean; onClick?: () => unknown }>;
const elements = (node: ReactNode): Any[] =>
  Children.toArray(node).flatMap((child) =>
    isValidElement(child) ? [child as Any, ...elements((child as Any).props.children)] : [],
  );
const text = (node: ReactNode): string =>
  Children.toArray(node)
    .map((child) => (isValidElement(child) ? text((child as Any).props.children) : String(child)))
    .join(" ");
function draw(value: Props) {
  Object.assign(slots, { next: 0, nextEffect: 0 });
  return Collect(value);
}
const button = (value: Props) => elements(draw(value)).find(({ type }) => type === "button");
/** 화면을 그리고 effect를 돌린 뒤 곧바로 할 일을 끝낸다. */
async function show(value: Props) {
  draw(value);
  for (const effect of slots.effects) {
    if (!effect.fresh) continue;
    effect.clean?.();
    effect.clean = effect.run();
    effect.fresh = false;
  }
  await vi.advanceTimersByTimeAsync(1);
}
/** 컴포넌트가 사라진다. ref와 상태는 남는다(React의 Activity, 개발 모드의 두 번 돌리기). */
function hide() {
  for (const effect of slots.effects) {
    effect.clean?.();
    Object.assign(effect, { clean: undefined, fresh: true });
  }
}

const sent = vi.fn<(url: string, init: { body: string }) => Promise<Response>>();
const bodies = () => sent.mock.calls.map(([, { body }]) => JSON.parse(body));
const of = (result: object, env = "qa") => ({ envs: [{ env, result }] });
const OK = of({ ok: true, saved: 3, restored: 1200, unread: 0 });
const PENDING = { pending: true, job: "j1" };
const START = { action: "collect", auto: false, login: LOGIN };
const AUTO = { ...START, auto: true };
const answers = (...values: object[]) => {
  for (const value of values) sent.mockImplementationOnce(async () => Response.json(value));
};
let page: { hidden: boolean; addEventListener: (name: string, listener: () => void) => void; removeEventListener: () => void };
let look: () => void;
beforeEach(() => {
  Object.assign(slots, { values: [], next: 0, effects: [], nextEffect: 0 });
  schedule.due = 0;
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0);
  refresh.mockReset();
  sent.mockReset().mockImplementation(async () => Response.json(OK));
  vi.stubGlobal("fetch", sent);
  page = { hidden: false, addEventListener: (_, listener) => void (look = listener), removeEventListener() {} };
  vi.stubGlobal("document", page);
});
afterEach(() => {
  hide();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("마지막 수집이 얼마나 됐는지 적는다", () => {
  const minutes = [null, 0, 1, 59, 60, 23 * 60 + 59, 24 * 60];
  expect(minutes.map((n) => ago(n === null ? null : NOW - n * MINUTE, NOW))).toEqual([
    "수집한 적 없음", "방금 수집", "1분 전 수집", "59분 전 수집", "1시간 전 수집", "23시간 전 수집", "1일 전 수집",
  ]);
  // 시계가 빠른 PC가 남긴 시각은 방금이 아니다.
  expect(ago(NOW + 4 * MINUTE, NOW)).toBe("방금 수집");
  expect(ago(NOW + 120 * MINUTE, NOW)).toBe("수집한 적 없음");
});

test("지금 수집을 누르면 끝날 때까지 누를 수 없고, 끝나면 결과를 보이고 화면을 새로 받는다", async () => {
  await show(props(5));
  answers(PENDING, PENDING);
  const pressed = button(props(5))!.props.onClick!();
  expect(button(props(5))!.props).toMatchObject({ disabled: true, children: "수집 중..." });
  button(props(5))!.props.onClick!(); // 겹쳐 눌러도 한 번만 보낸다.
  await vi.advanceTimersByTimeAsync(4_000);
  await pressed;
  const progress = { action: "collected", job: "j1" };
  expect(bodies()).toEqual([START, progress, progress]);
  expect(text(draw(props(0)))).toContain("실행 3건 확인, 로그에서 1,200건 확인");
  expect(button(props(0))!.props.disabled).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
});

/** 자동 수집을 물은 때를 `시:분:초`로. */
function autoTimes() {
  const at: string[] = [];
  sent.mockImplementation(async (_, { body }) => {
    if (JSON.parse(body).auto) at.push(new Date().toISOString().slice(11, 19));
    return Response.json(OK);
  });
  return at;
}

test.each([
  ["방금 수집했어도", props(0)],
  ["오래 수집하지 않았어도", props(40)],
  ["수집한 적이 없어도", props(null)],
])("%s 화면을 열 때는 하지 않고 정각부터 10분마다 한다", async (_, value) => {
  const at = autoTimes();
  await show(value);
  expect(at).toEqual([]);
  await vi.advanceTimersByTimeAsync(26 * MINUTE);
  expect(at).toEqual(["00:10:00", "00:20:00", "00:30:00"]);
  expect(bodies()[0]).toEqual(AUTO);
});

test("여러 PC가 한꺼번에 묻지 않게 조금씩 늦춘다", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  const at = autoTimes();
  await show(props(5));
  await vi.advanceTimersByTimeAsync(16 * MINUTE);
  expect(at).toEqual(["00:10:10", "00:20:10"]);
});

test.each([
  ["AWS 연결을 끊었으면", { state: "disconnected" as const }],
  ["설정이 없으면", { missing: "sql" as const }],
])("%s 하지 않고, 다시 되면 다음 때부터 한다", async (_, broken) => {
  const at = autoTimes();
  await show(props(5, broken));
  await vi.advanceTimersByTimeAsync(7 * MINUTE);
  await show(props(5));
  expect(at).toEqual([]);
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(at).toEqual(["00:20:00"]);
});

test("AWS 로그인이 바뀌어도 누르지 않으면 바로 수집하지 않는다", async () => {
  await show(props(5));
  await show(props(5, { login: { ...LOGIN, id: "b" } }));
  await vi.advanceTimersByTimeAsync(4 * MINUTE);
  expect(sent).not.toHaveBeenCalled();
});

test("자동 수집의 때가 막 지났을 때 환경을 바꿔도 건너뛰지 않는다", async () => {
  vi.mocked(Math.random).mockReturnValue(0.75); // 10분 15초
  await show(props(5));
  await vi.advanceTimersByTimeAsync(5 * MINUTE + 5_000); // 10분 5초
  expect(sent).not.toHaveBeenCalled();
  hide();
  Object.assign(slots, { values: [], next: 0, effects: [], nextEffect: 0 }); // 환경마다 새 컴포넌트다.
  await show(props(5, { env: "live" }));
  await vi.advanceTimersByTimeAsync(11_000);
  expect(bodies()).toEqual([AUTO]);
});

test("열려 있는지 확인하지 못했으면 알리고, 잠시 뒤에 화면을 새로 받는다", async () => {
  const value = props(5, { missing: "unknown", ready: false });
  await show(value);
  expect(text(draw(value))).toContain("수집할 수 있는지 확인하지 못했습니다");
  expect(button(value)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(refresh).toHaveBeenCalled();
});

test("숨겨진 탭에서는 하지 않고, 다시 보이면 지난 때를 메우지 않고 다음 때를 기다린다", async () => {
  const at = autoTimes();
  page.hidden = true;
  await show(props(5));
  await vi.advanceTimersByTimeAsync(20 * MINUTE);
  page.hidden = false;
  look();
  await vi.advanceTimersByTimeAsync(4 * MINUTE);
  expect(at).toEqual([]);
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(at).toEqual(["00:30:00"]);
});

test("버튼으로 수집해도 자동 수집의 때는 그대로다", async () => {
  const at = autoTimes();
  await show(props(5));
  await vi.advanceTimersByTimeAsync(3 * MINUTE);
  await button(props(5))!.props.onClick!();
  expect(bodies()).toEqual([START]);
  await show(props(0));
  await vi.advanceTimersByTimeAsync(13 * MINUTE);
  expect(at).toEqual(["00:10:00", "00:20:00"]);
});

test("자동 수집이 실패하면 이유를 보이고 다음 때에 다시 한다", async () => {
  await show(props(5));
  sent.mockImplementation(async () => Response.json({ error: "denied" }));
  await vi.advanceTimersByTimeAsync(5 * MINUTE + 1);
  expect(text(draw(props(5)))).toContain("이 AWS 로그인에는 수집할 권한이 없습니다.");
  await show(props(5));
  await vi.advanceTimersByTimeAsync(9 * MINUTE);
  expect(sent).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(sent).toHaveBeenCalledTimes(2);
});

test.each([
  ["다른 PC가 수집하는 중이면", of({ skipped: "running", retryIn: 60 }), 60],
  // 시계가 빠른 PC는 데이터베이스의 때가 되기 전에 묻는다.
  ["이 때에 이미 수집했으면", of({ skipped: "recent", retryIn: 20 }), 20],
])("%s 알리지 않고 화면만 새로 받고, 서버가 알려 준 뒤에 다시 묻는다", async (_, answer, seconds) => {
  await show(props(5));
  answers(PENDING, answer);
  await vi.advanceTimersByTimeAsync(5 * MINUTE + 1);
  await show(props(5));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(sent).toHaveBeenCalledTimes(2);
  expect(text(draw(props(5)))).not.toMatch(/다른 사람|방금 수집해서/);
  // 다른 PC가 모은 기록이나 이 PC의 원인 분석이 있을 수 있어 화면은 새로 받는다.
  expect(refresh).toHaveBeenCalledOnce();
  await show(props(5));
  await vi.advanceTimersByTimeAsync((seconds - 2) * 1000);
  expect(sent).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(sent).toHaveBeenCalledTimes(3);
  expect(bodies()[2]).toEqual(AUTO);
});

test("화면에서 본 로그인이 바뀌었다고 하면 알리고 화면을 새로 받되, 곧바로 다시 하지 않는다", async () => {
  await show(props(5));
  answers({ error: "changed" });
  await button(props(5))!.props.onClick!();
  expect(refresh).toHaveBeenCalledOnce();
  const next = props(5, { login: { ...LOGIN, id: "b" } });
  await show(next);
  expect(text(draw(next))).toContain("그사이 AWS 연결이 바뀌어 수집하지 않았습니다.");
  expect(sent).toHaveBeenCalledOnce();
});

test.each([
  ["AWS 상태를 확인하지 못했으면", { state: "failed" as const }],
  ["실행 기록을 조회하지 못했으면", { collected: null }],
])("%s 정해 둔 횟수만 다시 확인하고, 돌아오면 자동 수집을 잇는다", async (_, broken) => {
  await show(props(40, broken));
  expect(refresh).not.toHaveBeenCalled();
  const at: number[] = [];
  refresh.mockImplementation(() => void at.push(Math.round((Date.now() - NOW) / 1000)));
  await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE);
  expect(at).toEqual([30, 90, 210, 510, 1110]);
  expect(sent).not.toHaveBeenCalled();

  look(); // 탭을 다시 보면 처음부터 다시 확인한다.
  await vi.advanceTimersByTimeAsync(31_000);
  expect(at).toHaveLength(6);
  await show(props(40));
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(bodies()).toEqual([AUTO]);
});

test("연결을 끊었으면 다시 확인하지 않는다", async () => {
  await show(props(40, { state: "disconnected" }));
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(refresh).not.toHaveBeenCalled();
});

test("컴포넌트가 사라지면 진행 조회와 새로고침을 멈추고, 다시 생기면 하던 수집을 이어서 묻는다", async () => {
  await show(props(40));
  answers(PENDING);
  void button(props(40))!.props.onClick!();
  await vi.advanceTimersByTimeAsync(1);
  hide();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(sent).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();

  await show(props(0));
  expect(bodies()[1]).toEqual({ action: "collected", job: "j1" });
  expect(refresh).toHaveBeenCalledOnce();
});

test("화면을 열 때 이미 돌고 있던 수집을 이어서 본다", async () => {
  const value = props(40, { collecting: "j0" });
  expect(button(value)!.props.disabled).toBe(true);
  await show(value);
  expect(bodies()).toEqual([{ action: "collected", job: "j0" }]);
});

const LIVE_LEFT = { ...PENDING, done: OK.envs, running: ["live"] };
const LIVE_FAILED = { envs: [...OK.envs, { env: "live", result: { error: "timeout" } }] };

test("보고 있는 환경이 끝났으면 다른 환경이 돌고 있어도 결과를 보이고 누를 수 있게 하고, 나머지는 끝나는 대로 알린다", async () => {
  await show(props(5));
  answers(PENDING, { ...PENDING, done: [], running: ["qa", "live"] }, LIVE_LEFT, LIVE_LEFT, LIVE_FAILED);
  void button(props(5))!.props.onClick!();
  await vi.advanceTimersByTimeAsync(2_001);
  expect(button(props(5))!.props.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(button(props(0))!.props.disabled).toBe(false);
  expect(text(draw(props(0)))).toContain("실행 3건 확인");
  // 같은 결과를 또 받아도 화면을 다시 받지 않는다.
  await vi.advanceTimersByTimeAsync(2_000);
  expect(refresh).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(text(draw(props(0)))).toMatch(/실행 3건 확인.*라이브\s+수집 안 됨.*너무 오래 걸려/);
  expect(refresh).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(sent).toHaveBeenCalledTimes(5);
});

test("보고 있는 환경이 아직 돌면 다른 환경이 끝나도 수집 중이다", async () => {
  const live = props(5, { env: "live" });
  await show(live);
  answers(PENDING, LIVE_LEFT);
  void button(live)!.props.onClick!();
  await vi.advanceTimersByTimeAsync(2_001);
  expect(button(live)!.props).toMatchObject({ disabled: true, children: "수집 중..." });
  expect(refresh).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(button(live)!.props.disabled).toBe(false);
});

test("설정하지 않은 환경을 보고 있으면 한 환경이 끝나는 대로 다시 누를 수 있다", async () => {
  const value = props(null, { env: "qd", missing: ["BATCH_QD_FAMILY"], ready: true });
  await show(value);
  answers(PENDING, { ...PENDING, done: [], running: ["qa", "live"] }, LIVE_LEFT);
  void button(value)!.props.onClick!();
  await vi.advanceTimersByTimeAsync(2_001);
  expect(button(value)!.props.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(button(value)!.props.disabled).toBe(false);
});

test("다른 환경이 도는 동안에도 다시 누르거나 때가 되면 수집하고, 진행은 새 수집으로만 묻는다", async () => {
  await show(props(5));
  let made = 0;
  sent.mockImplementation(async (_, { body }) => {
    const { action, job } = JSON.parse(body);
    return Response.json(action === "collect" ? { pending: true, job: `j${++made}` } : { ...LIVE_LEFT, job });
  });
  const press = async () => {
    void button(props(5))!.props.onClick!();
    await vi.advanceTimersByTimeAsync(2_001);
    await show(props(5));
  };
  await press();
  await press();
  sent.mockClear();
  await vi.advanceTimersByTimeAsync(4_000);
  expect(bodies()).toEqual([{ action: "collected", job: "j2" }, { action: "collected", job: "j2" }]);
  sent.mockClear();
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(bodies().filter(({ action }) => action === "collect")).toEqual([AUTO]);
  expect(bodies().at(-1)).toEqual({ action: "collected", job: "j3" });
});

test("자동 수집이 건너뛴 환경은 다른 환경이 돌고 있어도 서버가 알려 준 뒤에 다시 묻는다", async () => {
  const left = { ...PENDING, done: of({ skipped: "running", retryIn: 60 }).envs, running: ["live"] };
  await show(props(5));
  sent.mockImplementation(async () => Response.json(left));
  await vi.advanceTimersByTimeAsync(5 * MINUTE + 1);
  await show(props(5));
  expect(text(draw(props(5)))).not.toMatch(/다른 사람/);
  const autos = () => bodies().filter(({ action }) => action === "collect").length;
  await vi.advanceTimersByTimeAsync(58_000);
  expect(autos()).toBe(1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(autos()).toBe(2);
});

test("설정이 없으면 버튼 대신 채울 것을 보인다", () => {
  const vars = props(null, { missing: ["AWS_REGION"] });
  expect(button(vars)).toBeUndefined();
  expect(text(draw(vars))).toContain("AWS_REGION");
  expect(text(draw(props(null, { missing: "sql" })))).toContain("_app_collect.sql");
  expect(text(draw(props(null, { missing: "closed" })))).toContain("열려 있지 않습니다");
  expect(button(props(5, { state: "disconnected" }))).toBeUndefined();
});

test("보고 있는 환경이 아니어도 실패한 환경과 이유를 보이고, 수집할 환경이 있으면 버튼과 자동 수집을 둔다", async () => {
  const live = props(5, { env: "live", state: "disconnected", ready: true, failures: [{ env: "qd", error: "closed" }, { env: "live", error: "aws" }] });
  await show(live);
  expect(button(live)).toBeDefined();
  expect(text(draw(live))).toContain("AWS 로그인이 풀려 수집하지 못했습니다.");
  expect(text(draw(live))).toMatch(/QD\s+수집 안 됨.*QD :\s+이 환경은 앱에서 수집하도록 열려 있지 않습니다/);
  answers({ envs: [{ env: "qd", result: { error: "aws" } }, { env: "qa", result: { ok: true, saved: 1, restored: 0, unread: 0 } }, { env: "live", result: { ok: true, saved: 7, restored: 0, unread: 0 } }] });
  await button(live)!.props.onClick!();
  const shown = text(draw(live));
  expect(shown).toContain("실행 7건 확인");
  expect(shown).toMatch(/QD :\s+AWS 로그인이 풀려/);
  expect(shown).not.toMatch(/실행 1건|열려 있지 않습니다/);
  const at = autoTimes();
  await vi.advanceTimersByTimeAsync(6 * MINUTE);
  expect(at).toEqual(["00:10:00"]);
});

test("보고 있는 환경의 설정이 빠졌어도 다른 환경은 수집할 수 있다", () => {
  const value = props(null, { env: "qd", missing: ["BATCH_QD_FAMILY"], ready: true });
  expect(text(draw(value))).toContain("BATCH_QD_FAMILY");
  // 무엇이 빠졌는지 이미 보이므로 수집하지 못했다고 또 알리지 않는다.
  const failed = { ...value, failures: [{ env: "qd" as const, error: "setup" as const }] };
  expect(text(draw(failed)).match(/수집 설정이 필요합니다/g)).toHaveLength(1);
  expect(button(value)).toBeDefined();
});

test.each([
  ["설정이 빠졌어도", ["BATCH_QD_FAMILY"], "setup", /수집 설정이 필요합니다/g],
  ["닫혀 있어도", "closed", "closed", /열려 있지 않습니다/g],
] as const)("보고 있는 환경이 %s 수집 요청이 통째로 실패하면 이유를 보인다", async (_, missing, reason, told) => {
  const value = props(5, { env: "qd", missing: typeof missing === "string" ? missing : [...missing], ready: true });
  await show(value);
  answers({ error: "changed" });
  await button(value)!.props.onClick!();
  expect(text(draw(value))).toContain("그사이 AWS 연결이 바뀌어 수집하지 않았습니다.");
  // 이 환경만의 결과는 할 일로 이미 보이므로 또 알리지 않는다.
  answers(of({ error: reason }, "qd"));
  await button(value)!.props.onClick!();
  expect(text(draw(value)).match(told)).toHaveLength(1);
});

test("자동 수집을 여러 환경이 건너뛰었으면 가장 이른 때에 다시 묻고 알리지 않는다", async () => {
  await show(props(5));
  answers({ envs: [{ env: "qa", result: { skipped: "recent", retryIn: 600 } }, { env: "live", result: { skipped: "running", retryIn: 60 } }] });
  await vi.advanceTimersByTimeAsync(5 * MINUTE + 1);
  await show(props(5));
  expect(text(draw(props(5)))).not.toMatch(/다른 사람|방금 수집해서/);
  expect(sent).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(62_000);
  expect(sent).toHaveBeenCalledTimes(2);
});

test("계정이 달라 멈춘 환경은 그렇게 알린다", () => {
  const value = props(5, { env: "live", state: "mismatch", ready: true, failures: [{ env: "live", error: "account" }] });
  expect(text(draw(value))).toContain("이 환경에 정한 AWS 계정이 아니어서 수집하지 않았습니다.");
});

test("AWS에 연결되지 않았어도 틀린 설정은 이름을 보인다", () => {
  const value = props(5, { env: "live", state: "mismatch", missing: ["BATCH_LIVE_ACCOUNT (12자리 숫자가 아님)"], ready: false });
  expect(text(draw(value))).toContain("BATCH_LIVE_ACCOUNT (12자리 숫자가 아님)");
  expect(button(value)).toBeUndefined();
});

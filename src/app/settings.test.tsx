import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AIS } from "@/lib/ai-models";
import { OpenSettings, Settings } from "./settings";

// `collect.test.tsx`처럼 상태를 배열에 두고 컴포넌트를 함수로 부른다. effect는 의존 값이 바뀔 때만 돌린다.
type Effect = { run: () => void; deps: unknown[]; fresh: boolean };
const { slots, refresh, store } = vi.hoisted(() => ({
  slots: { values: [] as unknown[], next: 0, effects: [] as Effect[], nextEffect: 0 },
  refresh: vi.fn(),
  store: { section: null as string | null, open: (section: string) => void (store.section = section), close: () => void (store.section = null) },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/settings-store", () => ({ useSettingsStore: (pick: (state: typeof store) => unknown) => pick(store) }));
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
      return [slots.values[at], (value: unknown) => void (slots.values[at] = typeof value === "function" ? value(slots.values[at]) : value)];
    },
    useRef: (current: unknown) => slots.values[slot({ current })],
    useEffect: (run: Effect["run"], deps: unknown[]) => {
      const at = slots.nextEffect++;
      const old = slots.effects[at];
      slots.effects[at] = { run, deps, fresh: !old || old.fresh || deps.some((value, i) => value !== old.deps[i]) };
    },
    useEffectEvent: (callback: unknown) => callback,
    startTransition: (update: () => void) => update(),
  };
});

type Any = ReactElement<Record<string, unknown> & { children?: ReactNode; onClick?: () => void }>;
const elements = (node: ReactNode): Any[] => Children.toArray(node).flatMap((child) => (isValidElement(child) ? [child as Any, ...elements((child as Any).props.children)] : []));
const text = (node: ReactNode): string => Children.toArray(node).map((child) => (isValidElement(child) ? text((child as Any).props.children) : String(child))).join(" ").replace(/\s+/g, " ");

type Props = Parameters<typeof Settings>[0];
const OPUS = { ai: "claude", model: "opus", effort: "medium" } as const;
let props: Props;
const dialog = { open: false, showModal: vi.fn(() => void (dialog.open = true)), querySelectorAll: () => [password] };
const password = { value: "" };
const opener = { focus: vi.fn() };
/** 다시 그리고 effect를 돌린다. */
function draw(): Any {
  Object.assign(slots, { next: 0, nextEffect: 0 });
  const node = Settings(props) as Any;
  for (const one of elements(node)) {
    const ref = one.props.ref as { current: unknown } | undefined;
    if (ref) ref.current = one.type === "dialog" ? dialog : opener;
  }
  for (const effect of slots.effects.filter(({ fresh }) => fresh)) {
    effect.fresh = false;
    effect.run();
  }
  return node;
}
const buttons = () => elements(draw()).filter(({ type }) => type === "button");
const button = (label: string) => buttons().find(({ props }) => text(props.children).trim().startsWith(label) || props["aria-label"] === label) ?? expect.fail(`${label} 버튼이 없음`);
const press = (label: string) => button(label).props.onClick!();
const slider = () => elements(draw()).find(({ props }) => props.type === "range");
const shown = () => text(draw());

let states: Record<string, string>;
/** 서버에 저장된 값. 다른 탭이 바꾸는 것은 이 값을 고쳐 흉내 낸다. */
let server: { choice: object | null; auto: boolean };
/** 다음 저장들의 결과. 저장하고 답을 못 받은 것은 `lost`. */
let results: ("failed" | "lost")[];
const sent = vi.fn<(url: string, init: { body: string }) => Promise<Response>>();
const bodies = (action: string) => sent.mock.calls.map(([, { body }]) => JSON.parse(body)).filter((body) => body.action === action);
let windowOf: Record<string, () => void>;
const start = (choice: object | null, auto: boolean, blocked: Props["ai"]["blocked"] = null) => {
  props.ai = { choice: choice as Props["ai"]["choice"], auto, blocked };
  server = { choice, auto };
};
const flip = () => (elements(draw()).find(({ props }) => props.role === "switch")!.props.onClick as () => void)();
const isOn = () => elements(draw()).find(({ props }) => props.role === "switch")!.props["aria-checked"];
const slide = (value: string) => (slider()!.props.onChange as (event: object) => void)({ currentTarget: { value } });
const settle = () => vi.waitFor(() => expect(shown()).not.toContain("확인 중"));

beforeEach(() => {
  Object.assign(slots, { values: [], effects: [] });
  Object.assign(store, { section: null });
  Object.assign(dialog, { open: false });
  for (const mock of [refresh, dialog.showModal, opener.focus]) mock.mockClear();
  props = { ai: { choice: null, auto: true, blocked: "nochoice" }, repo: null, team: null, code: true, envProblem: null, envs: [{ name: "QD", missing: [] }, { name: "라이브", missing: ["BATCH_LIVE_CLUSTER"] }, { name: "코드 저장소", missing: [], note: "정하지 않음" }], version: "1.2.3" };
  states = { claude: "ok", gpt: "install", gemini: "login", grok: "unknown" };
  server = { choice: null, auto: true };
  results = [];
  sent.mockReset().mockImplementation(async (_, { body }) => {
    const { action, ai, choice, depth, auto } = JSON.parse(body);
    if (action === "ai-check") return Response.json({ state: states[ai] });
    if (action === "ai-save") {
      const result = results.shift();
      if (result === "failed") return Response.json({ error: "failed" });
      const now = server.choice as typeof depth;
      if (depth && (now?.ai !== depth.ai || now?.model !== depth.model)) return Response.json({ error: "changed" });
      server = { choice: depth ?? choice ?? server.choice, auto: auto ?? server.auto };
      if (result === "lost") throw new TypeError("끊김");
    }
    return Response.json({ ...server, blocked: null });
  });
  windowOf = {};
  vi.stubGlobal("window", { addEventListener: (name: string, run: () => void) => void (windowOf[name] = run), removeEventListener() {} });
  vi.stubGlobal("fetch", sent);
});
afterEach(() => vi.unstubAllGlobals());

test("열기 전에는 AI 프로그램을 확인하지 않고, 열면 뒤에서 모두 확인한다", async () => {
  draw();
  expect([sent.mock.calls.length, dialog.showModal.mock.calls.length]).toEqual([0, 0]);
  press("설정");
  draw();
  expect(dialog.showModal).toHaveBeenCalledTimes(1);
  expect(shown()).toContain("확인 중");
  await settle();
  expect(bodies("ai-check").map(({ ai, again }) => [ai, again])).toEqual(AIS.map(({ id }) => [id, false]));
  expect(shown()).toMatch(/Claude 사용 가능.*GPT 설치 필요.*Gemini 로그인 필요.*Grok 확인 못 함/);
  // 화면을 다시 그려도 또 열거나 묻지 않는다.
  draw();
  expect([dialog.showModal.mock.calls.length, bodies("ai-check").length]).toEqual([1, 4]);
});

test("Esc나 닫기로 닫으면 적던 토큰을 지우고 초점이 설정 버튼으로 돌아온다", () => {
  press("설정");
  password.value = "sample-token";
  const closing = elements(draw()).find(({ type }) => type === "dialog")!;
  (closing.props.onClose as () => void)();
  expect([store.section, password.value, opener.focus.mock.calls.length]).toEqual([null, "", 1]);
});

test("모델을 고르면 바로 저장하고 화면을 새로 받는다", async () => {
  press("설정");
  await settle();
  expect(shown()).toContain("아직 고르지 않음");
  expect(slider()).toBeUndefined();
  press("Claude Opus");
  await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(bodies("ai-save")).toEqual([{ action: "ai-save", choice: { ai: "claude", model: "opus", effort: "low" } }]);
  expect(button("Claude Opus").props["aria-pressed"]).toBe(true);
  expect(slider()!.props).toMatchObject({ value: 0, max: 2, "aria-valuetext": "낮음" });
});

test("깊이와 자동 분석은 바꾼 것만 바로 저장하고, 연달아 바꾸면 고른 순서대로 저장한다", async () => {
  start(OPUS, true);
  press("설정");
  await settle();
  let open = () => {};
  const first = new Promise<void>((done) => (open = done));
  const real = sent.getMockImplementation()!;
  sent.mockImplementationOnce(async (...args) => (await first, real(...args)));
  slide("2");
  expect(slider()!.props.value).toBe(2);
  slide("0");
  flip();
  // 앞의 저장이 끝나기 전에는 고른 값을 그대로 보인다.
  expect([slider()!.props.value, isOn()]).toEqual([0, false]);
  open();
  await vi.waitFor(() => expect(bodies("ai-save")).toHaveLength(3));
  expect(bodies("ai-save")).toEqual([{ action: "ai-save", depth: { ...OPUS, effort: "high" } }, { action: "ai-save", depth: { ...OPUS, effort: "low" } }, { action: "ai-save", auto: false }]);
});

test("앞의 저장이 실패하고 뒤의 저장이 되면, 화면은 저장된 값을 보인다", async () => {
  start(OPUS, false);
  states.gpt = "ok";
  press("설정");
  await settle();
  results = ["failed"];
  press("GPT");
  press("GPT-6 Luna");
  flip();
  await vi.waitFor(() => expect(shown()).toContain("저장하지 못했습니다"));
  await vi.waitFor(() => expect(server).toEqual({ choice: OPUS, auto: true }));
  await vi.waitFor(() => expect(shown()).toMatch(/AI 모델 Claude Opus/));
  expect(isOn()).toBe(true);
});

test("다른 탭에서 바꾼 것은 되돌리지 않고, 저장한 뒤에는 그 값을 보인다", async () => {
  start(OPUS, false);
  states.gpt = "ok";
  press("설정");
  await settle();
  const LUNA = { ai: "gpt", model: "gpt-6-luna", effort: "low" };
  server = { choice: LUNA, auto: false };
  flip();
  await vi.waitFor(() => expect(server).toEqual({ choice: LUNA, auto: true }));
  await vi.waitFor(() => expect(shown()).toMatch(/AI 모델 GPT-6 Luna/));
  server = { choice: OPUS, auto: false };
  press("GPT");
  slide("2"); // 이 탭은 아직 GPT를 보고 있다.
  await vi.waitFor(() => expect(shown()).toContain("그사이 모델이 바뀌어"));
  await vi.waitFor(() => expect(shown()).toMatch(/AI 모델 Claude Opus/));
  expect([server, isOn()]).toEqual([{ choice: OPUS, auto: false }, false]);
});

test("답을 받지 못했으면 서버에서 다시 읽고, 그것도 안 되면 모른다고 한다", async () => {
  start(OPUS, true);
  press("설정");
  await settle();
  results = ["lost"];
  flip();
  await vi.waitFor(() => expect(shown()).toContain("답을 받지 못해 저장된 값을 다시 읽었습니다"));
  expect(isOn()).toBe(false);
  sent.mockRejectedValue(new TypeError("끊김"));
  flip();
  await vi.waitFor(() => expect(shown()).toContain("저장됐는지 알 수 없습니다"));
  expect(isOn()).toBe(false); // 마지막으로 확인한 값
});

test("열어 둔 채 다른 탭에 다녀오면 저장된 값을 다시 읽는다", async () => {
  start(OPUS, true);
  press("설정");
  draw();
  await settle();
  server = { choice: OPUS, auto: false };
  windowOf.focus();
  await vi.waitFor(() => expect(isOn()).toBe(false));
});

test("Grok을 볼 때만 느리고 한도가 적다는 것과 약관을 알린다", async () => {
  const notice = "한 번 분석하는 데 1~2분 걸리고 무료 한도가 적습니다. Cursor 계정으로 로그인했다면 자동 실행이 약관에 어긋날 수 있습니다.";
  press("설정");
  await settle();
  expect(shown()).not.toContain(notice);
  press("Grok");
  expect(shown()).toContain(notice);
});

test("다른 모델로 바꾸면 깊이를 잇고, 조절되지 않는 모델에는 막대가 없다", async () => {
  start(OPUS, true);
  states.grok = "ok";
  press("설정");
  await settle();
  press("Claude Haiku");
  press("Grok");
  expect(slider()).toBeUndefined();
  press("Grok 4.7");
  expect(slider()).toBeUndefined();
  await vi.waitFor(() => expect(bodies("ai-save").map(({ choice }) => choice)).toEqual([{ ...OPUS, model: "haiku" }, { ai: "grok", model: "grok-4.7", effort: null }]));
});

test("저장하지 못하면 이유를 말하고 전의 값으로 되돌린다", async () => {
  start(OPUS, true);
  press("설정");
  await settle();
  results = ["failed"];
  press("Claude Haiku");
  await vi.waitFor(() => expect(shown()).toContain("저장하지 못했습니다"));
  expect(button("Claude Opus").props["aria-pressed"]).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
});

test.each([
  ["GPT", "이 PC에 Codex를 설치한 뒤 다시 확인하세요."],
  ["Gemini", "이 PC에서 Antigravity에 구독 계정으로 로그인한 뒤 다시 확인하세요. API 키로 로그인한 것은 쓰지 않습니다."],
])("%s: 쓸 수 없으면 할 일을 알리고 모델을 고르지 못한다", async (name, todo) => {
  press("설정");
  await settle();
  press(name);
  expect(shown()).toContain(todo);
  expect(buttons().some(({ props }) => /Astra|Neon/.test(text(props.children)))).toBe(false);
});

test("다시 확인은 보고 있는 회사만 묻고, 막힌 것이 풀렸는지 화면을 새로 받는다", async () => {
  start(OPUS, true, "limit");
  press("설정");
  await settle();
  expect(shown()).toContain("한도가 찼습니다");
  refresh.mockClear();
  press("다시 확인");
  expect(button("확인 중").props.disabled).toBe(true);
  await settle();
  expect(bodies("ai-check").at(-1)).toEqual({ action: "ai-check", ai: "claude", again: true });
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("무엇을 보내는지와 구독 한도를 쓴다는 것을 늘 보인다", () => {
  press("설정");
  expect(shown()).toContain("가린 로그와 관련 코드 일부를 고른 회사에 보냅니다. 학습에 쓰는지는 그 AI 계정의 설정을 따릅니다.");
  expect(shown()).toContain("배치가 실패하면 고른 AI가 원인을 미리 찾아 둡니다. 내 AI 구독 한도를 씁니다.");
  expect(shown()).not.toContain("준비 중");
});

test("코드 저장소를 볼 때만 그 저장소를 읽을 수 있는지 확인하고, 이유를 넘긴다", async () => {
  props.team = "team-app";
  const problem = () => elements(draw()).find(({ props }) => "team" in props)!.props.problem;
  press("설정");
  draw();
  expect(bodies("repo-check")).toEqual([]);
  const real = sent.getMockImplementation()!;
  sent.mockImplementation(async (...all) => (all[1].body.includes("repo-check") ? Response.json({ error: "notfound" }) : real(...all)));
  press("코드 저장소");
  await vi.waitFor(() => expect(problem()).toBe("notfound"));
  expect(bodies("repo-check")).toHaveLength(1);
  // 끄면 묻지 않는다.
  props.code = false;
  draw();
  await new Promise((done) => setTimeout(done, 20));
  expect(bodies("repo-check")).toHaveLength(1);
});

test("배치 설정은 빠진 항목의 이름만, 정보는 버전만 보인다", () => {
  press("설정");
  press("배치 설정");
  expect(shown()).toMatch(/QD 준비됨.*라이브 빠진 항목 BATCH_LIVE_CLUSTER 코드 저장소 정하지 않음/);
  props.envProblem = "unread";
  expect(shown()).toContain("배치 설정을 읽지 못했습니다");
  props.envProblem = "sql";
  expect(shown()).toContain("supabase/migrations/20261231060000_env.sql");
  expect(shown()).not.toMatch(/준비됨|빠진 항목/); // 비어 있는 것과 다르다.
  press("정보");
  expect(shown()).toContain("1.2.3");
  expect(shown()).not.toContain("업데이트");
});

test("분석이 막힌 자리의 버튼으로 AI 모델을 연다", () => {
  store.section = null;
  const first = OpenSettings({ blocked: "nochoice" }) as Any;
  expect(text(first)).toContain("AI를 골라 주세요");
  first.props.onClick!();
  expect(store.section).toBe("ai");
  expect(text(OpenSettings({ blocked: "login" }))).toContain("AI 설정 열기");
});

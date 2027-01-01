import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Connected, RepoForm } from "./repo-form";

// `aws-login.test.tsx`처럼 상태를 배열에 두고 컴포넌트를 함수로 부른다.
const { slots, refresh } = vi.hoisted(() => ({ slots: { values: [] as unknown[], next: 0 }, refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const slot = slots.next++;
    if (slots.values.length <= slot) slots.values.push(initial);
    return [slots.values[slot], (value: unknown) => void (slots.values[slot] = value)];
  },
  useTransition: () => [false, (run: () => void) => run()],
}));

type Any = ReactElement<{ children?: ReactNode; type?: string; role?: string; disabled?: boolean; onClick?: (event?: object) => unknown; onSubmit?: (event: object) => void }>;
const elements = (node: ReactNode): Any[] =>
  Children.toArray(node).flatMap((child) => (isValidElement(child) ? [child as Any, ...elements((child as Any).props.children)] : []));
const text = (node: ReactNode): string =>
  Children.toArray(node).map((child) => (isValidElement(child) ? text((child as Any).props.children) : String(child))).join("");
let more: { team: string | null; code: boolean; problem?: "notfound" | "aws" };
function draw(repo: Connected) {
  slots.next = 0;
  return RepoForm({ repo, ...more });
}
const press = (repo: Connected, label: string) => elements(draw(repo)).find(({ type, props }) => type === "button" && text(props.children) === label)!.props.onClick!();
/** 칸을 채워 보낸다. 보낸 뒤의 칸을 돌려준다. */
async function submit(repo: Connected, ...values: string[]) {
  const inputs = elements(draw(repo)).filter(({ type }) => type === "input").map(({ props }, i) => ({ type: props.type, value: values[i] ?? "" }));
  const form = { querySelectorAll: () => inputs, querySelector: () => inputs.find(({ type }) => type === "password") ?? null };
  elements(draw(repo)).find(({ type }) => type === "form")!.props.onSubmit!({ preventDefault() {}, currentTarget: form });
  await vi.waitFor(() => expect(slots.values.at(-1)).toBe(false));
  return inputs;
}

const sent = vi.fn<(url: string, init: { body: string }) => Promise<Response>>();
const bodies = () => sent.mock.calls.map(([, { body }]) => JSON.parse(body));
beforeEach(() => {
  slots.values = [];
  more = { team: null, code: true };
  refresh.mockReset();
  sent.mockReset().mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", sent);
});
afterEach(() => vi.unstubAllGlobals());
const REPO = { id: "x", kind: "codecommit", name: "sample-app" } as const;

const status = (repo: Connected) => text(elements(draw(repo)).find(({ props }) => props.role === "status"));
test("무엇을 참조하는지 보이고, 연결한 것이 있을 때만 끊을 수 있다", () => {
  expect(status(null)).toBe("연결한 저장소가 없습니다.");
  expect(text(draw(null))).not.toContain("연결 끊기");
  slots.values = [];
  expect(status(REPO)).toBe("참조 중: CodeCommit · sample-app");
  expect(text(draw(REPO))).toContain("연결 끊기");
});

test("CodeCommit은 토큰을 묻지 않고, GitHub를 고르면 토큰을 받아 보낸 뒤 화면에서 지운다", async () => {
  expect(text(draw(null))).not.toContain("토큰");
  await submit(null, "sample-app");
  press(null, "GitHub");
  const inputs = await submit(null, "sample-org/app", "sample-token");
  expect(bodies()).toEqual([
    { action: "repo", kind: "codecommit", address: "sample-app", token: "" },
    { action: "repo", kind: "github", address: "sample-org/app", token: "sample-token" },
  ]);
  expect(inputs[1].value).toBe("");
  expect(refresh).toHaveBeenCalledTimes(2);
});

test("거절되면 이유를 보이고 그대로 두며, 끊을 때는 화면에서 본 연결을 알린다", async () => {
  sent.mockImplementation(async () => Response.json({ error: "denied" }));
  await submit(REPO, "other");
  expect(text(draw(REPO))).toContain("이 저장소의 코드를 읽을 권한이 없습니다.");
  expect(refresh).not.toHaveBeenCalled();
  sent.mockImplementation(async () => Response.json({ ok: true }));
  await press(REPO, "연결 끊기");
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(bodies().at(-1)).toEqual({ action: "repo-off", id: "x" });
});

test.each([
  ["연결", null, "저장소 연결 중"],
  ["다른 저장소로 바꾸기", REPO, "저장소 연결 중"],
  ["끊기", REPO, "저장소 연결 끊는 중"],
] as const)("%s: 답이 올 때까지 하는 중이라고 보이고 다시 누를 수 없다", async (name, repo, label) => {
  const locked = () => elements(draw(repo)).filter(({ type }) => type === "button" || type === "input").every(({ props }) => props.disabled);
  const before = status(repo);
  expect(locked()).toBe(false);
  let answer: (response: Response) => void = () => {};
  sent.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const done = name === "끊기" ? press(repo, "연결 끊기") : submit(repo, "sample-app");
  expect([status(repo), locked()]).toEqual([label, true]);
  answer(Response.json({ error: "denied" }));
  await done;
  expect([status(repo), locked()]).toEqual([before, false]);
});

const toggle = (repo: Connected) => elements(draw(repo)).find(({ props }) => props.role === "switch")!;
test("팀 설정의 저장소를 저절로 참조하고, 다른 저장소를 연결하는 폼은 접어 둔다", () => {
  more.team = "team-app";
  const form = () => elements(draw(null)).find(({ type }) => type === "details")!;
  expect(status(null)).toBe("참조 중: CodeCommit · team-app (팀 설정)");
  expect([text(form()).startsWith("다른 저장소 쓰기"), (form().props as { open?: boolean }).open]).toEqual([true, false]);
  // 이 PC에서 연결한 것을 먼저 쓴다.
  slots.values = [];
  expect(status(REPO)).toBe("참조 중: CodeCommit · sample-app");
  more.team = null;
  slots.values = [];
  expect((form().props as { open?: boolean }).open).toBe(true);
});

test("코드 보기를 끄고 켜는 스위치는 누르면 저장하고 화면을 새로 받는다. 끄면 참조한다고 하지 않는다", async () => {
  expect((toggle(REPO).props as Record<string, unknown>)["aria-checked"]).toBe(true);
  toggle(REPO).props.onClick!();
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(bodies()).toEqual([{ action: "repo-code", id: "x", on: false }]);
  more = { team: "team-app", code: false };
  expect(status(REPO)).toBe("코드를 보지 않습니다. 로그만 AI에 보냅니다.");
  toggle(REPO).props.onClick!();
  await vi.waitFor(() => expect(bodies().at(-1)).toMatchObject({ on: true }));
});

test("보는 저장소를 읽지 못하면 이유를 보이고, 코드 보기를 껐으면 보이지 않는다", () => {
  more = { team: "team-app", code: true, problem: "notfound" };
  expect(text(draw(null))).toMatch(/지금은 로그만 보고 분석합니다\. 팀 설정\(CODE_REPO\)의 저장소를 찾지 못했습니다.*ARN으로/);
  expect(text(draw(REPO))).not.toContain("ARN으로");
  more.code = false;
  expect(text(draw(null))).not.toContain("찾지 못했습니다");
});

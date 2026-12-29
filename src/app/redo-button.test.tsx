import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Busy } from "./busy";
import { RedoButton } from "./runs/[task]/redo-button";

// `repo-form.test.tsx`처럼 상태를 배열에 두고 컴포넌트를 함수로 부른다.
const { slots, refresh } = vi.hoisted(() => ({ slots: { values: [] as unknown[], next: 0 }, refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const slot = slots.next++;
    if (slots.values.length <= slot) slots.values.push(initial);
    return [slots.values[slot], (value: unknown) => void (slots.values[slot] = value)];
  },
  useRef: (current: unknown) => {
    const slot = slots.next++;
    if (slots.values.length <= slot) slots.values.push({ current });
    return slots.values[slot];
  },
  useTransition: () => [false, (run: () => void) => run()],
}));

type Any = ReactElement<{ children?: ReactNode; disabled?: boolean; onClick?: () => Promise<void> }>;
const elements = (node: ReactNode): Any[] =>
  Children.toArray(node).flatMap((child) => (isValidElement(child) ? [child as Any, ...elements((child as Any).props.children)] : []));
const text = (node: ReactNode): string =>
  Children.toArray(node).map((child) => (isValidElement(child) ? text((child as Any).props.children) : String(child))).join("");
const draw = (props: Partial<Parameters<typeof RedoButton>[0]> = {}) => ((slots.next = 0), RedoButton({ task: "t1", env: "live", done: true, running: false, ...props }));
const button = (node: ReactNode) => elements(node).find(({ type }) => type === "button")!;

const sent = vi.fn<(url: string, init: { body: string }) => Promise<Response>>();
beforeEach(() => {
  slots.values = [];
  refresh.mockReset();
  sent.mockReset().mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", sent);
});
afterEach(() => vi.unstubAllGlobals());

test("누르면 그 실행만 다시 받고 화면을 새로 받는다", async () => {
  expect(text(button(draw()))).toBe("AI 결과 다시 받기");
  expect(text(button(draw({ done: false })))).toBe("AI로 분석하기");
  const pressed = button(draw()).props.onClick!();
  expect([button(draw()).props.disabled, text(button(draw()))]).toEqual([true, "다시 받는 중"]);
  await pressed;
  expect(JSON.parse(sent.mock.calls[0][1].body)).toEqual({ action: "redo", task: "t1", env: "live" });
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("화면이 바뀌기 전에 두 번 눌러도 한 번만 묻는다", async () => {
  const { onClick } = button(draw()).props;
  await Promise.all([onClick!(), onClick!()]);
  expect(sent).toHaveBeenCalledTimes(1);
  await onClick!(); // 끝났으면 다시 누를 수 있다.
  expect(sent).toHaveBeenCalledTimes(2);
});

test("이미 하는 중이면 누를 수 없다", () => {
  expect(elements(draw({ running: true })).some(({ type }) => type === Busy)).toBe(true);
  expect(elements(draw()).some(({ type }) => type === Busy)).toBe(false);
  expect([button(draw({ running: true })).props.disabled, text(button(draw({ running: true })))]).toEqual([true, "다시 받는 중"]);
});

test.each([
  [{ skipped: "limit", retryIn: 130 }, "3분 뒤에 다시 누르세요", 0],
  [{ skipped: "running" }, "이미 분석하는 중", 1],
  [{ skipped: "missing" }, "분석할 수 없는 실행", 0],
  [{ error: "busy" }, "다른 실행을 분석하는 중", 0],
  [{ error: "aws" }, "AWS에 연결", 0],
  [{ error: "sql" }, "SQL Editor에서", 0],
  [{ error: "toString" }, "시작하지 못했습니다", 0],
])("시작하지 못하면 이유를 말한다: %j", async (answer, expected, refreshed) => {
  sent.mockImplementation(async () => Response.json(answer));
  await button(draw()).props.onClick!();
  expect(text(draw())).toContain(expected);
  expect(button(draw()).props.disabled).toBe(false);
  expect(refresh).toHaveBeenCalledTimes(refreshed);
});

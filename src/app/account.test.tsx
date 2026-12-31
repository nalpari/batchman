import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { Account } from "./account";

// `repo-form.test.tsx`처럼 상태를 배열에 두고 컴포넌트를 함수로 부른다.
const { slots } = vi.hoisted(() => ({ slots: { values: [] as unknown[], next: 0 } }));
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
    useRef: (current: unknown) => slots.values[slot({ current })],
  };
});

type Any = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const elements = (node: ReactNode): Any[] => Children.toArray(node).flatMap((child) => (isValidElement(child) ? [child as Any, ...elements((child as Any).props.children)] : []));
const text = (node: ReactNode): string => Children.toArray(node).map((child) => (isValidElement(child) ? text((child as Any).props.children) : String(child))).join(" ");
const draw = () => ((slots.next = 0), Account({ name: "홍길동", email: "user@example.com" }) as Any);
const button = () => elements(draw()).find(({ props }) => props["aria-controls"])!;
const opened = () => button().props["aria-expanded"];
const act = (name: string, event: object = {}) => (draw().props[name] as (event: object) => void)(event);
const click = () => (button().props.onClick as () => void)();
const inside = { currentTarget: { contains: (target: unknown) => target === "안" } };

beforeEach(() => void (slots.values = []));

test("처음에는 닫혀 있고, 열면 이름과 이메일, 로그아웃이 보인다", () => {
  expect([opened(), text(draw())]).toEqual([false, expect.not.stringContaining("user@example.com")]);
  click();
  expect(opened()).toBe(true);
  expect(text(draw())).toMatch(/홍길동.*user@example\.com.*로그아웃/);
  expect(elements(draw()).find(({ type }) => type === "form")!.props).toMatchObject({ action: "/auth/signout", method: "post" });
  click();
  expect(opened()).toBe(false);
});

test("마우스를 올리면 열리고 떠나면 닫힌다. 손가락으로 누른 것은 올린 것으로 보지 않는다", () => {
  act("onPointerEnter", { pointerType: "touch" });
  expect(opened()).toBe(false);
  act("onPointerEnter", { pointerType: "mouse" });
  expect(opened()).toBe(true);
  act("onPointerLeave", { ...inside });
  expect(opened()).toBe(false);
});

test("올려서 열린 것을 누르면 닫히지 않고 붙어 있으며, 다시 누르면 닫힌다", () => {
  act("onPointerEnter", { pointerType: "mouse" });
  click();
  act("onPointerLeave", { ...inside });
  expect(opened()).toBe(true);
  click();
  expect(opened()).toBe(false);
});

test("Esc로 닫으면 초점이 버튼으로 돌아온다", () => {
  const focus = vi.fn();
  draw();
  click();
  const ref = slots.values.find((value) => value && typeof value === "object" && "current" in value) as { current: unknown };
  ref.current = { focus };
  act("onKeyDown", { key: "a" });
  expect(opened()).toBe(true);
  act("onKeyDown", { key: "Escape" });
  expect([opened(), focus.mock.calls.length]).toEqual([false, 1]);
});

test("초점이 밖으로 나가면 닫고, 안에서 옮겨 다니면 그대로 둔다", () => {
  click();
  act("onBlur", { ...inside, relatedTarget: "안" });
  expect(opened()).toBe(true);
  act("onBlur", { ...inside, relatedTarget: null });
  expect(opened()).toBe(false);
});

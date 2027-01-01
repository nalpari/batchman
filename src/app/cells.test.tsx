import type { ReactElement } from "react";
import { expect, test, vi } from "vitest";
import { Cells } from "./cells";

const { set } = vi.hoisted(() => ({ set: vi.fn() }));
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useState: (value: unknown) => [value, set] }));

test("너비가 없을 때 들어온 포인터는 무시하고, 있으면 그 자리의 칸을 고른다", () => {
  const cells = [1, 2, 3, 4].map((n) => ({ state: "empty" as const, text: `${n}` })) as unknown as Parameters<typeof Cells>[0]["cells"];
  const { onPointerMove } = (Cells({ name: "aJob", cells }) as ReactElement<{ onPointerMove: (event: object) => void }>).props;
  const point = (width: number) => onPointerMove({ clientX: 60, currentTarget: { getBoundingClientRect: () => ({ left: 0, width }) } });
  point(0);
  expect(set).not.toHaveBeenCalled();
  point(100);
  expect(set.mock.calls).toEqual([[2], [true]]);
});

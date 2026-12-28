import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Busy } from "./busy";

test("점은 화면 낭독기가 읽지 않고, 움직임을 줄이면 세 개로 멈춰 있다", () => {
  expect(renderToStaticMarkup(<Busy>로그인 중</Busy>)).toMatch(/^<span>로그인 중<span class="[^"]+" aria-hidden="true">\.\.\.<\/span><\/span>$/);
  const [css, globals] = ["busy.module.css", "globals.css"].map((name) => readFileSync(new URL(name, import.meta.url), "utf8"));
  // 점을 가리는 것은 움직임 안에만 있고, 그 움직임은 globals.css가 끈다.
  expect(css.replace(/@keyframes[^]*/, "")).not.toContain("clip-path");
  expect(globals).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*[^}]*animation: none !important/);
});

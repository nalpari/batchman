import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readAi, writeAi } from "./ai-choice";
import { AIS, choose, modelName } from "./ai-models";

let home: string;
const file = () => join(home, ".batchman", "ai.json");
const put = (text: string) => (mkdirSync(join(home, ".batchman"), { recursive: true }), writeFileSync(file(), text));
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "batchman-ai-choice-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
});
afterEach(() => rmSync(home, { recursive: true }));

const opus = { ai: "claude", model: "opus", effort: "medium" } as const;
const grok = { ai: "grok", model: "grok-4.7", effort: null } as const;

test("처음에는 고르지 않았고 자동 분석은 켜져 있다", () => {
  expect(readAi()).toEqual({ choice: null, auto: true });
});

test("고른 값을 이 PC에 적고 그대로 읽는다", () => {
  for (const value of [{ choice: opus, auto: false }, { choice: grok, auto: true }, { choice: null, auto: false }]) {
    expect(writeAi(value)).toBe(true);
    expect(readAi()).toEqual(value);
  }
  expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ choice: null, auto: false });
});

test.each([
  ["깨진 파일", "{", true],
  ["객체가 아님", "null", true],
  ["배열", "[]", true],
  ["모르는 회사", JSON.stringify({ choice: { ...opus, ai: "other" }, auto: true }), true],
  ["객체에 원래 있는 이름", JSON.stringify({ choice: { ...opus, ai: "constructor" }, auto: true }), true],
  ["목록에서 없어진 모델이면 자동 분석 여부는 남긴다", JSON.stringify({ choice: { ...opus, model: "opus-1" }, auto: false }), false],
  ["다른 회사의 모델", JSON.stringify({ choice: { ...opus, ai: "gpt" }, auto: true }), true],
  ["모르는 깊이", JSON.stringify({ choice: { ...opus, effort: "max" }, auto: true }), true],
  ["조절되는데 깊이가 없음", JSON.stringify({ choice: { ...opus, effort: null }, auto: true }), true],
  ["예전 목록의 Grok 모델", JSON.stringify({ choice: { ...grok, model: "grok-build" }, auto: true }), true],
  ["조절되지 않는데 깊이가 있음", JSON.stringify({ choice: { ...grok, effort: "low" }, auto: true }), true],
  ["자동 분석 값이 글", JSON.stringify({ choice: opus, auto: "false" }), true],
  ["자동 분석 값이 없음", JSON.stringify({ choice: opus }), true],
])("%s: 고르지 않은 것으로 본다", (_, text, auto) => {
  put(text);
  expect(readAi()).toEqual({ choice: null, auto });
});

test.each([null, "x", {}, { choice: opus }, { choice: opus, auto: "true" }, { choice: { ...opus, model: "--dangerous" }, auto: true }])(
  "목록에 없는 값이면 쓰지 않는다: %j",
  (value) => {
    writeAi({ choice: opus, auto: true });
    expect(writeAi(value)).toBe(false);
    expect(readAi()).toEqual({ choice: opus, auto: true });
  },
);

test("목록에 없는 이름은 적지 않는다", () => {
  expect(writeAi({ choice: { ...opus, extra: "x" }, auto: true, more: 1 })).toBe(true);
  expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ choice: opus, auto: true });
});

test("처음 고르면 낮은 깊이로, 조절되지 않으면 깊이 없이, 같은 깊이가 있으면 이어서 고른다", () => {
  expect(choose("grok", "grok-4.7", "high")).toEqual(grok);
  expect(choose("claude", "opus")).toEqual({ ai: "claude", model: "opus", effort: "low" });
  expect(choose("gpt", "gpt-6-luna", "high").effort).toBe("high");
});

test("남기는 이름에는 회사와 모델이 함께 들어간다", () => {
  for (const { id, name, models } of AIS) for (const model of models) expect(modelName({ ai: id, model: model.id, effort: null })).toContain(name);
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { findProgram, runProgram } from "./ai-run";

/** 띄운 실행 파일의 경로. 실제로 띄운다. */
const spawned = vi.hoisted(() => [] as string[]);
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawn: (...all: Parameters<typeof real.spawn>) => (spawned.push(all[0]), real.spawn(...all)) };
});

let folder: string;
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), "batchman-ai-run-"))));
afterEach(() => rmSync(folder, { recursive: true, maxRetries: 10, retryDelay: 100 }));

const never = new AbortController().signal;
type Options = Parameters<typeof runProgram>[3];
/** Node로 짧은 프로그램을 돌린다. */
const run = (code: string, { args = [], input = "", ...more }: Partial<Options> & { args?: string[]; input?: string } = {}) => {
  const file = join(folder, "program.cjs");
  writeFileSync(file, code);
  return runProgram(process.execPath, [file, ...args], input, { cwd: folder, env: { SystemRoot: process.env.SystemRoot ?? "" }, signal: never, timeout: 10_000, ...more });
};
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
/** 자식을 하나 더 띄우고, 둘 다 끝나지 않는 프로그램. 자식의 번호를 파일에 적는다. */
const ENDLESS = `
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
require("node:fs").writeFileSync("pid", String(child.pid));
setInterval(() => {}, 1000);`;
const childPid = () => vi.waitFor(() => Number(readFileSync(join(folder, "pid"), "utf8")) || expect.fail(), 5_000);

test("셸을 거치지 않고 인자를 그대로 넘기며, 글은 표준 입력으로만 넣는다", async () => {
  const args = ["a b", '"q"', "%PATH%", "$(x)", "& echo hi", ""];
  const input = "가린 로그\n".repeat(5_000);
  const { code, stdout, stderr } = await run(
    `let text = ""; process.stdin.setEncoding("utf8").on("data", (d) => (text += d)).on("end", () => { process.stderr.write("err"); process.stdout.write(JSON.stringify({ args: process.argv.slice(2), text, cwd: process.cwd() })); process.exitCode = 3; });`,
    { args, input },
  );
  expect([code, stderr]).toEqual([3, "err"]);
  expect(JSON.parse(stdout)).toEqual({ args, text: input, cwd: folder });
});

test("넘긴 환경 변수만 보인다", async () => {
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "sample");
  const { stdout } = await run(`process.stdout.write(JSON.stringify(process.env))`, { env: { SystemRoot: process.env.SystemRoot ?? "", ONLY: "1" } });
  expect(stdout).toContain('"ONLY":"1"');
  expect(stdout).not.toContain("AWS_SECRET_ACCESS_KEY");
});

test("한 글자가 두 조각으로 나뉘어 와도 깨지지 않는다", async () => {
  const { stdout } = await run(`const b = Buffer.from("가"); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 100);`);
  expect(stdout).toBe("가");
});

test("취소하면 자식의 자식까지 끝낸 뒤에 알린다", async () => {
  const cancel = new AbortController();
  const running = run(ENDLESS, { signal: cancel.signal });
  const failed = expect(running).rejects.toMatchObject({ name: "AbortError" });
  const pid = await childPid();
  expect(alive(pid)).toBe(true);
  cancel.abort();
  await failed;
  await vi.waitFor(() => expect(alive(pid)).toBe(false), 5_000);
}, 20_000);

test("시간이 다 되면 자식의 자식까지 끝낸다", async () => {
  const failed = expect(run(ENDLESS, { timeout: 1_500 })).rejects.toMatchObject({ name: "TimeoutError" });
  const pid = await childPid();
  await failed;
  await vi.waitFor(() => expect(alive(pid)).toBe(false), 5_000);
}, 20_000);

test("이미 멈췄으면 띄우지 않는다", async () => {
  await expect(run(`require("node:fs").writeFileSync("ran", "")`, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  expect(existsSync(join(folder, "ran"))).toBe(false);
});

test.each(["stdout", "stderr"])("%s이 1MB를 넘으면 끝낸다", async (stream) => {
  await expect(run(`setInterval(() => process.${stream}.write("x".repeat(100_000)), 1)`)).rejects.toMatchObject({ name: "OutputTooLarge" });
});

test("한글처럼 여러 바이트인 글도 바이트로 세어 1MB를 넘으면 끝낸다", async () => {
  await expect(run(`process.stdout.write("가".repeat(400_000))`)).rejects.toMatchObject({ name: "OutputTooLarge" });
});

test.runIf(process.platform === "win32")("넘친 뒤에 출력이 더 와도 끝내는 명령은 한 번만 띄운다", async () => {
  spawned.length = 0;
  await expect(run(`setInterval(() => process.stdout.write("x".repeat(1_000_000)), 0)`)).rejects.toMatchObject({ name: "OutputTooLarge" });
  expect(spawned.filter((file) => file.endsWith("taskkill.exe"))).toHaveLength(1);
});

test("줄바꿈 없이 끝난 마지막 줄도 보여 준다", async () => {
  const seen: string[] = [];
  await run(`process.stdout.write("하나\\n둘")`, { watch: (line) => void seen.push(line) });
  expect(seen).toEqual(["하나", "둘"]);
});

test("없는 프로그램이면 던진다", async () => {
  await expect(runProgram(join(folder, "none.exe"), [], "x", { cwd: folder, env: {}, signal: never, timeout: 1_000 })).rejects.toMatchObject({ code: "ENOENT" });
});

test("글을 읽지 않고 끝나도 결과를 돌려준다", async () => {
  expect((await run(`process.exit(7)`, { input: "x".repeat(1_000_000) })).code).toBe(7);
});

test("PATH와 정해진 설치 위치에서 실행 파일을 찾고, 셸이 필요한 파일은 쓰지 않는다", () => {
  const windows = process.platform === "win32";
  const [first, second, npm] = ["first", "second", "npm"].map((name) => join(folder, name));
  for (const one of [first, second, npm]) mkdirSync(one);
  const name = windows ? "sample.exe" : "sample";
  writeFileSync(join(first, "sample.cmd"), "");
  writeFileSync(join(second, name), "", { mode: 0o755 });
  vi.stubEnv("PATH", ["", first, `"${second}"`, npm].join(delimiter));
  expect(findProgram("sample", [])).toBe(join(second, name));
  expect(findProgram("none", [join(folder, "x"), join(second, name)])).toBe(join(second, name));
  expect(findProgram("none", [])).toBeNull();
  // 상대 경로는 앱을 켠 폴더에 따라 다른 파일이 된다.
  const near = relative(process.cwd(), second);
  vi.stubEnv("PATH", near);
  expect(findProgram("sample", [join(near, name)])).toBeNull();
  vi.stubEnv("PATH", ["", first, `"${second}"`, npm].join(delimiter));
  // npm으로 설치하면 PATH의 폴더 아래에 실제 실행 파일이 있다.
  mkdirSync(join(npm, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(npm, "node_modules", "pkg", "real.exe"), "");
  if (windows) expect(findProgram("other", [], ["node_modules/pkg/real.exe"])).toBe(join(npm, "node_modules", "pkg", "real.exe"));
});

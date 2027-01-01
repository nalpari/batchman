import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

const WINDOWS = process.platform === "win32";
/** 프로그램이 내보내는 글의 최대 크기. 넘으면 끝낸다. */
const MAX_OUTPUT = 1024 * 1024;
/** 프로그램이 끝난 뒤 남은 출력을 기다리는 시간. 남은 자식이 출력을 붙잡고 있을 수 있다. */
const DRAIN = 2_000;

/** 자식의 자식까지 끝내는 명령. macOS와 Linux에서는 따로 묶어 띄운 그룹을 끝낸다. */
const treeKill = (pid: number): [string, string[]] => [join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"]];
function killTree(pid: number, now = false) {
  if (WINDOWS) {
    if (now) spawnSync(...treeKill(pid), { stdio: "ignore", windowsHide: true });
    else spawn(...treeKill(pid), { stdio: "ignore", windowsHide: true }).once("error", () => {});
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {} // 이미 끝났다.
}

type Options = {
  cwd: string;
  /** 넘긴 것만 프로그램에 보인다. */
  env: Record<string, string>;
  signal: AbortSignal;
  timeout: number;
  /** 내보낸 줄을 보기만 한다. 도중에 멈춰도 그때까지의 줄을 알아야 할 때 쓴다. */
  watch?: (line: string) => void;
};

/**
 * 프로그램을 셸 없이 한 번 실행한다. 글은 표준 입력으로만 넣는다. 인자는 다른 프로세스가 볼 수 있다.
 * 멈추거나, 시간이 다 되거나, 출력이 너무 크면 자식의 자식까지 끝낸 뒤에 던진다.
 */
export function runProgram(file: string, args: string[], input: string, { cwd, env, signal, timeout, watch }: Options) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const child = spawn(file, args, { cwd, env: env as NodeJS.ProcessEnv, shell: false, windowsHide: true, detached: !WINDOWS });
    const out = { stdout: "", stderr: "" };
    let failure: unknown;
    let size = 0;
    let line = "";
    const kill = (now = false) => void (child.pid !== undefined && killTree(child.pid, now));
    // 끝내는 명령은 한 번만 띄운다. 끝날 때까지 출력이 더 온다.
    const stop = (reason: unknown) => {
      if (failure) return;
      failure = reason;
      kill();
    };
    const abort = () => stop(signal.reason);
    const timer = setTimeout(() => stop(new DOMException("", "TimeoutError")), timeout);
    // 앱이 꺼지면 함께 끝낸다. 강제로 꺼질 때는 이 코드가 돌지 않는다.
    const quit = () => kill(true);
    signal.addEventListener("abort", abort, { once: true });
    process.once("exit", quit);

    let drain: ReturnType<typeof setTimeout>;
    const finish = (error: unknown, code: number | null = null) => {
      for (const one of [timer, drain]) clearTimeout(one);
      signal.removeEventListener("abort", abort);
      process.off("exit", quit);
      if (error) reject(error);
      else resolve({ code, ...out });
    };

    for (const name of ["stdout", "stderr"] as const) {
      child[name].setEncoding("utf8");
      child[name].on("data", (text: string) => {
        size += Buffer.byteLength(text);
        if (size > MAX_OUTPUT) return stop(Object.assign(new Error(), { name: "OutputTooLarge" }));
        out[name] += text;
        if (name === "stderr" || !watch) return;
        const lines = (line + text).split("\n");
        line = lines.pop()!;
        for (const one of lines) watch(one);
      });
    }
    child.stdin.on("error", () => {}); // 글을 다 읽지 않고 끝난 것. 결과는 종료 코드로 안다.
    child.stdin.end(input);
    child.once("error", (error) => finish(failure ?? error));
    child.once("exit", () => {
      drain = setTimeout(() => (child.stdout.destroy(), child.stderr.destroy()), DRAIN);
    });
    child.once("close", (code) => {
      if (line) watch?.(line); // 줄바꿈 없이 끝났다.
      finish(failure, code);
    });
  });
}

const isProgram = (path: string) => {
  try {
    if (!WINDOWS) accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * 설치된 프로그램의 경로. 없으면 null. PATH를 먼저 보고 `places`(정해진 설치 위치)를 본다. 앱을 켠 폴더에 따라 달라지는 상대 경로는 보지 않는다.
 * Windows에서 npm이 만드는 `.cmd`는 셸이 있어야 돌아 쓰지 않는다. 대신 그 폴더 아래의 `packaged`에서 실제 `.exe`를 찾는다.
 */
export function findProgram(name: string, places: string[], packaged: string[] = []) {
  const folders = (process.env.PATH ?? "").split(delimiter).map((one) => one.replace(/^"(.*)"$/, "$1")).filter(isAbsolute);
  const found = folders.flatMap((folder) => (WINDOWS ? [`${name}.exe`, ...packaged] : [name]).map((one) => join(folder, one)));
  return [...found, ...places.filter(isAbsolute)].find(isProgram) ?? null;
}

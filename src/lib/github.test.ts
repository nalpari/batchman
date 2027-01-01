import { afterEach, expect, test, vi } from "vitest";
import { openGithub } from "./github";

const REF = "c".repeat(40);
const PATH = "com/sample/OrderService.java";
const entry = (module: string) => ({ path: `${module}/src/main/java/${PATH}`, type: "blob", mode: "100644", sha: "a".repeat(40), size: 10 });
const never = new AbortController().signal;
afterEach(() => void vi.unstubAllGlobals());

test("파일 목록이 잘려 왔으면 다른 모듈의 같은 이름 파일을 고르지 않는다", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ truncated: true, tree: [entry("module-a")] }));
  await expect(openGithub("sample-org/app", null).find(REF, PATH, never)).rejects.toMatchObject({ reason: "failed" });
});

test.each([
  ["깨진 본문", () => new Response('{"tree": [')],
  ["목록이 없는 답", () => Response.json({ message: "x" })],
])("%s을 빈 목록으로 기억하지 않고, 다음에 다시 받는다", async (_, broken) => {
  const replies = [broken, () => Response.json({ truncated: false, tree: [entry("module-a")] })];
  vi.stubGlobal("fetch", async () => replies.shift()!());
  const repo = openGithub("sample-org/app", null);
  await expect(repo.find(REF, PATH, never)).rejects.toMatchObject({ reason: "failed" });
  expect(await repo.find(REF, PATH, never)).toBe(`module-a/src/main/java/${PATH}`);
});

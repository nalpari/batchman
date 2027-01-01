import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { varsOf } from "@/lib/env-vars";
import { ENVS } from "@/lib/envs";
import { EnvSwitch } from "./env-switch";
import { EnvName, freezeAround } from "./env-name";
import { Failures } from "./failures";

const { link } = vi.hoisted(() => ({ link: { pending: false } }));
vi.mock("next/link", async (original) => ({ ...(await original<typeof import("next/link")>()), useLinkStatus: () => link }));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));

const [QD, QA, LIVE] = ENVS;
const html = (env: (typeof ENVS)[number], written: Record<string, string> | null = {}) => renderToStaticMarkup(<EnvSwitch env={env} vars={written ? varsOf(written) : undefined} />);

test("설정한 환경은 누를 수 있고, 설정하지 않은 환경은 누를 수 없다고 알린다", () => {
  const shown = html(QA, { BATCH_QD_CLUSTER: "c" });
  expect(shown).toMatch(/<a[^>]*href="\/\?env=qd"[^>]*><span>QD<\/span><\/a>/);
  expect(shown).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/"[^>]*><span>QA<\/span><\/a>|<a[^>]*href="\/"[^>]*aria-current="page"[^>]*><span>QA<\/span><\/a>/);
  expect(shown).not.toContain("env=live");
  expect(shown).toMatch(/aria-disabled="true"[^>]*>라이브.*설정 안 됨/);
});

test("QA는 기본 화면이라 설정이 없어도 돌아갈 수 있고, 보고 있는 환경도 그대로 보인다", () => {
  const shown = html(LIVE);
  expect(shown).toContain('href="/"');
  expect(shown).toMatch(/env=live/);
  expect(shown).toMatch(/aria-disabled="true"[^>]*>QD/);
});

test("배치 설정을 읽지 못했으면 설정하지 않았다고 하지 않는다", () => {
  const shown = html(QA, null);
  expect(shown).toMatch(/env=qd.*env=live/);
  expect(shown).not.toContain("설정 안 됨");
});

test("실패 목록의 링크에 환경을 담는다", () => {
  const odd = { items: [{ id: "a b?#", name: "aJob", stoppedAt: new Date(0), analysis: { state: "waiting" as const } }], more: false, unread: false };
  expect(renderToStaticMarkup(<Failures env={QD} failures={odd} />)).toContain('href="/runs/a%20b%3F%23?env=qd"');
  const failures = { items: [{ id: "t1", name: "aJob", stoppedAt: new Date(0), analysis: { state: "waiting" as const } }], more: false, unread: false };
  expect(renderToStaticMarkup(<Failures env={QD} failures={failures} />)).toContain('href="/runs/t1?env=qd"');
  expect(renderToStaticMarkup(<Failures env={QA} failures={failures} />)).toContain('href="/runs/t1"');
});

test("누른 환경은 화면이 바뀌기 전부터 표시하고 불러오는 중이라고 알린다", () => {
  expect(renderToStaticMarkup(<EnvName name="라이브" />)).toBe("<span>라이브</span>");
  link.pending = true;
  vi.stubGlobal("document", { querySelector: () => ({}) });
  const shown = renderToStaticMarkup(<EnvName name="라이브" />);
  link.pending = false;
  vi.unstubAllGlobals();
  expect(shown).toMatch(/^<span class="[^"]+">라이브<\/span><p role="status"[^>]*>.*라이브 기록을 불러오는 중/);
});

test("전환하는 동안 전의 환경에 딸린 머리글은 닿지 못하게 하고, 전환 버튼은 계속 누를 수 있다", () => {
  const part = () => ({ inert: false });
  const [brand, nav, repo, aws] = [part(), part(), part(), part()];
  const parts = [brand, nav, repo, aws];
  const link = { closest: (tag: string) => (tag === "nav" ? Object.assign(nav, { parentElement: { children: parts } }) : null) } as unknown as Element;
  const inert = () => parts.map((one) => one.inert);
  const thaw = freezeAround(link);
  expect(inert()).toEqual([true, false, true, true]);
  // 연달아 누르면 새 전환이 막은 뒤에 앞의 전환이 풀 수 있다. 모두 끝나야 풀린다.
  const last = freezeAround(link);
  thaw();
  expect(inert()).toEqual([true, false, true, true]);
  last();
  expect(inert()).toEqual([false, false, false, false]);
});

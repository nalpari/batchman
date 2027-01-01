import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AwsLogin } from "./aws-login";

// 브라우저 없이 화면을 눌러 본다. 상태를 배열에 두고 컴포넌트를 함수로 부른다.
const { slots, refresh } = vi.hoisted(() => ({
  slots: { values: [] as unknown[], next: 0, effect: () => {} },
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const slot = slots.next++;
    if (slots.values.length <= slot) slots.values.push(initial);
    return [slots.values[slot], (value: unknown) => void (slots.values[slot] = value)];
  },
  useEffect: (effect: () => void) => void (slots.effect = effect),
  useTransition: () => [false, (run: () => void) => run()],
}));

type Props = Parameters<typeof AwsLogin>[0];
type Any = ReactElement<{
  children?: ReactNode;
  disabled?: boolean;
  onClick?: (event?: object) => unknown;
  "aria-disabled"?: boolean;
  onSubmit?: (event: object) => void;
}>;
const elements = (node: ReactNode): Any[] =>
  Children.toArray(node).flatMap((child) =>
    isValidElement(child) ? [child as Any, ...elements((child as Any).props.children)] : [],
  );
const text = (node: ReactNode): string =>
  Children.toArray(node)
    .map((child) => (isValidElement(child) ? text((child as Any).props.children) : String(child)))
    .join("");

function draw(props: Props) {
  slots.next = 0;
  return AwsLogin(props);
}
const press = (props: Props, label: string) =>
  elements(draw(props)).find((element) => element.type === "button" && text(element) === label)!.props.onClick!();

const KEY: Props = { env: "qa", state: "failed", method: "key", name: "****ABCD", id: "k", pending: false };
const SSO: Props = { env: "qa", state: "connected", method: "sso", name: "sample-sso", id: "s", pending: false };
const sent = vi.fn<(url: string, init: { body: string; signal: AbortSignal }) => Promise<Response>>(async () => Response.json({ ok: true }));
beforeEach(() => {
  Object.assign(slots, { values: [], next: 0 });
  vi.clearAllMocks();
  vi.stubGlobal("fetch", sent);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 머리글의 글과, 눌러도 접거나 펴지지 않는지. 키보드로 눌러도 click이 온다. */
function toggle(props: Props) {
  const summary = elements(draw(props)).find(({ type }) => type === "summary")!;
  const preventDefault = vi.fn();
  summary.props.onClick!({ preventDefault });
  const inert = preventDefault.mock.calls.length > 0;
  expect(summary.props["aria-disabled"]).toBe(inert);
  return { label: text(summary).trim().replace(/\s+/g, " "), inert };
}

const NONE: Props = { env: "qa", state: "disconnected", method: null, name: null, pending: false };
const controls = () => elements(draw(NONE)).filter((element) => ["button", "input", "select"].includes(element.type as string));
const submit = (values: object) =>
  elements(draw(NONE)).find((element) => element.type === "form")!.props.onSubmit!({ preventDefault() {}, currentTarget: values });

test.each([
  ["SSO", { querySelector: () => ({ value: "sample-a" }) }],
  ["Key", { querySelectorAll: () => [{ value: "a" }, { value: "b" }], reset() {} }],
])("%s 로그인을 누르면 답이 올 때까지 로그인 중으로 보이고 아무것도 누를 수 없다", async (method, form) => {
  if (method === "SSO") sent.mockResolvedValueOnce(Response.json({ choose: ["sample-a", "sample-b"] }));
  await press(NONE, `${method} 로그인`);
  expect(controls().some((control) => control.props.disabled)).toBe(false);

  sent.mockReturnValueOnce(new Promise(() => {}));
  submit(form);
  expect(controls().map((control) => text(control))).toContain("로그인 중");
  expect(toggle(NONE)).toEqual({ label: "AWS 로그인 중", inert: true });
  expect(controls().length).toBeGreaterThan(2);
  expect(controls().every((control) => control.props.disabled)).toBe(true);
});

test("맞는 프로필이 하나면 고르는 화면 없이 바로 로그인하고, 그동안 다른 방법을 고를 수 없다", () => {
  sent.mockReturnValueOnce(new Promise(() => {}));
  void press(NONE, "SSO 로그인");
  expect(JSON.parse(sent.mock.calls[0][1].body)).toEqual({ action: "sso", env: "qa" });
  expect(toggle(NONE)).toEqual({ label: "AWS 로그인 중", inert: true });
  expect(controls().map((control) => [text(control), control.props.disabled])).toEqual([
    ["SSO 로그인", true],
    ["Key 로그인", true],
  ]);
});

test("맞는 프로필이 여러 개면 고르게 하고, 고른 것과 보고 있는 환경을 보낸다", async () => {
  sent.mockResolvedValueOnce(Response.json({ choose: ["sample-a", "sample-b"] }));
  await press(NONE, "SSO 로그인");
  expect(elements(draw(NONE)).filter(({ type }) => type === "option").map((one) => text(one))).toEqual(["sample-a", "sample-b"]);
  sent.mockResolvedValueOnce(Response.json({ pending: true }));
  submit({ querySelector: () => ({ value: "sample-b" }) });
  await vi.waitFor(() => expect(text(draw(NONE))).toContain("브라우저에 뜬 AWS 창에서"));
  expect(JSON.parse(sent.mock.calls[1][1].body)).toEqual({ action: "sso", env: "qa", profile: "sample-b" });
});

const OTHER = "다른 프로필로 로그인";
test("기억한 프로필이 통하지 않으면 다른 프로필을 고르게 하고, 고른 것을 보낸다", async () => {
  const rejected: Props = { ...SSO, state: "disconnected", profiles: "many" };
  sent.mockResolvedValueOnce(Response.json({ choose: ["sample-b", "sample-sso"] }));
  await press(rejected, OTHER);
  expect(JSON.parse(sent.mock.calls[0][1].body)).toEqual({ action: "sso", env: "qa", other: true });
  expect(elements(draw(rejected)).filter(({ type }) => type === "option").map((one) => text(one))).toEqual(["sample-b", "sample-sso"]);
  sent.mockResolvedValueOnce(Response.json({ pending: true }));
  submit({ querySelector: () => ({ value: "sample-b" }) });
  await vi.waitFor(() => expect(text(draw(rejected))).toContain("브라우저에 뜬 AWS 창에서"));
  expect(JSON.parse(sent.mock.calls[1][1].body)).toEqual({ action: "sso", env: "qa", profile: "sample-b" });
});

test.each([
  ["AWS가 거절함", true, { ...SSO, state: "disconnected", profiles: "many" }],
  ["확인 실패", true, { ...SSO, state: "failed", profiles: "many" }],
  ["다른 계정", true, { ...SSO, state: "mismatch", profiles: "many" }],
  ["프로필이 하나뿐", false, { ...SSO, state: "disconnected" }],
  ["고른 적 없음", false, { ...NONE, profiles: "many" }],
  ["Key로 로그인", false, KEY],
  ["연결됨", false, { ...SSO, profiles: "many" }],
] as [string, boolean, Props][])("다른 프로필로 로그인하는 버튼: %s → %s", (_, shown, props) => {
  expect(text(draw(props)).includes(OTHER)).toBe(shown);
});

test("맞는 프로필이 없으면 필요한 것을 알리고, Key 로그인은 그대로 된다", async () => {
  sent.mockResolvedValueOnce(Response.json({ error: "no-profile" }));
  await press({ ...NONE, profiles: "none" }, "SSO 로그인");
  const shown = text(draw({ ...NONE, profiles: "none" }));
  expect(shown).toContain("이 환경의 AWS 계정에 맞는 SSO 프로필이 이 PC에 없습니다.");
  expect(shown).toContain("aws configure sso");
  press({ ...NONE, profiles: "none" }, "Key 로그인");
  expect(text(draw(NONE))).toContain("Secret Access Key");
});

test("SSO 창에서 마치기를 기다리는 동안 머리글에 로그인 중으로 보인다", () => {
  const waiting = { ...NONE, pending: true };
  // 오래 걸릴 수 있어 접었다가 다시 펼쳐 그만둘 수 있다.
  expect(toggle(waiting)).toEqual({ label: "AWS 로그인 중 보기", inert: false });
  expect(text(draw(waiting))).toContain("그만두기");
  sent.mockReturnValueOnce(new Promise(() => {}));
  void press(waiting, "그만두기");
  expect(toggle(waiting).inert).toBe(true);
});

test("연결을 끊는 동안에는 끊는 중이라고 보이고 접거나 펼 수 없다", () => {
  expect(toggle(SSO).inert).toBe(false);
  sent.mockReturnValueOnce(new Promise(() => {}));
  void press(SSO, "연결 끊기");
  expect(toggle(SSO)).toEqual({ label: "AWS 연결 끊는 중", inert: true });
});

test("저장한 키 지우기는 한 번 확인한 뒤에만 보낸다", async () => {
  press(KEY, "저장한 키 지우기");
  expect(sent).not.toHaveBeenCalled();
  expect(text(draw(KEY))).toContain("저장한 키를 지울까요? (Key · ****ABCD)");

  press(KEY, "취소");
  expect(text(draw(KEY))).toContain("Key 로그인");
  expect(sent).not.toHaveBeenCalled();

  press(KEY, "저장한 키 지우기");
  await press(KEY, "키 지우기");
  expect(JSON.parse(sent.mock.calls[0][1].body)).toEqual({ action: "disconnect", env: "qa", method: "key", name: "****ABCD", id: "k" });
});

test("그사이 바뀌어 끊지 않았으면 화면을 새로 받고, 지금 연결로 다시 확인받는다", async () => {
  sent.mockResolvedValueOnce(Response.json({ error: "changed" }));
  await press(SSO, "연결 끊기");
  expect(JSON.parse(sent.mock.calls[0][1].body)).toEqual({ action: "disconnect", env: "qa", method: "sso", name: "sample-sso", id: "s" });
  expect(refresh).toHaveBeenCalledOnce();

  const updated = text(draw({ ...KEY, state: "connected" }));
  expect(updated).toContain("그사이 연결이 바뀌어 끊지 않았습니다");
  expect(updated).toContain("AWS 연결을 끊을까요? (Key · ****ABCD)");
});

test.each([
  ["연결됨", { ...SSO, keyLeft: true }],
  ["끊은 뒤", { ...NONE, id: "n", keyLeft: true }],
  ["다른 Key로 연결됨", { ...KEY, state: "connected", keyLeft: true }],
] as [string, Props][])("남았을 수 있는 키를 알리고, 한 번 확인한 뒤 지운다: %s", async (_, props) => {
  expect(text(draw({ ...props, keyLeft: undefined }))).not.toContain("남은 키 지우기");
  expect(text(draw(props))).toContain("전에 저장한 키가 이 PC에 남아 있을 수 있습니다.");
  sent.mockResolvedValueOnce(Response.json({ tag: "t", last4: "OLD1" }));
  await press(props, "남은 키 지우기");
  expect(JSON.parse(sent.mock.calls[0][1].body)).toEqual({ action: "left", env: "qa" });
  expect(text(draw(props))).toContain("전에 저장한 키를 지울까요? (****OLD1)");
  press(props, "취소");
  expect(sent).toHaveBeenCalledOnce();
  sent.mockResolvedValueOnce(Response.json({ tag: "t2" }));
  await press(props, "남은 키 지우기");
  await press(props, "키 지우기");
  const { method, name, id } = props;
  expect(JSON.parse(sent.mock.calls[2][1].body)).toEqual({ action: "forget", env: "qa", method, name, id, tag: "t2" });
});

/** 실제 fetch로 이 PC의 서버에 묻는다. 제한 시간은 짧게 줄인다. */
async function against(answer: RequestListener, run: () => Promise<void>) {
  vi.unstubAllGlobals();
  const real = globalThis.fetch;
  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => real(site + url, init));
  const { timeout } = AbortSignal;
  const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout.call(AbortSignal, 200));
  try {
    await run();
    expect(limit).toHaveBeenCalledWith(30_000);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
const LOST = "batchman이 답하지 않습니다.";

test.each([
  ["답이 없음", () => {}],
  ["본문이 끝나지 않음", (_, response) => void response.writeHead(200).write('{"ok":')],
] as [string, RequestListener][])("서버가 답하지 않으면 로그인 중을 풀고 알린다: %s", async (_, answer) => {
  press(NONE, "Key 로그인");
  await against(answer, async () => {
    submit({ querySelectorAll: () => [{ value: "a" }, { value: "b" }], reset() {} });
    expect(text(draw(NONE))).toContain("로그인 중");
    await vi.waitFor(() => expect(text(draw(NONE))).toContain(LOST), 2_000);
    expect(text(draw(NONE))).not.toContain("로그인 중");
    expect(controls().some((control) => control.props.disabled)).toBe(false);
  });
});

test("SSO를 기다릴 때는 답이 오는 한 계속 묻고, 답이 끊기면 알린다", async () => {
  const waiting = { ...NONE, pending: true };
  let asked = 0;
  await against(
    (_, response) => void (++asked < 3 && response.end('{"pending":true}')),
    async () => {
      draw(waiting);
      slots.effect();
      // 제한 시간(200ms)보다 오래 기다려도 답이 오면 그대로다.
      await vi.waitFor(() => expect(asked).toBe(2), 5_000);
      expect(text(draw(waiting))).toContain("AWS 로그인 중");
      await vi.waitFor(() => expect(text(draw(waiting))).toContain(LOST), 5_000);
      expect(text(draw(waiting))).not.toContain("AWS 로그인 중");
    },
  );
}, 15_000);

test("로그인과 연결 끊기가 이 환경의 AWS 계정에만 적용된다고 알린다", () => {
  const connected = text(draw({ ...KEY, state: "connected" }));
  expect(connected).toContain("이 환경의 AWS 계정만 끊고, 다른 계정의 로그인은 그대로 둡니다.");
  expect(text(draw(SSO))).toContain("이 환경의 AWS 계정만 끊고, 다른 계정의 로그인은 그대로 둡니다.");
  press(NONE, "Key 로그인");
  const form = text(draw(NONE));
  expect(form).toContain("이 환경의 AWS 계정에 쓸 키를 넣으세요.");
  expect(form).toContain("계정마다 따로 저장해, 다른 계정의 로그인은 그대로입니다.");
});

test("Key 로그인에는 보고 있는 환경을 싣는다", async () => {
  press(NONE, "Key 로그인");
  submit({ querySelectorAll: () => [{ value: "a" }, { value: "b" }], reset() {} });
  await vi.waitFor(() => expect(sent).toHaveBeenCalled());
  expect(JSON.parse(sent.mock.calls[0][1].body)).toEqual({ action: "key", accessKeyId: "a", secretAccessKey: "b", env: "qa" });
});

test("SSO로 로그인한 계정이 다르면 알리되 계정 번호는 적지 않는다", () => {
  const shown = text(draw({ ...SSO, state: "mismatch" }));
  expect(shown).toContain("다른 AWS 계정");
  expect(shown).not.toMatch(/\d{6}/);
});

test.each([
  ["unread", "failed", "배치 설정을 읽지 못해"],
  ["sql", "failed", "supabase/migrations/20261231060000_env.sql"],
  ["account", "disconnected", "BATCH_QA_ACCOUNT"],
] as const)("배치 설정 때문에 묻지 못했으면(%s) 이유를 알리고 버튼을 두지 않는다", (setup, state, expected) => {
  const shown = text(draw({ ...NONE, state, setup }));
  expect(shown).toContain(expected);
  expect(shown).not.toMatch(/SSO 로그인|Key 로그인/);
});

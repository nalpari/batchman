import { createServer, request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { incoming } = vi.hoisted(() => ({ incoming: { headers: new Headers() } }));
vi.mock("next/headers", () => ({ headers: async () => incoming.headers }));

const from = (remoteAddress: string | undefined, headers = {}) =>
  ({ socket: { remoteAddress }, headers: { host: "localhost:3000", ...headers } }) as unknown as IncomingMessage;

beforeEach(() => {
  vi.resetModules();
  delete globalThis.batchmanLocalToken;
});
afterEach(() => vi.unstubAllEnvs());

test.each([
  ["127.0.0.1", {}, true],
  ["::1", {}, true],
  ["::ffff:127.0.0.1", {}, true],
  ["192.168.0.10", {}, false],
  ["::ffff:192.168.0.10", {}, false],
  ["10.127.0.1", {}, false],
  [undefined, {}, false],
  // 같은 PC의 프록시나 터널이 바깥 요청을 넘겨준 경우
  ["127.0.0.1", { "x-forwarded-for": "203.0.113.5" }, false],
  ["127.0.0.1", { "x-forwarded-for": "127.0.0.1" }, false],
  ["::1", { forwarded: "for=203.0.113.5" }, false],
  ["::1", { via: "1.1 proxy" }, false],
  ["::1", { "x-real-ip": "203.0.113.5" }, false],
  ["127.0.0.1", { host: "127.0.0.1:3000" }, true],
  ["::1", { host: "[::1]:3000" }, true],
  ["127.0.0.1", { host: "localhost" }, true],
  // 자기 도메인을 이 PC의 주소로 돌려놓은 사이트(DNS rebinding)
  ["127.0.0.1", { host: "evil.example:3000" }, false],
  ["127.0.0.1", { host: "localhost.evil.example:3000" }, false],
  ["127.0.0.1", { host: "evil.example:3000@localhost" }, false],
  ["127.0.0.1", { host: undefined }, false],
])("접속한 주소가 %s, 헤더가 %j이면 이 PC의 요청인지: %s", async (address, headers, expected) => {
  const { isDirectFromThisPc } = await import("./local");
  expect(isDirectFromThisPc(from(address, headers))).toBe(expected);
});

/** 실제 HTTP 서버로 요청을 보내고, Next가 받게 될 헤더로 판정한다. */
async function ask(headers: Record<string, string> = {}) {
  const server = createServer((req, res) => {
    incoming.headers = new Headers(req.headers as Record<string, string>);
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  await new Promise<void>((done) =>
    request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", headers }, (res) => {
      res.resume().on("end", done);
    }).end(),
  );
  server.close();
  return (await import("./local")).isLocalRequest();
}

test("켜고 이 PC에서 접속했을 때만 허용한다", async () => {
  vi.stubEnv("BATCHMAN_LOCAL", "1");
  (await import("./local")).markLocalRequests();
  expect(await ask()).toBe(true);
  expect(await ask({ "x-forwarded-for": "127.0.0.1" })).toBe(false);
  expect(await ask({ host: "evil.example:3000" })).toBe(false);
});

test("개발 서버에서는 저절로 켜지고, 그래도 이 PC의 요청만 허용한다", async () => {
  vi.stubEnv("BATCHMAN_LOCAL", undefined);
  vi.stubEnv("NODE_ENV", "development");
  (await import("./local")).markLocalRequests();
  expect(await ask()).toBe(true);
  expect(await ask({ via: "1.1 proxy" })).toBe(false);
  expect(await ask({ host: "evil.example:3000" })).toBe(false);
});

test.each([undefined, "", "0", "false"])("배포용 실행에서 환경변수가 %j이면 꺼져 있다", async (value) => {
  vi.stubEnv("BATCHMAN_LOCAL", value);
  vi.stubEnv("NODE_ENV", "production");
  (await import("./local")).markLocalRequests();
  expect(await ask()).toBe(false);
});

test("표시 헤더를 흉내 내도 허용하지 않는다", async () => {
  vi.stubEnv("BATCHMAN_LOCAL", "1");
  const { LOCAL_HEADER, markLocalRequests } = await import("./local");
  // 요청을 표시하는 코드가 돌지 않았을 때
  for (const forged of ["1", "true", "undefined", ""]) {
    expect(await ask({ [LOCAL_HEADER]: forged })).toBe(false);
  }
  // 돌고 있지만 바깥에서 온 요청일 때
  markLocalRequests();
  expect(await ask({ [LOCAL_HEADER]: "1", via: "1.1 proxy" })).toBe(false);
});

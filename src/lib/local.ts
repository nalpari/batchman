import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";
import { headers } from "next/headers";

/**
 * 이 앱을 연 사람의 AWS 로그인을 쓰는 기능의 가드. 두 가지가 모두 맞아야 열린다.
 * 1. 개발 서버(`next dev`)이거나 `BATCHMAN_LOCAL=1`이다. 배포용 실행에서는 기본이 꺼짐이다.
 * 2. 요청이 이 PC에서 바로 왔다. `next dev`는 같은 네트워크의 다른 PC에서도 열린다.
 */

export const LOCAL_HEADER = "x-batchman-local";

declare global {
  // 계측 파일과 화면은 따로 묶이므로 모듈 변수로는 나눠 쓸 수 없다.
  var batchmanLocalToken: string | undefined;
}

/**
 * 접속한 소켓의 주소로 판단한다. 프록시나 터널을 거친 요청은 주소가 이 PC로 보여도 뺀다.
 * 다른 사이트가 자기 도메인을 이 PC의 주소로 돌려놓고(DNS rebinding) 부르지 못하게 주소창의 이름도 본다.
 */
export function isDirectFromThisPc({ socket, headers }: IncomingMessage) {
  const loopback = /^(::1$|(::ffff:)?127\.)/.test(socket.remoteAddress ?? "");
  const relayed = Object.keys(headers).some((name) =>
    /^(forwarded|via|x-real-ip|x-forwarded-.*)$/.test(name),
  );
  const named = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(headers.host ?? "");
  return loopback && !relayed && named;
}

/**
 * 서버가 요청을 받는 순간, Next보다 먼저 이 PC의 요청에 표시를 남긴다.
 * Next가 넘겨주는 `x-forwarded-for`는 클라이언트가 보낸 값을 그대로 쓰므로 믿을 수 없다.
 * 표시는 서버를 켤 때마다 새로 만드는 값이라 흉내 낼 수 없다.
 */
export function markLocalRequests() {
  if ((process.env.NODE_ENV !== "development" && process.env.BATCHMAN_LOCAL !== "1") || globalThis.batchmanLocalToken) return;
  const token = (globalThis.batchmanLocalToken = randomUUID());

  subscribe("http.server.request.start", (message) => {
    const { request } = message as { request: IncomingMessage };
    if (isDirectFromThisPc(request)) request.headers[LOCAL_HEADER] = token;
    else delete request.headers[LOCAL_HEADER];
  });
}

export async function isLocalRequest() {
  const token = globalThis.batchmanLocalToken;
  return Boolean(token) && (await headers()).get(LOCAL_HEADER) === token;
}

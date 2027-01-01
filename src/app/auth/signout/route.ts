import { leave } from "@/lib/auth";

export async function POST(request: Request) {
  // 다른 사이트나 다른 하위 도메인이 보낸 로그아웃은 받지 않는다.
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-site" || site === "cross-site") return new Response(null, { status: 403 });

  await leave();

  // redirect()는 307이라 /login에 POST를 다시 보낸다. GET으로 바꾸려고 303을 쓴다.
  return new Response(null, { status: 303, headers: { Location: "/login?state=signedout" } });
}

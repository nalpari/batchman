import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  // 세션 갱신이 실패해도 로그아웃은 쿠키를 지워야 하므로 핸들러까지 그대로 보낸다.
  if (request.nextUrl.pathname === "/auth/signout") return NextResponse.next();

  const { response, signedIn } = await updateSession(request);
  const { pathname, searchParams } = request.nextUrl;

  if (pathname === "/auth/callback") return response;
  if (signedIn !== (pathname === "/login")) return response;

  const url = request.nextUrl.clone();
  url.pathname = signedIn ? "/" : "/login";
  // Supabase는 돌아갈 주소를 알 수 없는 오류를 Site URL(`/?error=...`)로 보낸다.
  url.search = !signedIn && searchParams.has("error") ? "?state=cancelled" : "";

  // 303: POST로 온 요청도 GET으로 옮겨 간다.
  const redirect = NextResponse.redirect(url, 303);
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  for (const name of ["cache-control", "expires", "pragma"]) {
    const value = response.headers.get(name);
    if (value) redirect.headers.set(name, value);
  }
  return redirect;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\.(?:ico|svg|png|jpg|jpeg|gif|webp)$).*)"],
};

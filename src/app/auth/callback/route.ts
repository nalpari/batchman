import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { admit } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) redirect(await admit());
    console.error("로그인 코드 교환 실패", error.code ?? error.name);
  } else {
    // 로그인하지 않은 사람도 아무 글이나 붙여 열 수 있는 주소다. 코드 모양이 아니면 남기지 않는다.
    const reason = searchParams.get("error_code") ?? searchParams.get("error") ?? "";
    console.error("Google 로그인을 마치지 못함", /^[a-z_]{1,40}$/.test(reason) ? reason : "");
  }

  // 오류가 `#` 뒤로 오면 서버는 볼 수 없지만, 그때도 code가 없어 여기로 온다.
  redirect("/login?state=cancelled");
}

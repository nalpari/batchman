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
    console.error("로그인 코드 교환 실패", { code: error.code, message: error.message });
  } else {
    console.error("Google 로그인을 마치지 못함", {
      code: searchParams.get("error_code") ?? searchParams.get("error"),
      message: searchParams.get("error_description"),
    });
  }

  // 오류가 `#` 뒤로 오면 서버는 볼 수 없지만, 그때도 code가 없어 여기로 온다.
  redirect("/login?state=cancelled");
}

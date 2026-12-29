import { io } from "next/cache";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

export type AllowedUser = { email: string; name: string };

/** 로그인했고 `allowed_users`에 있는 활성 계정일 때만 돌려준다. 데이터를 읽기 직전에 부른다. 화면 하나를 만드는 동안에는 한 번만 묻는다. */
export const getAllowedUser = cache(async (): Promise<AllowedUser | null> => {
  // Supabase가 만료 시각을 볼 때 Date.now()를 읽는다. 사전 렌더링에서 실행되지 않게 한다.
  await io();
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const email = auth?.claims.email?.toLowerCase();
  if (!email) return null;

  const { data, error } = await supabase
    .from("allowed_users")
    .select("name")
    .eq("email", email)
    .eq("active", true)
    .maybeSingle();

  if (error) console.error("allowed_users 조회 실패", { code: error.code, message: error.message });
  if (!data) return null;

  return { email, name: data.name || auth?.claims.user_metadata?.full_name || email };
});

/**
 * 허용된 계정이면 `/`, 아니면 이 기기의 세션을 지우고 거절 화면의 주소를 돌려준다.
 * 쿠키를 지워야 하므로 Route Handler에서만 부른다.
 */
export async function admit() {
  if (await getAllowedUser()) return "/";

  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  return "/login?state=denied";
}

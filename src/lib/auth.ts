import { io } from "next/cache";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { forgetTeamEnv } from "./team-env";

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

  if (error) console.error("allowed_users 조회 실패", error.code);
  if (!data) {
    if (!error) forgetTeamEnv(email); // 허용이 풀렸다.
    return null;
  }

  return { email, name: data.name || auth?.claims.user_metadata?.full_name || email };
});

/** 이 기기의 세션을 지우고, 그 사람이 읽어 둔 배치 설정을 버린다. 쿠키를 지워야 하므로 Route Handler에서만 부른다. */
export async function leave() {
  const { auth } = await createClient();
  // 누구인지 확인하지 못해도 로그아웃은 한다.
  const { data } = await auth.getClaims().catch(() => ({ data: null }));
  await auth.signOut({ scope: "local" });
  const email = data?.claims.email?.toLowerCase();
  if (email) forgetTeamEnv(email);
}

/**
 * 허용된 계정이면 `/`, 아니면 이 기기의 세션을 지우고 거절 화면의 주소를 돌려준다.
 * 쿠키를 지워야 하므로 Route Handler에서만 부른다.
 */
export async function admit() {
  if (await getAllowedUser()) return "/";

  await leave();
  return "/login?state=denied";
}

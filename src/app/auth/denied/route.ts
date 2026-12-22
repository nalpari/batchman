import { redirect } from "next/navigation";
import { admit } from "@/lib/auth";

// 서버 컴포넌트는 쿠키를 지울 수 없어서, 허용이 풀린 사람을 여기로 보내 세션을 지운다.
export async function GET() {
  redirect(await admit());
}

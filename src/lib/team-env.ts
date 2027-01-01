import { createClient } from "@/lib/supabase/server";
import { getAllowedUser } from "./auth";
import { type Vars, varsOf } from "./env-vars";

/** `sql`은 표가 없는 것, `unread`는 읽지 못한 것이다. 둘 다 빈 설정과 다르다. `left`는 읽은 사람이 로그아웃하거나 거절되면 끝난다. */
export type TeamEnv = { vars: Vars; left: AbortSignal } | { error: "sql" | "unread" };
type Read = { vars: Vars } | { error: "sql" | "unread" };

/** 읽은 설정을 다시 쓰는 시간. */
const RECENT = 30_000;
const TIMEOUT = 8_000;
declare global {
  // 화면과 API가 따로 묶여도 로그아웃하면 함께 버려야 한다. 이메일로 나눠 다른 사람의 것을 쓰지 않는다.
  var batchmanTeamEnv: Map<string, { at: number; job?: Promise<Read>; left: AbortController }> | undefined;
}
const known = () => (globalThis.batchmanTeamEnv ??= new Map());

/** 값이 든 답은 `await`하지 않고 콜백으로 받는다(`aws.ts`의 `askAws` 참고). */
const read = (supabase: Awaited<ReturnType<typeof createClient>>) =>
  new Promise<Read>((resolve) => {
    const fail = (code: string) => {
      console.error("배치 설정 조회 실패", code);
      resolve({ error: /^(?:PGRST205|42P01)$/.test(code) ? "sql" : "unread" });
    };
    supabase
      .from("env")
      .select("name, value")
      .retry(false) // 되풀이하는 동안 화면이 뜨지 않는다. 다음에 볼 때 다시 읽는다.
      .abortSignal(AbortSignal.timeout(TIMEOUT))
      .then(({ data, error }) => (error ? fail(error.code) : resolve({ vars: varsOf(Object.fromEntries(data.map(({ name, value }) => [name, value]))) })), () => fail(""));
  });

/** 팀이 함께 쓰는 배치 설정. 허용된 사람인지 확인한 뒤 그 사람의 권한(RLS)으로 읽는다. 뒤에서 도는 일에는 받은 `vars`를 넘긴다. */
export async function teamEnv(): Promise<TeamEnv> {
  const user = await getAllowedUser();
  if (!user) return { error: "unread" };
  const supabase = await createClient();
  const mine = known().get(user.email) ?? { at: 0, left: new AbortController() };
  known().set(user.email, mine);
  if (!mine.job || Date.now() - mine.at > RECENT) {
    const job = read(supabase);
    Object.assign(mine, { at: Date.now(), job });
    // 실패는 기억하지 않는다.
    void job.then((result) => {
      if ("error" in result && mine.job === job) mine.job = undefined;
    });
  }
  const result = await mine.job!;
  return "error" in result ? result : { vars: result.vars, left: mine.left.signal };
}

/** 로그아웃했거나 거절된 사람이 읽은 것을 버리고, 그것으로 하던 일에 알린다. */
export function forgetTeamEnv(email: string) {
  known().get(email)?.left.abort();
  known().delete(email);
}

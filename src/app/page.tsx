import { redirect } from "next/navigation";
import { getAllowedUser } from "@/lib/auth";
import { ENV, getRecentRuns } from "@/lib/runs";
import { AwsConnection } from "./aws-status";
import { Brand } from "./brand";
import { Lead } from "./lead";
import { Night } from "./night";

// 허용 여부를 확인할 때까지 보여 줄 화면이 없어, 바로 뜨는지 검사하는 대상에서 뺀다.
export const instant = false;

export default async function Home() {
  const user = await getAllowedUser();
  if (!user) redirect("/auth/denied");

  const recent = await getRecentRuns(ENV);

  return (
    <div className="wrap">
      <header className="top">
        <Brand href="/" />
        <span className="dim ml-auto">{ENV.toUpperCase()} 환경</span>
        {/* `next dev`는 넘긴 값을 통째로 브라우저에 보내므로 시각만 넘긴다. */}
        <AwsConnection collected={recent && { at: recent.lastCollectedAt, now: recent.now }} />
      </header>
      <main>
        <Lead recent={recent} />
        {recent && (
          <Night rows={recent.rows} now={recent.now} lastCollectedAt={recent.lastCollectedAt} />
        )}
        {/* 계정 메뉴가 들어오기 전의 임시 자리. */}
        <section className="py-10">
          <p className="font-bold">{user.name}</p>
          <p className="dim">{user.email}</p>
          <form action="/auth/signout" method="post" className="mt-4">
            <button className="btn line" type="submit">
              로그아웃
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}

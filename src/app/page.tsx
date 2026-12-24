import { redirect } from "next/navigation";
import { getAllowedUser } from "@/lib/auth";
import { getRecentRuns } from "@/lib/runs";
import { AwsConnection } from "./aws-status";
import { Brand } from "./brand";
import { Lead } from "./lead";
import { Night } from "./night";

// 허용 여부를 확인할 때까지 보여 줄 화면이 없어, 바로 뜨는지 검사하는 대상에서 뺀다.
export const instant = false;

// 환경 스위치가 생기기 전까지 QA만 본다.
const ENV = "qa";

export default async function Home() {
  const user = await getAllowedUser();
  if (!user) redirect("/auth/denied");

  const recent = await getRecentRuns(ENV);

  return (
    <div className="wrap">
      <header className="top">
        <Brand href="/" />
        <span className="dim ml-auto">{ENV.toUpperCase()} 환경</span>
        <AwsConnection />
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

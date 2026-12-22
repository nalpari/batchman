import { redirect } from "next/navigation";
import { getAllowedUser } from "@/lib/auth";
import { Brand } from "./brand";

// 허용 여부를 확인할 때까지 보여 줄 화면이 없어, 바로 뜨는지 검사하는 대상에서 뺀다.
export const instant = false;

// 대시보드가 들어오기 전의 임시 화면.
export default async function Home() {
  const user = await getAllowedUser();
  if (!user) redirect("/auth/denied");

  return (
    <div className="wrap">
      <header className="top">
        <Brand href="/" />
      </header>
      <main className="py-10">
        <h1 className="text-2xl">{user.name}</h1>
        <p className="dim">{user.email}</p>
        <form action="/auth/signout" method="post" className="mt-6">
          <button className="btn line" type="submit">
            로그아웃
          </button>
        </form>
      </main>
    </div>
  );
}

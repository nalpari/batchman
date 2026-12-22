import type { Metadata } from "next";
import { Roboto } from "next/font/google";
import { Brand } from "../brand";
import { Login } from "./login";
import styles from "./login.module.css";

// 구글 버튼의 글꼴. 구글 브랜드 지침을 따른다.
const roboto = Roboto({ weight: "500", subsets: ["latin"], variable: "--font-roboto" });

export const metadata: Metadata = { title: "로그인" };

// 상태를 주소에서 읽어 처음부터 맞는 화면을 그린다. 정적 화면을 먼저 보내면 기본 상태가 잠깐 보인다.
export const instant = false;

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { state } = await searchParams;

  return (
    <div className={`wrap ${styles.page} ${roboto.variable}`}>
      <header className="top">
        <Brand href="/login" />
      </header>
      <Login
        returned={
          state === "cancelled" || state === "denied" || state === "signedout" ? state : "ready"
        }
      />
    </div>
  );
}

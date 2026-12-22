import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "batchman", template: "%s, batchman" },
  description: "지난밤 배치의 실행 결과와 실패 원인을 봅니다.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko">
      <body>
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/sun-typeface/SUIT@2/fonts/variable/woff2/SUIT-Variable.css"
          precedence="default"
        />
        {children}
      </body>
    </html>
  );
}

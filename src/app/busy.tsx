import type { ReactNode } from "react";
import styles from "./busy.module.css";

/** "로그인 중"처럼 하는 중이라는 글 뒤에 점이 늘어난다. 점은 꾸밈이라 화면 낭독기는 글만 읽는다. */
export const Busy = ({ children }: { children: ReactNode }) => (
  <span>
    {children}
    <span className={styles.dots} aria-hidden="true">
      ...
    </span>
  </span>
);

"use client";

import { useState } from "react";
import styles from "./cause.module.css";

/** 코딩 AI에 붙여 넣을 글. AI가 쓴 것이라 글자로만 보인다. */
export function Prompt({ text }: { text: string }) {
  const [state, setState] = useState<"복사" | "복사했습니다" | "복사하지 못했습니다">("복사");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("복사했습니다");
    } catch {
      setState("복사하지 못했습니다");
    }
  }
  return (
    <section className={styles.prompt} aria-labelledby="prompt">
      <h2 id="prompt">수정 프롬프트</h2>
      <p>Claude Code 같은 코딩 AI에 붙여 넣는 글입니다. AI가 쓴 것이니 먼저 읽어 보고 쓰세요.</p>
      <div>
        <pre tabIndex={0}>{text}</pre>
        <button className={`btn ${styles.copy}`} type="button" onClick={copy}>
          <span aria-live="polite">{state}</span>
        </button>
      </div>
    </section>
  );
}

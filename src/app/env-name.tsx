"use client";

import { useLinkStatus } from "next/link";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Busy } from "./busy";
import styles from "./env-switch.module.css";

/** 막고 있는 전환의 수. 연달아 누르면 새 전환이 막은 뒤에 앞의 전환이 푼다. */
const holds = new WeakMap<HTMLElement, number>();
function hold(one: HTMLElement, more: 1 | -1) {
  const now = (holds.get(one) ?? 0) + more;
  holds.set(one, now);
  one.inert = now > 0;
}

/** 전환 버튼 옆의 것(로고, AWS 로그인, 내 계정, 설정)에 누르거나 초점을 옮기거나 제출하지 못하게 한다. 되돌리는 함수를 준다. */
export function freezeAround(link: Element) {
  const nav = link.closest("nav")!;
  const others = [...nav.parentElement!.children].filter((one): one is HTMLElement => one !== nav);
  for (const one of others) hold(one, 1);
  return () => {
    for (const one of others) hold(one, -1);
  };
}

/** 전환 버튼의 글. 누르면 새 화면이 올 때까지 이 환경을 고른 모양으로 보이고, 전의 기록을 가린 자리에 불러오는 중이라고 적는다. */
export function EnvName({ name }: { name: string }) {
  const { pending } = useLinkStatus();
  const label = useRef<HTMLSpanElement>(null);
  // 새 화면이 올 때까지 머리글은 전의 환경의 것이다. 열어 둔 Key 입력이 전의 환경으로 들어가지 않게 그리기 전에 막는다.
  useLayoutEffect(() => {
    if (pending) return freezeAround(label.current!);
  }, [pending]);
  const main = pending && document.querySelector("main");
  return (
    <>
      <span ref={label} className={pending ? styles.pending : undefined}>{name}</span>
      {main &&
        createPortal(
          <p role="status" className={styles.loading}>
            <Busy>{name} 기록을 불러오는 중</Busy>
          </p>,
          main,
        )}
    </>
  );
}

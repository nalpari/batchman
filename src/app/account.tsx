"use client";

import { useRef, useState } from "react";
import styles from "./account.module.css";

/** 로그인한 사람. 마우스를 올리거나, 누르거나, 키보드로 연다. */
export function Account({ name, email }: { name: string; email: string }) {
  const [open, setOpen] = useState(false);
  /** 눌러서 연 것. 마우스가 떠나도 닫지 않는다. */
  const [pinned, setPinned] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const show = (next: boolean, pin = false) => {
    setOpen(next);
    setPinned(pin);
  };

  return (
    <div
      className={styles.account}
      onPointerEnter={({ pointerType }) => {
        if (pointerType === "mouse" && !pinned) show(true);
      }}
      onPointerLeave={() => {
        if (!pinned) show(false);
      }}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) show(false);
      }}
      onKeyDown={({ key }) => {
        if (key !== "Escape" || !open) return;
        show(false);
        button.current?.focus();
      }}
    >
      <button ref={button} type="button" className={styles.me} aria-expanded={open} aria-controls="account" onClick={() => show(!pinned, !pinned)}>
        내 계정
        <svg viewBox="0 0 18 18" aria-hidden="true">
          <path d="m4 7 5 5 5-5" />
        </svg>
      </button>
      {/* 초점을 받을 수 있어야 안쪽을 눌러도 밖으로 나간 것으로 보지 않는다. */}
      {open && (
        <div id="account" className={styles.panel} tabIndex={-1}>
          <div>
            <b>{name}</b>
            <p className="dim">{email}</p>
            <form action="/auth/signout" method="post">
              <button className="btn line" type="submit">
                로그아웃
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

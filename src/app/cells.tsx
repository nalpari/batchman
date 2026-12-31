"use client";

import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Cell } from "@/lib/run-lanes";
import styles from "./night.module.css";

/**
 * 한 배치의 30분 칸들. 마우스를 올리거나 방향키로 옮기면 그 칸의 내용이 보인다.
 * 칸마다 초점을 두면 탭을 수백 번 눌러야 해서, 줄 전체가 초점 하나를 갖는다.
 */
export function Cells({ name, cells }: { name: string; cells: Cell[] }) {
  const lastFailure = cells.findLastIndex((cell) => cell.state === "failed");
  const [at, setAt] = useState(lastFailure < 0 ? cells.length - 1 : lastFailure);
  const [open, setOpen] = useState(false);

  function point(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (!width) return;
    const cell = Math.floor(((event.clientX - left) / width) * cells.length);
    setAt(Math.min(cells.length - 1, Math.max(0, cell)));
    setOpen(true);
  }

  function move(event: KeyboardEvent) {
    const to = {
      ArrowLeft: at - 1,
      ArrowRight: at + 1,
      Home: 0,
      End: cells.length - 1,
    }[event.key];
    if (event.key === "Escape") setOpen(false);
    if (to === undefined) return;
    event.preventDefault();
    setAt(Math.min(cells.length - 1, Math.max(0, to)));
    setOpen(true);
  }

  const middle = ((at + 0.5) / cells.length) * 100;

  return (
    <div
      className={styles.cells}
      role="slider"
      tabIndex={0}
      aria-label={`${name}, 볼 시각`}
      aria-valuemin={1}
      aria-valuemax={cells.length}
      aria-valuenow={at + 1}
      aria-valuetext={cells[at].text}
      onPointerMove={point}
      onPointerDown={point}
      onPointerLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={move}
    >
      {cells.map((cell, i) => (
        <i key={i} className={`${styles[cell.state]} ${open && i === at ? styles.at : ""}`} />
      ))}
      {open && (
        // 줄 끝에서도 화면을 벗어나지 않게, 칸의 위치만큼 글을 당긴다.
        <span className={styles.tip} style={{ left: `${middle}%`, translate: `-${middle}% 0` }}>
          {cells[at].text}
        </span>
      )}
    </div>
  );
}

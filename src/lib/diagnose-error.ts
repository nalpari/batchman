import type { Dropped } from "./diagnose";

/** 로그인이 풀렸거나(설치가 안 된 것도) 구독 한도가 찼다. */
export type Rejection = "key" | "credit";

/** 분류한 이유만 담는다. AI의 답이나 오류 원문은 넣지 않는다. */
export class DiagnoseError extends Error {
  /**
   * `withheld`는 다시 실행하라는 답, `refused`는 이 로그만 거절된 것, `cancelled`는 보내기 전에, `interrupted`는 보낸 뒤에 멈춘 것.
   * `rejected`가 있으면 로그인이나 한도 문제라 이 모델로는 더 물어도 같다.
   */
  readonly reason;
  readonly rejected: Rejection | null;
  /** `withheld`일 때 걸린 문장. 로그에 찍지 않는다. */
  readonly dropped: Dropped[];
  // 필드를 인자에 적지 않는다. `scripts/analyze-try.mjs`가 타입만 지우고 돌리는데, 그 문법은 지울 수 없다.
  constructor(
    reason: "key" | "credit" | "ai" | "invalid" | "withheld" | "refused" | "cancelled" | "interrupted" | "long",
    rejected: Rejection | null = reason === "key" || reason === "credit" ? reason : null,
    dropped: Dropped[] = [],
  ) {
    super(reason);
    this.reason = reason;
    this.rejected = rejected;
    this.dropped = dropped;
  }
}

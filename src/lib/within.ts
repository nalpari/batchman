/** `signal`이 끝나면 `job`이 끝나지 않아도 멈춘다. SDK는 자격 증명을 기다리는 동안 `signal`을 보지 않는다. */
export function within<T>(signal: AbortSignal, job: Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    job.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

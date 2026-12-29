import Link from "next/link";
import { DEFAULT_ENV, type Env, ENVS, hrefFor, isConfigured } from "@/lib/envs";
import { EnvName } from "./env-name";
import styles from "./env-switch.module.css";

/** 보는 환경을 바꾼다. 누르면 첫 화면으로 간다. 실행은 환경마다 달라 상세 화면은 다른 환경에 없다. */
export function EnvSwitch({ env }: { env: Env }) {
  return (
    <nav className={styles.envs} aria-label="환경">
      {ENVS.map((one) =>
        // 기본 환경은 설정이 없어도 돌아갈 수 있어야 한다.
        one === env || one === DEFAULT_ENV || isConfigured(one) ? (
          <Link key={one.key} href={hrefFor("/", one)} aria-current={one === env ? "page" : undefined}>
            <EnvName name={one.name} />
          </Link>
        ) : (
          <span key={one.key} aria-disabled="true" title="설정 안 됨">
            {one.name}
            <span className="sr-only"> 설정 안 됨</span>
          </span>
        ),
      )}
    </nav>
  );
}

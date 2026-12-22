import Link from "next/link";

export function Brand({ href }: { href: "/" | "/login" }) {
  return (
    <Link className="brand" href={href}>
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 7h20M2 17h20" stroke="currentColor" strokeWidth="4" />
        <path d="M13 2h5v20h-5z" fill="#e8390e" />
      </svg>
      batchman
    </Link>
  );
}

import { expect, test } from "vitest";
import nextConfig from "../../next.config";

test("모든 주소에서 다른 사이트의 틀 안에 띄우는 것을 막는다", async () => {
  expect(await nextConfig.headers?.()).toEqual([
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
      ],
    },
  ]);
});

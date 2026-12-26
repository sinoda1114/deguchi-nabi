import type { NextConfig } from "next";

// script-src は付けない。Next.js とテーマの初期化がインラインの script を使うため。
const SECURITY_HEADERS = [
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  // Vercel の関数は glibc 環境で動くため、musl 用と wasm 用のネイティブバイナリは使われない。
  // 同梱するとデプロイごとに Function Storage（無料枠 10GB）を消費するので除外する。
  outputFileTracingExcludes: {
    "/*": [
      "**/node_modules/@libsql/linux-x64-musl/**",
      "**/node_modules/@img/*linuxmusl*/**",
      "**/node_modules/@img/sharp-wasm32/**",
    ],
  },
};

export default nextConfig;

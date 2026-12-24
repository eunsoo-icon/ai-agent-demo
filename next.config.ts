import type { NextConfig } from "next";

// Pages that show account data or take a sign-in decision: never framed, never cached (design §8.4,
// §12). The consent URL carries the request id and the device page URL a user code, so they are not sent on as a Referer either.
const PRIVATE_PAGE_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Cache-Control", value: "no-store" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return ["/:lang(ko|en)/oauth/consent", "/:lang(ko|en)/device", "/:lang(ko|en)/login", "/:lang(ko|en)/me", "/:lang(ko|en)/me/:path*"].map(
      (source) => ({ source, headers: PRIVATE_PAGE_HEADERS }),
    );
  },
};

export default nextConfig;

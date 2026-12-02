import type { NextConfig } from "next";

const dev = process.env.NODE_ENV !== "production";

/**
 * Content Security Policy. Next.js needs inline scripts and styles (no nonce here).
 * Media may come straight from Supabase Storage (signed links), so *.supabase.co is allowed
 * for images, video and audio. Nothing may frame the site.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.supabase.co",
  "media-src 'self' blob: https://*.supabase.co",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(dev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  serverExternalPackages: ["@electric-sql/pglite", "pg", "@ffmpeg-installer/ffmpeg"],
  // The FFmpeg binary, the overlay fonts, the starter music and the SQL migrations are read from disk at runtime,
  // so they are copied into every server function.
  outputFileTracingIncludes: {
    "/**/*": [
      "./node_modules/@ffmpeg-installer/ffmpeg/**",
      "./node_modules/@ffmpeg-installer/linux-x64/**",
      "./assets/fonts/**",
      "./assets/music/**",
      "./db/migrations/**",
    ],
  },
  experimental: { serverActions: { bodySizeLimit: "50mb" } },
};

export default nextConfig;

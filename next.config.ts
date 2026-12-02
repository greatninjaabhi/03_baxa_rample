import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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

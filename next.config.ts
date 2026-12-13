import type { NextConfig } from "next";
const config: NextConfig = {
  serverExternalPackages: ["@prisma/client"],
  // Allows attachment uploads (each file is limited to 10 MB in the app).
  experimental: { serverActions: { bodySizeLimit: "30mb" } },
};
export default config;

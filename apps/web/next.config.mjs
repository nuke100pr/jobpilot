/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@jobpilot/contracts"],
  output: "standalone",
};
export default nextConfig;

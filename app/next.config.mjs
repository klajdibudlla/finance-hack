/** @type {import("next").NextConfig} */
export default { serverExternalPackages: ["mongodb"], devIndicators: false, distDir: process.env.NEXT_DIST_DIR || ".next" };

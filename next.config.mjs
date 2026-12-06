import withPWAInit from "@ducanh2912/next-pwa";

/**
 * Content-Security-Policy. The app loads scripts only from itself (the one
 * inline block, __NEXT_DATA__, is JSON and never executed) and fonts from
 * Google. Ant Design injects inline styles, hence 'unsafe-inline' for styles
 * only. connect-src lists Google Fonts because the service worker fetches
 * them for its font cache.
 *
 * CSP_ENFORCE: true sends the policy as Content-Security-Policy, so the
 * browser blocks what it does not allow. It first ran report-only; it was
 * switched on once the production log held no violation ("[csp]") lines.
 * Violations are still reported to /api/csp-report and logged there. If
 * something legitimate turns out to be blocked, set this to false to go back
 * to reporting without blocking, then add the source to the policy.
 */
const CSP_ENFORCE = true;

const csp = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "report-uri /api/csp-report",
  "report-to csp",
].join("; ");

const isDev = process.env.NODE_ENV === "development";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // Only honoured by browsers over HTTPS, so harmless in local development
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // next dev needs eval for hot reloading, so the policy is only sent by production builds
  ...(isDev ? [] : [
    { key: CSP_ENFORCE ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only", value: csp },
    { key: "Reporting-Endpoints", value: 'csp="/api/csp-report"' },
  ]),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['antd', '@ant-design', 'rc-util', 'rc-pagination', 'rc-picker', 'rc-tree', 'rc-table'],
  reactStrictMode: true,
  output: "standalone",
  // Nothing uses next/image, so switch the optimisation endpoint off entirely.
  // It has had critical advisories and would otherwise be reachable by anyone.
  images: { unoptimized: true },
  // Do not advertise the framework in an X-Powered-By response header
  poweredByHeader: false,
  turbopack: {},
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      // API responses carry financial data and session state: keep them out
      // of every HTTP cache (browser, back/forward and any proxy in between).
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

/**
 * Service worker caching policy.
 *
 * The plugin's default rules cache every same-origin GET, including /api/*,
 * in Cache Storage for 24 h. For a finance app that would persist unlocked
 * amounts on the device beyond the tab, the unlock window and logout, so the
 * defaults are replaced (not extended) with a static-only allowlist and an
 * explicit network-only rule for the API. The HTML shell carries no user data
 * (the app renders client-side), so precaching it is safe.
 *
 * The plugin hooks webpack, hence `next build --webpack` in package.json;
 * a Turbopack build silently emits no service worker.
 */
const runtimeCaching = [
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/api/"),
    handler: "NetworkOnly",
  },
  {
    urlPattern: /\/_next\/static\/.+/i,
    handler: "CacheFirst",
    options: { cacheName: "next-static", expiration: { maxEntries: 64, maxAgeSeconds: 30 * 86400 } },
  },
  {
    urlPattern: /\/icons\/.+\.png$/i,
    handler: "CacheFirst",
    options: { cacheName: "icons", expiration: { maxEntries: 8, maxAgeSeconds: 30 * 86400 } },
  },
  {
    urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\//i,
    handler: "StaleWhileRevalidate",
    options: { cacheName: "fonts", expiration: { maxEntries: 16, maxAgeSeconds: 365 * 86400 } },
  },
];

// Build assets the service worker must not precache. Passing `exclude` replaces
// the plugin's own default list, so its three entries are repeated first.
//
// The last one is ours: Next writes dynamic-css-manifest.json next to the build
// (Pages Router + webpack + production) but never serves it, so its precache
// URL is a 404. Workbox fails the whole install when any precache request
// fails, which left the app with no working service worker at all.
const precacheExclude = [
  /\/_next\/static\/.*(?<!\.p)\.woff2/,
  /\.map$/,
  /^manifest.*\.js$/,
  /^dynamic-css-manifest\.json$/,
];

const withPWA = withPWAInit({
  dest: "public",
  disable: process.env.NODE_ENV === "development",
  register: true,
  skipWaiting: true,
  cacheOnFrontEndNav: false,
  extendDefaultRuntimeCaching: false,
  workboxOptions: { runtimeCaching, exclude: precacheExclude },
});

export default withPWA(nextConfig);
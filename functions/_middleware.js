// SPDX-FileCopyrightText: 2026 The TotalDrop Contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// One Pages project serves three host names:
//   totaldrop.app           the site
//   www.totaldrop.app       redirects to totaldrop.app, path kept
//   download.totaldrop.app  its root is the download page; shared assets stay where they are
// Baseline security headers mirrored from `public/_headers`.
// Cloudflare Pages `_headers` rules do not apply to Responses constructed
// directly by Pages Functions, so every redirect carries them explicitly.
export const SECURITY_HEADERS = Object.freeze({
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
});

export async function onRequest({ request, next, env }) {
  const url = new URL(request.url);
  if (url.hostname === "www.totaldrop.app") {
    url.protocol = "https:";
    url.hostname = "totaldrop.app";
    return new Response(null, {
      status: 301,
      headers: {
        Location: url.toString(),
        ...SECURITY_HEADERS,
      },
    });
  }
  if (url.hostname === "download.totaldrop.app" && (url.pathname === "/" || url.pathname === "/index.html")) {
    url.pathname = "/download/";
    return env.ASSETS.fetch(new Request(url, request));
  }
  return next();
}

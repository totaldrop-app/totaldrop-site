// SPDX-FileCopyrightText: 2026 The TotalDrop Contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Same-origin edge-cached endpoint (GET /api/team) for live contribution
// ranking on /team/. Visitors' browsers only ever talk to totaldrop.app
// (preserving strict CSP connect-src 'self' and zero third-party requests).
const ORG = "totaldrop-app";
const API = "https://api.github.com/";
const HELPER_LOGINS = new Set(["claude", "antigravity", "dependabot[bot]"]);
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/;
const CACHE_TTL_SECONDS = 3600;

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};

async function ghJson(path, token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "totaldrop-site-team-api",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + path, { headers });
  if (res.status === 204) return [];
  if (!res.ok) throw new Error(`GitHub ${path}: HTTP ${res.status}`);
  return res.json();
}

export async function onRequestGet({ request, env }) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request(new URL("/api/team", request.url).toString(), { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  try {
    const token = env && typeof env.GITHUB_TOKEN === "string" ? env.GITHUB_TOKEN : "";
    const repos = await ghJson(`orgs/${ORG}/repos?type=public&per_page=100`, token);
    const activeRepos = Array.isArray(repos)
      ? repos.filter((r) => r && !r.archived && !r.fork && r.size > 0 && typeof r.full_name === "string").map((r) => r.full_name)
      : [];

    const totals = {};
    await Promise.all(activeRepos.map(async (repoFull) => {
      try {
        const list = await ghJson(`repos/${repoFull}/contributors?anon=1&per_page=100`, token);
        if (!Array.isArray(list)) return;
        for (const x of list) {
          if (!Number.isSafeInteger(x.contributions) || x.contributions < 1) continue;
          if (x.type === "Anonymous") totals[""] = (totals[""] || 0) + x.contributions;
          else if (LOGIN_RE.test(x.login)) totals[x.login] = (totals[x.login] || 0) + x.contributions;
        }
      } catch {
        // Skip repositories that fail transiently so partial org data still updates cleanly.
      }
    }));

    const totalChanges = Object.values(totals).reduce((sum, n) => sum + n, 0);
    if (totalChanges === 0) {
      return new Response(JSON.stringify({ error: "unavailable" }), {
        status: 503,
        headers: { ...JSON_HEADERS, "Cache-Control": "no-store" },
      });
    }

    const humanRanked = Object.entries(totals)
      .filter(([login, n]) => login !== "" && n > 0 && !login.endsWith("[bot]") && !HELPER_LOGINS.has(login))
      .map(([login, contributions]) => ({ login, contributions }))
      .sort((a, b) => b.contributions - a.contributions || (a.login < b.login ? -1 : a.login > b.login ? 1 : 0));

    const payload = {
      updated: new Date().toISOString().slice(0, 10),
      totalChanges,
      humanRanked,
      helpers: Object.fromEntries(
        [...HELPER_LOGINS].filter((l) => totals[l] > 0).map((l) => [l, totals[l]]),
      ),
    };

    const response = new Response(JSON.stringify(payload), { status: 200, headers: JSON_HEADERS });
    if (cache) await cache.put(cacheKey, response.clone());
    return response;
  } catch {
    return new Response(JSON.stringify({ error: "unavailable" }), {
      status: 503,
      headers: { ...JSON_HEADERS, "Cache-Control": "no-store" },
    });
  }
}

// SPDX-FileCopyrightText: 2026 The TotalDrop Contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Regression tests for site supply-chain locking, Privacy Policy v11 parity,
// Pages Function 301 redirect security headers, and CI gate hygiene.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SECURITY_HEADERS, onRequest } from "../functions/_middleware.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function parseRootHeaders(content) {
  const out = {};
  let inRoot = false;
  for (const raw of content.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^\S/.test(raw)) {
      inRoot = trimmed === "/*";
      continue;
    }
    if (!inRoot) continue;
    const idx = trimmed.indexOf(":");
    assert.notEqual(idx, -1, `Malformed header line: ${trimmed}`);
    out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

function parseStrictSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  assert.ok(match, `Expected strict X.Y.Z SemVer version, got ${JSON.stringify(version)}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function semverGte(actual, minimum) {
  const a = parseStrictSemver(actual);
  const b = parseStrictSemver(minimum);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

function extractDeployIf(wf) {
  const start = wf.search(/^  deploy:\r?$/m);
  assert.notEqual(start, -1, "workflow missing deploy job");
  const rest = wf.slice(start + 1);
  const nextJob = rest.search(/^  [A-Za-z0-9_-]+:\r?$/m);
  const block = nextJob === -1 ? rest : rest.slice(0, nextJob);
  assert.match(block, /^    environment:\s*cloudflare\r?$/m, "deploy job must target cloudflare environment");
  const ifMatch = block.match(/^    if:[ \t]*(.*)$/m);
  assert.ok(ifMatch, "deploy job missing if condition");
  let expr = ifMatch[1].trim();
  if (/^[>|][+-]?$/.test(expr)) {
    const after = block.slice(ifMatch.index + ifMatch[0].length);
    const lines = [];
    for (const line of after.split(/\r?\n/)) {
      if (!line) continue;
      if (/^      /.test(line)) {
        lines.push(line.trim());
      } else {
        break;
      }
    }
    expr = lines.join(" ");
  }
  return expr;
}

test("deploy-pages.yml uses locked npm ci --ignore-scripts with wrangler >= 4.171.0 (manifest matches lockfile)", () => {
  const wf = readFileSync(join(root, ".github", "workflows", "deploy-pages.yml"), "utf8");
  assert.match(wf, /npm ci --ignore-scripts/);
  assert.doesNotMatch(wf, /npm install\b/);
  assert.match(wf, /\.\/node_modules\/\.bin\/wrangler pages deploy dist/);
  const deployIf = extractDeployIf(wf);
  assert.match(deployIf, /\bvars\.CLOUDFLARE_DEPLOY_ENABLED == 'true'/);
  assert.doesNotMatch(deployIf, /\|\|/);
  assert.doesNotMatch(deployIf, /\bworkflow_dispatch\b/);
  assert.ok(wf.indexOf("node tools/build.mjs") < wf.indexOf("CLOUDFLARE_API_TOKEN"), "build.mjs must run before CLOUDFLARE_API_TOKEN");

  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.license, "GPL-3.0-or-later");
  parseStrictSemver(pkg.version);
  assert.ok(semverGte(pkg.devDependencies.wrangler, "4.171.0"), "wrangler must be >= 4.171.0");

  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  assert.equal(lock.packages["node_modules/wrangler"]?.version, pkg.devDependencies.wrangler);
  const wsEntries = Object.entries(lock.packages).filter(
    ([name]) => name === "node_modules/ws" || name.endsWith("/node_modules/ws"),
  );
  assert.ok(wsEntries.length > 0, "expected locked ws dependency under wrangler");
  for (const [name, meta] of wsEntries) {
    assert.ok(
      typeof meta.version === "string" && semverGte(meta.version, "8.23.1"),
      `${name} must resolve ws >= 8.23.1, got ${meta.version}`,
    );
    assert.ok(typeof meta.integrity === "string" && meta.integrity.startsWith("sha512-"), `${name} missing sha512 integrity`);
  }
});

test("Privacy Policy v11 includes email forwarding, relay 6-hour/32 GiB counter, Android QR camera, and Cloudflare 31-day disclosures", () => {
  const en = readFileSync(join(root, "public", "privacy.html"), "utf8");
  assert.match(en, /version 11 · 19 November 2026/);
  assert.match(en, /When you email us/);
  assert.match(en, /enforce the 32 GiB and 6-hour limits across reconnections/);
  assert.match(en, /without IP addresses, for at most 6 hours/);
  assert.match(en, /What Cloudflare keeps/);
  assert.match(en, /at least 31 days/);
  assert.match(en, /Version 9 adds the optional camera permission/);
  assert.match(en, /scanning a QR code on the device/);
});

test("_middleware.js 301 redirect attaches every baseline header and upgrades http:// to https://", async () => {
  const baseline = parseRootHeaders(readFileSync(join(root, "public", "_headers"), "utf8"));
  assert.deepEqual({ ...SECURITY_HEADERS }, baseline);
  // Column-0 comments inside `/*` must not terminate the baseline block.
  assert.deepEqual(
    parseRootHeaders("/*\n# comment\n  X-Test: ok\n"),
    { "X-Test": "ok" },
  );

  for (const inputUrl of [
    "https://www.totaldrop.app/privacy?ref=test",
    "http://www.totaldrop.app/privacy?ref=test",
  ]) {
    const res = await onRequest({
      request: new Request(inputUrl),
      next: () => {
        throw new Error("should not call next()");
      },
      env: {},
    });
    assert.equal(res.status, 301, inputUrl);
    assert.equal(res.headers.get("location"), "https://totaldrop.app/privacy?ref=test", inputUrl);
    for (const [key, value] of Object.entries(baseline)) {
      assert.equal(res.headers.get(key), value, `missing/mismatched ${key} on 301 redirect for ${inputUrl}`);
    }
  }
});

test("ci.yml gate uses always() so cancelled runs cannot skip the required check", () => {
  const ci = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
  assert.match(ci, /  gate:\r?\n    name: CI\r?\n    if: always\(\)\r?\n/);
});

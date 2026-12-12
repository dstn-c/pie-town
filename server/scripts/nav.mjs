// The site's main nav, in one place.
//
// Edit NAV below, then run `node scripts/nav.mjs` to rewrite the <nav class="pt-nav"> in every
// page under public/. update.bat and deploy.bat run it before deploying, and `npm test` fails
// if a page's nav doesn't match (`node scripts/nav.mjs --check` does the same check alone).
// Pages stay plain static HTML: no JavaScript and no Functions request is needed to show the nav.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The links, in order. A page whose path starts with `current` marks that link as the current page. */
export const NAV = [
  { href: "/#how", label: "How it works" },
  { href: "/#devices", label: "Devices" },
  { href: "/race/", label: "Races", current: "/race/" },
  { href: "/my/", label: "Fix a stop", current: "/my/" },
];

const NAV_RE = /<nav class="pt-nav"[^>]*>[\s\S]*?<\/nav>/;

/** The nav's HTML for the page served at `pagePath` (e.g. "/", "/race/"). */
export function renderNav(pagePath) {
  const links = NAV.map(({ href, label, current }) => {
    const here = current && pagePath.startsWith(current) ? ' aria-current="page"' : "";
    return `<a href="${href}"${here}>${label}</a>`;
  }).join("");
  return `<nav class="pt-nav" aria-label="Main">${links}</nav>`;
}

function htmlFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? htmlFiles(p) : e.name.endsWith(".html") ? [p] : [];
  });
}

function pagePathOf(publicDir, file) {
  const rel = "/" + relative(publicDir, file).split(sep).join("/");
  return rel.endsWith("/index.html") ? rel.slice(0, -"index.html".length) : rel;
}

/**
 * Puts the current nav into every page under `publicDir` that has one.
 * With `check`, changes nothing and returns the pages whose nav is out of date.
 */
export function syncNav(publicDir, { check = false } = {}) {
  const stale = [];
  for (const file of htmlFiles(publicDir)) {
    const html = readFileSync(file, "utf8");
    if (!NAV_RE.test(html)) continue;
    const next = html.replace(NAV_RE, renderNav(pagePathOf(publicDir, file)));
    if (next === html) continue;
    stale.push(pagePathOf(publicDir, file));
    if (!check) writeFileSync(file, next);
  }
  return stale;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes("--check");
  const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
  const stale = syncNav(publicDir, { check });
  if (check && stale.length) {
    console.error(`Nav out of date in: ${stale.join(", ")}. Run: node scripts/nav.mjs`);
    process.exit(1);
  }
  console.log(stale.length ? `${check ? "Out of date" : "Updated nav in"}: ${stale.join(", ")}` : "Nav is up to date on every page.");
}

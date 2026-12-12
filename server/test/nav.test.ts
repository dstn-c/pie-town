// The shared site nav (scripts/nav.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-ignore: plain JS script
import { renderNav, syncNav } from "../scripts/nav.mjs";

test("every page's nav matches scripts/nav.mjs (run `node scripts/nav.mjs` to fix)", () => {
  const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
  assert.deepEqual(syncNav(publicDir, { check: true }), []);
});

test("renderNav marks only the current section", () => {
  assert.doesNotMatch(renderNav("/"), /aria-current/);
  assert.doesNotMatch(renderNav("/about/"), /aria-current/);
  assert.match(renderNav("/race/"), /<a href="\/race\/" aria-current="page">Races<\/a>/);
  assert.match(renderNav("/my/"), /<a href="\/my\/" aria-current="page">Fix a stop<\/a>/);
  assert.equal(renderNav("/race/").match(/aria-current/g)?.length, 1);
});

test("every link appears on every page", () => {
  for (const page of ["/", "/race/", "/my/", "/about/", "/privacy/"]) {
    for (const label of ["How it works", "Devices", "Races", "Fix a stop"]) assert.match(renderNav(page), new RegExp(`>${label}</a>`));
  }
});

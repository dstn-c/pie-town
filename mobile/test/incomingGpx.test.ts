import test from "node:test";
import assert from "node:assert/strict";
import { fileNameFromUri, isIncomingFileUri, looksLikeGpx } from "../src/sync/incomingGpxHelpers.ts";

test("isIncomingFileUri accepts file:// and content:// and ignores dev links", () => {
  assert.equal(isIncomingFileUri("file:///var/mobile/Tour%20Divide.gpx"), true);
  assert.equal(isIncomingFileUri("content://com.android.providers.downloads/document/42"), true);
  assert.equal(isIncomingFileUri("exp://192.168.1.5:8081"), false);
  assert.equal(isIncomingFileUri("pietown://"), false);
  assert.equal(isIncomingFileUri(null), false);
});

test("fileNameFromUri extracts readable names and handles Android numeric content ids", () => {
  assert.equal(fileNameFromUri("file:///tmp/Tour%20Divide%202026.gpx"), "Tour Divide 2026.gpx");
  assert.equal(fileNameFromUri("file:///tmp/colorado-trail.xml"), "colorado-trail.xml.gpx");
  assert.equal(fileNameFromUri("content://com.android.providers.downloads/document/42"), "shared-route.gpx");
});

test("looksLikeGpx detects GPX XML root element", () => {
  assert.equal(looksLikeGpx('<?xml version="1.0"?><gpx version="1.1"></gpx>'), true);
  assert.equal(looksLikeGpx('{"hello":"world"}'), false);
});

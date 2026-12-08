// Run with:  node --test test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const os = require("node:os");

const XlsxLite = require("../src/xlsx-lite.js");
const C = require("../src/cohort.js");

const FIXTURE = path.join(__dirname, "fixtures", "mini_metadata.xlsx");

async function loadFixture() {
  const buf = fs.readFileSync(FIXTURE);
  const sheet = await XlsxLite.readFirstSheet(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  return { sheet, cases: sheet.rows.map(C.normalizeRow) };
}

test("reads the xlsx header exactly, including PanTS's trailing-space 'tumor ' column", async () => {
  const { sheet } = await loadFixture();
  assert.equal(sheet.header.length, 15);
  assert.ok(sheet.header.includes("tumor "));
  assert.equal(sheet.rows.length, 5);
  assert.equal(sheet.rows[0]["PanTS ID"], "PanTS_00000001");
  assert.equal(sheet.rows[0]["structured report"], "FINDINGS:\nSpleen & liver normal"); // _x000D_ and &amp; decoded
});

test("normalizes the messy fields the real metadata contains", async () => {
  const { cases } = await loadFixture();
  const [a, b, c, d, e] = cases;
  assert.equal(b.sex, "M"); // "M " with a trailing space
  assert.equal(c.sex, "UNKNOWN");
  assert.equal(b.age, null);
  assert.equal(b.ageBin, "UNKNOWN");
  assert.equal(e.ageBin, "90-99");
  assert.equal(a.manufacturer, "Siemens");
  assert.equal(b.manufacturer, "GE");
  assert.equal(d.manufacturer, "Philips");
  assert.equal(c.manufacturer, "Unknown");
  assert.equal(b.country, "Multi-country source");
  assert.equal(c.country, "Unknown"); // "NA"
  assert.equal(a.tumor, 0);
  assert.equal(b.tumor, 1);
  assert.equal(a.voxels, 512 * 333 * 200);
});

test("assigns the official PanTS split by case number", async () => {
  const { cases } = await loadFixture();
  assert.deepEqual(cases.map((x) => x.split), ["train", "train", "train", "test", "test"]);
});

test("filters use the library's SearchFilters shape and combine with AND", async () => {
  const { cases } = await loadFixture();
  const f = { ...C.EMPTY_FILTERS, tumor: "tumor", ctPhase: ["Arterial"] };
  assert.deepEqual(C.applyFilters(cases, f).map((x) => x.id), ["PanTS_00000002", "PanTS_00009001"]);
  const f2 = { ...f, split: "train" };
  assert.deepEqual(C.applyFilters(cases, f2).map((x) => x.id), ["PanTS_00000002"]);
  assert.equal(C.applyFilters(cases, C.EMPTY_FILTERS).length, 5);
});

test("summary flags official test scans so the page can warn about leakage", async () => {
  const { cases } = await loadFixture();
  const s = C.summarize(cases);
  assert.equal(s.test, 2);
  assert.equal(s.train, 3);
  assert.equal(s.tumor, 3);
  assert.equal(s.recorded.age, 4);
});

const SHA = "0254c148f3c05fd3913e42d16982b010a048167c";

test("share links round-trip every filter and carry a pinned revision", () => {
  const f = { ...C.EMPTY_FILTERS, tumor: "no_tumor", split: "train", sex: ["F"], age: ["60-69", "70-79"], ctPhase: ["Venous"], manufacturer: ["GE"], siteNat: ["US"] };
  const q = C.encodeFilters(f, SHA);
  assert.deepEqual(C.decodeFilters("#" + q), f);
  assert.equal(C.decodeRevision("#" + q), SHA);
  assert.equal(C.encodeFilters(C.EMPTY_FILTERS), "");
  assert.equal(C.encodeFilters(C.EMPTY_FILTERS, "main"), ""); // a branch name is not a pin
  assert.equal(C.decodeRevision("#rev=main"), null);
  assert.deepEqual(C.decodeFilters("#tumor=bogus&split=nope"), { ...C.EMPTY_FILTERS });
});

test("the plain-JS SHA-256 matches Node's crypto", () => {
  for (const text of ["", "abc", "BodyMaps/iPanTSMini@main\nPanTS_00000001", "x".repeat(1000)]) {
    assert.equal(C.sha256Hex(text), crypto.createHash("sha256").update(text).digest("hex"));
  }
});

test("the cohort ID depends only on which scans are in it", async () => {
  const { cases } = await loadFixture();
  const a = C.cohortId(cases);
  assert.equal(a.length, 12);
  assert.equal(C.cohortId([...cases].reverse()), a); // order does not matter
  assert.notEqual(C.cohortId(cases.slice(1)), a); // one scan fewer changes it
  // Documented method, so anyone can recompute it without this tool:
  const ids = cases.map((c) => c.id).sort();
  assert.equal(a, crypto.createHash("sha256").update("PanTS cohort\n" + ids.join("\n")).digest("hex").slice(0, 12));
});

test("only a full commit sha counts as pinned", () => {
  assert.equal(C.isPinned(SHA), true);
  assert.equal(C.isPinned("main"), false);
  assert.equal(C.isPinned("0254c14"), false);
  assert.equal(C.isPinned(undefined), false);
});

test("size estimate follows the fitted model and masks add to it", async () => {
  const { cases } = await loadFixture();
  const one = [cases[0]];
  const vox = 512 * 333 * 200;
  assert.equal(Math.round(C.estimateBytes(one, false)), Math.round(vox * 1.175));
  assert.equal(Math.round(C.estimateBytes(one, true)), Math.round(vox * (1.175 + 0.168) + 0.17e6));
  assert.equal(C.formatBytes(346e9), "346 GB");
  assert.equal(C.formatBytes(1.66e9), "1.7 GB");
  assert.equal(C.formatBytes(45.3e6), "45 MB");
});

test("CSV escapes commas and quotes", () => {
  const csv = C.makeCsv([{ id: "PanTS_1", split: "train", tumor: 1, phase: "Venous", sex: "F", age: 60, manufacturer: "GE", model: 'Light, "16"', country: "US", spacing: "(0.7, 0.7, 2.0)" }]);
  assert.match(csv, /"Light, ""16"""/);
  assert.match(csv, /"\(0\.7, 0\.7, 2\.0\)"/);
});

function meta(cohort, includeMasks) {
  return { description: "test cohort", n: cohort.length, size: "1 GB", bytes: 1e9, cohortId: "abc123def456", revision: SHA, includeMasks, created: "2026-12-06" };
}

test("the bash script is valid shell and asks hf for exactly the cohort's folders", async () => {
  const { cases } = await loadFixture();
  const script = C.makeBash(cases, meta(cases, true));
  const file = path.join(os.tmpdir(), "cohort_test.sh");
  fs.writeFileSync(file, script);
  execFileSync("bash", ["-n", file]); // syntax check; throws on error
  // Replace the real download with an echo of its arguments, then run it.
  const dry = script.replace(/^hf download /m, "printf '%s\\n' ");
  fs.writeFileSync(file, dry);
  const out = execFileSync("bash", [file, "/tmp/out"]).toString().trim().split("\n");
  assert.equal(out[0], "BodyMaps/iPanTSMini");
  const folders = out.filter((l) => /_only\//.test(l));
  assert.equal(folders.length, 10);
  assert.ok(folders.includes("image_only/PanTS_00009001/"));
  assert.ok(folders.includes("mask_only/PanTS_00009001/"));
  assert.ok(out.includes("--revision") && out.includes("0254c148f3c05fd3913e42d16982b010a048167c"));
});

test("scripts say plainly when they are not pinned", async () => {
  const { cases } = await loadFixture();
  const unpinned = { ...meta(cases, true), revision: "main" };
  for (const script of [C.makeBash(cases, unpinned), C.makePython(cases, unpinned)]) assert.match(script, /NOT PINNED/);
  for (const script of [C.makeBash(cases, meta(cases, true)), C.makePython(cases, meta(cases, true))]) {
    assert.doesNotMatch(script, /NOT PINNED/);
    assert.match(script, new RegExp("Pinned to BodyMaps/iPanTSMini revision " + SHA));
  }
  const recipe = JSON.parse(C.makeRecipe(cases, C.EMPTY_FILTERS, unpinned));
  assert.equal(recipe.source.pinned, false);
});

test("the bash script leaves masks out when asked", async () => {
  const { cases } = await loadFixture();
  const script = C.makeBash(cases, meta(cases, false));
  assert.ok(!script.includes("mask_only"));
});

test("finds which standard archives a cohort needs", async () => {
  const { cases } = await loadFixture();
  const all = C.archivesNeeded(cases);
  assert.deepEqual(all.indices, [0, 9]); // scans 1-3 in archive 1, 9001 and 9900 in the test archive
  assert.equal(all.bytes, 34.2e9 + 28.0e9);
  assert.equal(Math.round(C.ARCHIVES.reduce((s, a) => s + a.bytes, 0) / 1e9), 346);
  assert.deepEqual(C.archivesNeeded([]).indices, []);
});

// cohort.js
// Core logic for "Export cohort": normalize the PanTS metadata, filter it with
// a PanTS subset of the BodyMaps library's filters (helpers/search.ts
// SearchFilters), summarize a cohort, estimate its size, and generate the
// files a researcher takes away. No DOM code here, so it runs in Node tests.

(function (root) {
  "use strict";

  // ---------------------------------------------------------------- sources
  // Every fact below was checked on 6 and 8 Dec 2026; the UI shows where each comes from.
  // Per case: image_only/<id>/ct.nii.gz, and mask_only/<id>/ with combined_labels.nii.gz
  // plus 28 per-organ files in segmentations/ (30 files per case in all).
  const HF = "https://huggingface.co";
  const SOURCE = {
    repoId: "BodyMaps/iPanTSMini",
    infoUrl: HF + "/api/datasets/BodyMaps/iPanTSMini", // latest revision
    metadataUrl: (rev) => HF + "/datasets/BodyMaps/iPanTSMini/resolve/" + (rev || "main") + "/metadata.xlsx",
    treeUrl: (path, rev) => HF + "/api/datasets/BodyMaps/iPanTSMini/tree/" + (rev || "main") + "/" + path + "?recursive=true",
    repoFiles: 297029, // rows shown on the dataset card
    datasetPage: "https://huggingface.co/datasets/BodyMaps/iPanTSMini",
    viewerCase: (id) => "https://bodymaps.wse.jhu.edu/case/" + id,
    fullReleaseBytes: 346e9, // BodyMaps/PanTSMini: ten tarballs, 346 GB in total
    totalCases: 9901,
  };

  // The standard PanTS download (BodyMaps/PanTSMini, download_PanTS_data.sh):
  // CT images only, in ten archives of 1,000 cases (901 for the test set).
  // Sizes as listed on Hugging Face, 6 Dec 2026.
  const ARCHIVES = [
    { first: 1, last: 1000, bytes: 34.2e9 },
    { first: 1001, last: 2000, bytes: 35.6e9 },
    { first: 2001, last: 3000, bytes: 36.0e9 },
    { first: 3001, last: 4000, bytes: 35.1e9 },
    { first: 4001, last: 5000, bytes: 36.7e9 },
    { first: 5001, last: 6000, bytes: 34.9e9 },
    { first: 6001, last: 7000, bytes: 34.8e9 },
    { first: 7001, last: 8000, bytes: 34.8e9 },
    { first: 8001, last: 9000, bytes: 35.7e9 },
    { first: 9001, last: 9901, bytes: 28.0e9 },
  ];

  /** Which of the ten standard archives you must download to get these scans. */
  function archivesNeeded(cohort) {
    const used = new Set();
    for (const c of cohort) {
      const i = ARCHIVES.findIndex((a) => c.num >= a.first && c.num <= a.last);
      if (i >= 0) used.add(i);
    }
    const indices = [...used].sort((a, b) => a - b);
    return { indices, bytes: indices.reduce((s, i) => s + ARCHIVES[i].bytes, 0) };
  }

  // Official PanTS splits. The README gives the sizes (PanTS-tr n=9,000, PanTS-te n=901);
  // the ranges are in the repo's own scripts (github.com/MrGiovanni/PanTS, commit b11e88a):
  //   download_PanTS_label.sh lines 20 and 34: training PanTS_00000001 to PanTS_00009000,
  //                                             testing  PanTS_00009001 to PanTS_00009901
  //   download_PanTS_data.sh line 28: test images ship as PanTSMini_ImageTe_00009001_00009901.tar.gz
  const TEST_SPLIT_START = 9001;

  const LICENSES = [
    {
      source: "Hugging Face dataset card (PanTSMini and iPanTSMini)",
      url: "https://huggingface.co/datasets/BodyMaps/iPanTSMini",
      license: "CC BY-NC-SA 4.0",
    },
    {
      source: "PanTS GitHub repository, LICENSE file",
      url: "https://github.com/MrGiovanni/PanTS/blob/main/LICENSE",
      license: "CC BY-NC-ND 4.0",
    },
  ];

  const CITATION = [
    "@inproceedings{li2025pants,",
    "  title={{PanTS}: The Pancreatic Tumor Segmentation Dataset},",
    "  author={Li, Wenxuan and Zhou, Xinze and Chen, Qi and Lin, Tianyu and Bassi, Pedro R. A. S. and P{\\l}otka, Szymon and {\\'C}wik{\\l}a, Jaros{\\l}aw B. and Chen, Xiaoxi and Ye, Chen and Zhu, Zheren and Ding, Kai and Li, Heng and Wang, Kang and Yang, Yang and Tang, Yucheng and Xu, Daguang and Yuille, Alan L. and Zhou, Zongwei},",
    "  booktitle={The Thirty-ninth Annual Conference on Neural Information Processing Systems Datasets and Benchmarks Track},",
    "  year={2025},",
    "  url={https://github.com/MrGiovanni/PanTS}",
    "}",
  ].join("\n");

  // Size model fitted on 40 random cases listed through the Hugging Face API
  // (6 Dec 2026): image bytes ~ 1.175 x voxels; the 29 mask files ~ 0.168 x
  // voxels + 0.17 MB. Single cases are off by about 6.5% (median).
  // Checked on 8 Dec 2026 against the real file sizes of the 49-scan demo cohort
  // (tumor, arterial, female) at revision 0254c14: estimate 2.30 GB, real 2.24 GB
  // in 1,470 files (2.6% high). Use "Check exact size" or the Python script's
  // --dry-run for exact numbers.
  const BYTES_PER_VOXEL_IMAGE = 1.175;
  const BYTES_PER_VOXEL_MASK = 0.168;
  const MASK_OVERHEAD_BYTES = 0.17e6;

  // The library's age buckets (routes/Homepage/constants.ts AGE_OPTIONS).
  const AGE_BINS = ["0-9", "10-19", "20-29", "30-39", "40-49", "50-59", "60-69", "70-79", "80-89", "90-99"];

  // ---------------------------------------------------------- normalization
  const clean = (v) => (v === undefined || v === null ? "" : String(v).trim());

  function normalizeManufacturer(raw) {
    const v = clean(raw).toUpperCase();
    if (!v) return "Unknown";
    if (v.startsWith("GE")) return "GE";
    if (v.startsWith("SIEMENS")) return "Siemens";
    if (v.startsWith("PHILIPS")) return "Philips";
    if (v.startsWith("TOSHIBA")) return "Toshiba";
    return clean(raw);
  }

  // "site nationality" is a single code ("US") for single-country sources, or
  // a list ("DE; NL; CA") when the source dataset pooled several countries and
  // the case's own country is not recorded. We keep that distinction honest.
  function normalizeCountry(raw) {
    const v = clean(raw);
    if (!v || v.toUpperCase() === "NA") return "Unknown";
    return v.includes(";") ? "Multi-country source" : v.toUpperCase();
  }

  function ageBin(age) {
    if (age === null) return "UNKNOWN";
    const decade = Math.floor(age / 10) * 10;
    return decade >= 90 ? "90-99" : decade + "-" + (decade + 9);
  }

  function parseVoxels(shape) {
    const dims = (clean(shape).match(/\d+/g) || []).map(Number);
    return dims.length === 3 ? dims[0] * dims[1] * dims[2] : null;
  }

  /** One raw metadata.xlsx row -> one clean case record. */
  function normalizeRow(raw) {
    const id = clean(raw["PanTS ID"]);
    const num = Number((id.match(/\d+/) || [0])[0]);
    const ageNum = clean(raw["age"]) === "" ? null : Number(raw["age"]);
    const age = Number.isFinite(ageNum) ? ageNum : null;
    const sexRaw = clean(raw["sex"]).toUpperCase();
    const tumorRaw = clean(raw["tumor "] ?? raw["tumor"] ?? raw["tumor?"]);
    return {
      id,
      num,
      split: num >= TEST_SPLIT_START ? "test" : "train",
      phase: clean(raw["ct phase"]) || "Unknown",
      sex: sexRaw === "M" || sexRaw === "F" ? sexRaw : "UNKNOWN",
      age,
      ageBin: ageBin(age),
      manufacturer: normalizeManufacturer(raw["manufacturer"]),
      model: clean(raw["manufacturer model"]),
      country: normalizeCountry(raw["site nationality"]),
      tumor: tumorRaw === "1" ? 1 : tumorRaw === "0" ? 0 : null,
      voxels: parseVoxels(raw["shape"]),
      spacing: clean(raw["spacing"]),
    };
  }

  // ---------------------------------------------------------------- filters
  // A PanTS subset of the library's SearchFilters (which also has dataset,
  // tumorType and year, because the library covers PanTS, CancerVerse and
  // AbdomenAtlas), plus one new key, `split`.
  const EMPTY_FILTERS = Object.freeze({
    tumor: "any", // "any" | "tumor" | "no_tumor"
    sex: [],
    age: [],
    manufacturer: [],
    ctPhase: [],
    siteNat: [],
    split: "all", // "all" | "train" | "test"
  });

  function matches(c, f) {
    if (f.tumor === "tumor" && c.tumor !== 1) return false;
    if (f.tumor === "no_tumor" && c.tumor !== 0) return false;
    if (f.split !== "all" && c.split !== f.split) return false;
    if (f.sex.length && !f.sex.includes(c.sex)) return false;
    if (f.age.length && !f.age.includes(c.ageBin)) return false;
    if (f.manufacturer.length && !f.manufacturer.includes(c.manufacturer)) return false;
    if (f.ctPhase.length && !f.ctPhase.includes(c.phase)) return false;
    if (f.siteNat.length && !f.siteNat.includes(c.country)) return false;
    return true;
  }

  const applyFilters = (cases, filters) => cases.filter((c) => matches(c, filters));

  /** Counts per value for one field, most common first, "Unknown" last. */
  function facet(cases, field) {
    const counts = new Map();
    for (const c of cases) counts.set(c[field], (counts.get(c[field]) || 0) + 1);
    const isUnknown = (v) => v === "Unknown" || v === "UNKNOWN";
    return [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => (isUnknown(a.value) - isUnknown(b.value)) || b.count - a.count || String(a.value).localeCompare(String(b.value)));
  }

  // ---------------------------------------------------------------- summary
  function summarize(cohort) {
    const n = cohort.length;
    const count = (pred) => cohort.reduce((k, c) => k + (pred(c) ? 1 : 0), 0);
    return {
      n,
      tumor: count((c) => c.tumor === 1),
      noTumor: count((c) => c.tumor === 0),
      test: count((c) => c.split === "test"),
      train: count((c) => c.split === "train"),
      recorded: {
        age: count((c) => c.age !== null),
        sex: count((c) => c.sex !== "UNKNOWN"),
        manufacturer: count((c) => c.manufacturer !== "Unknown"),
        country: count((c) => c.country !== "Unknown" && c.country !== "Multi-country source"),
      },
      phases: facet(cohort, "phase"),
    };
  }

  function estimateBytes(cohort, includeMasks) {
    let total = 0;
    for (const c of cohort) {
      const v = c.voxels || 0;
      total += v * BYTES_PER_VOXEL_IMAGE;
      if (includeMasks) total += v * BYTES_PER_VOXEL_MASK + MASK_OVERHEAD_BYTES;
    }
    return total;
  }

  function formatBytes(bytes) {
    if (bytes >= 1e9) return (bytes / 1e9).toFixed(bytes >= 1e11 ? 0 : 1) + " GB";
    if (bytes >= 1e6) return Math.round(bytes / 1e6) + " MB";
    return Math.max(0, Math.round(bytes / 1e3)) + " kB";
  }

  // ------------------------------------------------------------ cohort ID
  // Plain-JS SHA-256 so the cohort ID is identical everywhere, including a
  // page opened from disk, where the browser's crypto.subtle may be missing.
  function sha256Hex(text) {
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    const bytes = new TextEncoder().encode(text);
    const bitLength = bytes.length * 8;
    const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const dv = new DataView(padded.buffer);
    dv.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
    dv.setUint32(padded.length - 4, bitLength >>> 0);
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const W = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < padded.length; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map((x) => x.toString(16).padStart(8, "0")).join("");
  }

  /** A short ID for "exactly these scans", from the sorted scan IDs alone.
   *  The same scans give the same ID whatever the dataset revision, so a
   *  co-author can check they have the same cohort. The revision is shown
   *  and pinned separately (see isPinned). */
  function cohortId(cohort) {
    const ids = cohort.map((c) => c.id).sort();
    return sha256Hex("PanTS cohort\n" + ids.join("\n")).slice(0, 12);
  }

  /** True only for a full commit sha. "main" is a moving branch, not a pin. */
  function isPinned(revision) {
    return /^[0-9a-f]{40}$/.test(revision || "");
  }

  // ------------------------------------------------------------ share links
  const MULTI_KEYS = ["sex", "age", "manufacturer", "ctPhase", "siteNat"];

  /** Filters, plus the dataset revision when it is pinned, so a shared link
   *  reopens the same scans from the same version of the metadata and labels. */
  function encodeFilters(f, revision) {
    const p = new URLSearchParams();
    if (f.tumor !== "any") p.set("tumor", f.tumor);
    if (f.split !== "all") p.set("split", f.split);
    for (const k of MULTI_KEYS) if (f[k].length) p.set(k, f[k].join(","));
    if (isPinned(revision)) p.set("rev", revision);
    return p.toString();
  }

  /** The pinned revision in a share link, or null. */
  function decodeRevision(query) {
    const rev = new URLSearchParams(query.replace(/^[#?]/, "")).get("rev");
    return isPinned(rev) ? rev : null;
  }

  function decodeFilters(query) {
    const p = new URLSearchParams(query.replace(/^[#?]/, ""));
    const f = { ...EMPTY_FILTERS };
    for (const k of MULTI_KEYS) f[k] = p.get(k) ? p.get(k).split(",") : [];
    const tumor = p.get("tumor");
    f.tumor = tumor === "tumor" || tumor === "no_tumor" ? tumor : "any";
    const split = p.get("split");
    f.split = split === "train" || split === "test" ? split : "all";
    return f;
  }

  function describeFilters(f) {
    const parts = [];
    if (f.tumor === "tumor") parts.push("with a pancreatic tumor");
    if (f.tumor === "no_tumor") parts.push("without a pancreatic tumor");
    if (f.ctPhase.length) parts.push("CT phase " + f.ctPhase.join(" or "));
    if (f.sex.length) parts.push("sex " + f.sex.map((s) => ({ M: "male", F: "female", UNKNOWN: "not recorded" }[s] || s)).join(" or "));
    if (f.age.length) parts.push("age " + f.age.map((a) => (a === "UNKNOWN" ? "not recorded" : a)).join(", "));
    if (f.manufacturer.length) parts.push("scanner " + f.manufacturer.join(" or "));
    if (f.siteNat.length) parts.push("source country " + f.siteNat.join(" or "));
    if (f.split !== "all") parts.push(f.split === "train" ? "official training split only" : "official test split only");
    return parts.length ? "PanTS scans " + parts.join("; ") + "." : "All PanTS scans.";
  }

  // ---------------------------------------------------------------- exports
  function folderArgs(cohort, includeMasks) {
    const out = [];
    for (const c of cohort) {
      out.push("image_only/" + c.id + "/");
      if (includeMasks) out.push("mask_only/" + c.id + "/");
    }
    return out;
  }

  function csvCell(v) {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function makeCsv(cohort) {
    const cols = ["id", "split", "tumor", "phase", "sex", "age", "manufacturer", "model", "country", "spacing"];
    const lines = [cols.join(",")];
    for (const c of cohort) lines.push(cols.map((k) => csvCell(c[k])).join(","));
    return lines.join("\n") + "\n";
  }

  function header(meta) {
    const lines = [
      "Cohort: " + meta.description,
      meta.n + " scans, estimated " + meta.size + ". Cohort ID " + meta.cohortId + " (from the scan IDs alone).",
    ];
    if (isPinned(meta.revision)) {
      lines.push("Pinned to " + SOURCE.repoId + " revision " + meta.revision + ":",
        "the same images and labels every time, even after later label corrections.");
    } else {
      lines.push("NOT PINNED: the page could not read the dataset's current revision, so this",
        "fetches whatever is newest on 'main'. Labels can change between revisions.");
    }
    lines.push(
      "License: check before use. Hugging Face card says CC BY-NC-SA 4.0; the PanTS GitHub LICENSE says CC BY-NC-ND 4.0.",
      "Cite PanTS (Li et al., NeurIPS 2025 Datasets and Benchmarks). BibTeX is in cohort.json."
    );
    return lines;
  }

  function idLines(ids, indent, quote) {
    const out = [];
    for (let i = 0; i < ids.length; i += 4) {
      const chunk = ids.slice(i, i + 4).map((x) => (quote ? JSON.stringify(x) : x));
      out.push(indent + chunk.join(quote ? ", " : " ") + (quote ? "," : ""));
    }
    return out;
  }

  // One `hf download` call: simple, but before it downloads anything the CLI
  // lists every file in the repository (about 297,000, roughly 300 pages; about
  // two minutes on a good connection). The Python script avoids that.
  function makeBash(cohort, meta) {
    const ids = cohort.map((c) => c.id);
    const lines = ["#!/usr/bin/env bash"]
      .concat(header(meta).map((l) => "# " + l))
      .concat([
        "#",
        "# Needs huggingface_hub 1.x or later:  pip install -U huggingface_hub",
        "# Before downloading, hf lists every file in the repository (about 297,000), which takes",
        "# a couple of minutes. For small cohorts, download_cohort.py starts at once.",
        "# Add --dry-run to the hf download line to see the files and total size first.",
        "set -euo pipefail",
        "",
        'REVISION="' + meta.revision + '"',
        'OUT_DIR="${1:-./pants_cohort_' + meta.cohortId + '}"',
        "",
        "ids=(",
      ])
      .concat(idLines(ids, "  ", false));
    lines.push(")", "", "folders=()", 'for id in "${ids[@]}"; do');
    lines.push('  folders+=("image_only/$id/"' + (meta.includeMasks ? ' "mask_only/$id/"' : "") + ")");
    lines.push("done", "");
    lines.push('hf download ' + SOURCE.repoId + ' "${folders[@]}" \\');
    lines.push('  --repo-type dataset --revision "$REVISION" --local-dir "$OUT_DIR"');
    return lines.join("\n") + "\n";
  }

  // Lists only the cohort's own folders (two small requests per scan) and
  // downloads each file by name, so it never pages through the whole repository.
  function makePython(cohort, meta) {
    const ids = cohort.map((c) => c.id);
    const folders = meta.includeMasks ? '("image_only", "mask_only")' : '("image_only",)';
    return ['"""']
      .concat(header(meta))
      .concat([
        "",
        "Needs: pip install -U huggingface_hub",
        "",
        "  python3 download_cohort.py --dry-run    list the files and the total size, download nothing",
        "  python3 download_cohort.py [OUT_DIR]    download them (default ./pants_cohort_" + meta.cohortId + ")",
        "",
        "It lists only this cohort's folders, so it starts at once even though the",
        "repository holds about 297,000 files.",
        '"""',
        "import sys",
        "from concurrent.futures import ThreadPoolExecutor",
        "",
        "from huggingface_hub import HfApi, hf_hub_download",
        "from huggingface_hub.hf_api import RepoFile",
        "",
        'REPO_ID = "' + SOURCE.repoId + '"',
        'REVISION = "' + meta.revision + '"',
        "FOLDERS = " + folders,
        "IDS = [",
      ])
      .concat(idLines(ids, "    ", true))
      .concat([
        "]",
        "",
        "",
        "def list_files(api):",
        "    files = []",
        "    for case_id in IDS:",
        "        for folder in FOLDERS:",
        "            tree = api.list_repo_tree(",
        '                REPO_ID, path_in_repo=f"{folder}/{case_id}", recursive=True,',
        '                repo_type="dataset", revision=REVISION,',
        "            )",
        "            files += [item for item in tree if isinstance(item, RepoFile)]",
        "    return files",
        "",
        "",
        "def main(argv):",
        '    dry_run = "--dry-run" in argv',
        '    args = [a for a in argv if a != "--dry-run"]',
        '    out_dir = args[0] if args else "pants_cohort_' + meta.cohortId + '"',
        "    files = list_files(HfApi())",
        "    total = sum(f.size for f in files)",
        '    print(f"{len(IDS)} scans, {len(files)} files, {total / 1e9:.2f} GB at revision {REVISION[:7]}")',
        "    if dry_run:",
        "        return",
        "",
        "    def fetch(f):",
        '        return hf_hub_download(REPO_ID, f.path, repo_type="dataset", revision=REVISION, local_dir=out_dir)',
        "",
        "    with ThreadPoolExecutor(max_workers=8) as pool:",
        "        for done, _ in enumerate(pool.map(fetch, files), start=1):",
        "            if done % 50 == 0 or done == len(files):",
        '                print(f"  {done} of {len(files)} files")',
        '    print("Saved to", out_dir)',
        "",
        "",
        'if __name__ == "__main__":',
        "    main(sys.argv[1:])",
        "",
      ])
      .join("\n");
  }

  function makeRecipe(cohort, filters, meta) {
    return JSON.stringify({
      name: "PanTS cohort " + meta.cohortId,
      description: meta.description,
      cohort_id: meta.cohortId,
      cohort_id_method: "first 12 hex characters of SHA-256 of 'PanTS cohort' and the sorted scan IDs, one per line",
      created: meta.created,
      source: { repo_id: SOURCE.repoId, repo_type: "dataset", revision: meta.revision, pinned: isPinned(meta.revision) },
      filters,
      share_query: encodeFilters(filters, meta.revision),
      n_cases: cohort.length,
      n_official_test_cases: cohort.filter((c) => c.split === "test").length,
      include_masks: meta.includeMasks,
      estimated_bytes: Math.round(meta.bytes),
      license_note: "Sources disagree; confirm with the dataset owners before sharing derived data.",
      licenses: LICENSES,
      citation_bibtex: CITATION,
      case_ids: cohort.map((c) => c.id),
    }, null, 2) + "\n";
  }

  const api = {
    SOURCE, LICENSES, CITATION, AGE_BINS, EMPTY_FILTERS, TEST_SPLIT_START, ARCHIVES, archivesNeeded,
    normalizeRow, normalizeManufacturer, normalizeCountry, ageBin, parseVoxels,
    applyFilters, facet, summarize, estimateBytes, formatBytes, cohortId, isPinned, sha256Hex,
    encodeFilters, decodeFilters, decodeRevision, describeFilters, folderArgs,
    makeCsv, makeBash, makePython, makeRecipe,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Cohort = api;
})(typeof window !== "undefined" ? window : globalThis);

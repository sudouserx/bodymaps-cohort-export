// app.js: wires the Cohort logic to the page. Plain DOM, no framework,
// so the prototype runs by opening index.html.
(function () {
  "use strict";
  const C = window.Cohort;
  const $ = (sel) => document.querySelector(sel);

  const state = {
    cases: [],
    filters: { ...C.EMPTY_FILTERS },
    revision: "main", // a full commit sha once known; "main" means not pinned
    latest: null, // newest revision on Hugging Face, when it could be read
    revisionFrom: null, // "link" when a shared link chose the revision
    includeMasks: true,
    tab: "cases",
    cohort: [],
    cohortId: "",
    exact: null, // { key, bytes, files } from "Check exact size"
    exactRunning: false,
  };

  // ------------------------------------------------------------- loading
  async function loadFromHub() {
    setStatus("Loading PanTS metadata from Hugging Face…");
    try {
      // Read the revision first, then the metadata at exactly that revision, so the
      // list of scans and the pin in the scripts always describe the same version.
      // A shared link that carries a revision reopens that revision, not the newest.
      const info = await fetch(C.SOURCE.infoUrl).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
      if (C.isPinned(info.sha)) state.latest = info.sha;
      const fromLink = C.decodeRevision(location.hash);
      state.revision = fromLink || state.latest || "main";
      state.revisionFrom = fromLink ? "link" : null;
      const file = await fetch(C.SOURCE.metadataUrl(state.revision)).then((r) => {
        if (!r.ok) throw new Error("HTTP " + r.status + " for revision " + state.revision.slice(0, 7));
        return r.arrayBuffer();
      });
      await ingest(file, "Hugging Face");
    } catch (err) {
      setStatus("Could not load the metadata");
      document.querySelector(".loading").removeAttribute("aria-busy");
      $("#load-error").hidden = false;
      $("#load-error-detail").textContent = String(err.message || err);
    }
  }

  async function loadFromFile(file) {
    $("#load-error").hidden = true;
    state.revision = "main"; // a local file carries no revision, so nothing is pinned
    setStatus("Reading " + file.name + "…");
    await ingest(await file.arrayBuffer(), file.name);
  }

  async function ingest(buffer, from) {
    const sheet = await window.XlsxLite.readFirstSheet(buffer);
    state.cases = sheet.rows.map(C.normalizeRow).filter((c) => c.id);
    state.filters = C.decodeFilters(location.hash);
    let source = from;
    if (from === "Hugging Face") {
      source = C.SOURCE.repoId + (C.isPinned(state.revision) ? ", revision " + state.revision.slice(0, 7) : ", newest version");
      if (state.revisionFrom === "link") {
        source += state.latest && state.latest !== state.revision
          ? " from the shared link (the newest is " + state.latest.slice(0, 7) + ")"
          : " from the shared link";
      }
    }
    setStatus("Loaded " + state.cases.length.toLocaleString() + " PanTS scans from " + source + ".");
    document.body.dataset.ready = "true";
    document.querySelector(".loading").removeAttribute("aria-busy");
    buildFilters();
    update();
  }

  function setStatus(text) {
    $("#status").textContent = text;
  }

  // ------------------------------------------------------------- filters
  const GROUPS = [
    { key: "ctPhase", field: "phase", title: "CT phase" },
    { key: "sex", field: "sex", title: "Sex", label: (v) => ({ M: "Male", F: "Female", UNKNOWN: "Not recorded" }[v] || v) },
    { key: "age", field: "ageBin", title: "Age", order: C.AGE_BINS.concat("UNKNOWN"), label: (v) => (v === "UNKNOWN" ? "Not recorded" : v) },
    { key: "manufacturer", field: "manufacturer", title: "Scanner", label: (v) => (v === "Unknown" ? "Not recorded" : v) },
    { key: "siteNat", field: "country", title: "Country of source", label: (v) => (v === "Unknown" ? "Not recorded" : v) },
  ];

  function buildFilters() {
    const host = $("#facets");
    host.textContent = "";
    for (const g of GROUPS) {
      let values = C.facet(state.cases, g.field);
      if (g.order) values = g.order.map((v) => values.find((x) => x.value === v)).filter(Boolean);
      const fs = document.createElement("fieldset");
      fs.className = "facet";
      const lg = document.createElement("legend");
      lg.textContent = g.title;
      fs.appendChild(lg);
      const wrap = document.createElement("div");
      wrap.className = "chips";
      for (const { value } of values) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.dataset.key = g.key;
        b.dataset.value = value;
        b.innerHTML = '<span class="chip-label"></span><span class="chip-count"></span>';
        b.querySelector(".chip-label").textContent = g.label ? g.label(value) : value;
        b.addEventListener("click", () => toggle(g.key, value));
        wrap.appendChild(b);
      }
      fs.appendChild(wrap);
      host.appendChild(fs);
    }
  }

  function toggle(key, value) {
    const list = state.filters[key];
    state.filters = { ...state.filters, [key]: list.includes(value) ? list.filter((v) => v !== value) : list.concat(value) };
    update();
  }

  function setSegment(key, value) {
    state.filters = { ...state.filters, [key]: value };
    update();
  }

  // Counts on each chip answer "how many would I have if I also picked this?"
  function refreshChips() {
    document.querySelectorAll(".chip").forEach((b) => {
      const key = b.dataset.key;
      const value = b.dataset.value;
      const active = state.filters[key].includes(value);
      const probe = { ...state.filters, [key]: [value] };
      const n = C.applyFilters(state.cases, probe).length;
      b.setAttribute("aria-pressed", String(active));
      b.querySelector(".chip-count").textContent = n.toLocaleString();
      b.classList.toggle("is-empty", n === 0 && !active);
    });
    // Segments are radio groups: one checked option, and only it takes Tab focus.
    document.querySelectorAll("[data-segment]").forEach((b) => {
      const on = state.filters[b.dataset.segment] === b.dataset.value;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    });
  }

  // -------------------------------------------------------------- render
  async function update() {
    state.cohort = C.applyFilters(state.cases, state.filters);
    const query = C.encodeFilters(state.filters, state.revision);
    try {
      history.replaceState(null, "", query ? "#" + query : location.pathname + location.search);
    } catch {
      // Some browsers refuse history changes on pages opened from disk; the link still works on a hosted copy.
    }
    refreshChips();

    const s = C.summarize(state.cohort);
    state.cohortId = C.cohortId(state.cohort);
    if (!state.exactRunning) $("#check-exact-note").dataset.kind = ""; // an old check's message ends with the next change

    $("#count").textContent = s.n.toLocaleString();
    $("#count-noun").textContent = s.n === 1 ? "scan" : "scans";
    $("#describe").textContent = C.describeFilters(state.filters);
    $("#fingerprint").textContent = state.cohortId;
    renderPin();

    renderSize();
    renderWarnings(s);
    renderComposition(s);
    renderTab();
    $("#empty").hidden = s.n !== 0;
    $("#cohort-body").hidden = s.n === 0;
  }

  // Compare like with like: the standard archives hold CT images only, so the
  // bars compare image bytes. Masks, when included, are added in the note.
  function renderSize() {
    const full = C.SOURCE.fullReleaseBytes;
    const need = C.archivesNeeded(state.cohort);
    const images = C.estimateBytes(state.cohort, false);
    const withMasks = C.estimateBytes(state.cohort, true);
    const exact = state.exact && state.exact.key === exactKey() ? state.exact : null;

    const host = $("#archives");
    host.textContent = "";
    C.ARCHIVES.forEach((a, i) => {
      const seg = document.createElement("div");
      seg.className = "archive" + (need.indices.includes(i) ? " is-needed" : "");
      seg.style.flex = String(a.bytes);
      host.appendChild(seg);
    });
    $("#size-standard").innerHTML = "";
    $("#size-standard").append(C.formatBytes(need.bytes));
    const small = document.createElement("small");
    small.textContent = need.indices.length + " of 10 archives";
    $("#size-standard").appendChild(small);

    $("#size-cohort").textContent = "about " + C.formatBytes(images);
    const imagesOnly = document.createElement("small");
    imagesOnly.textContent = "images, to compare";
    $("#size-cohort").appendChild(imagesOnly);
    // Same scale as the archive strip; transform only, with a floor so a tiny cohort still shows.
    $("#bar-cohort").style.transform = "scaleX(" + Math.min(1, Math.max(images > 0 ? 0.006 : 0, images / full)) + ")";
    // The headline is the size of what the scripts download; the archive strip is context.
    const total = state.includeMasks ? withMasks : images;
    $("#size-ratio").textContent = exact
      ? C.formatBytes(exact.bytes) + " to download"
      : "About " + C.formatBytes(total) + " to download";
    const n = state.cohort.length;
    const where = need.indices.length === 10 ? "all 10" : need.indices.length + " of the 10";
    $("#size-why").textContent =
      "The scripts fetch each scan's own folder from iPanTSMini. The standard PanTS release ships images in 10 archives; " +
      (n === 1 ? "this scan sits" : "these " + n.toLocaleString() + " scans sit") + " in " + where + " of them (" + C.formatBytes(need.bytes) + ").";

    if (exact) {
      $("#size-note").textContent = "Exact size from Hugging Face: " + C.formatBytes(exact.bytes) + " in " + exact.files.toLocaleString() + " files" + (state.includeMasks ? ", masks included." : ", images only.");
    } else {
      $("#size-note").textContent = state.includeMasks
        ? "Images about " + C.formatBytes(images) + ", masks about " + C.formatBytes(withMasks - images) + ". Estimated from scan dimensions."
        : "Images only. Estimated from scan dimensions.";
    }
    $("#check-exact").disabled = state.exactRunning || n === 0 || n > 60 || !!exact;
    if (!state.exactRunning) $("#check-exact").textContent = "Check exact size";
    if (n > 60) $("#check-exact-note").textContent = "The exact check runs for up to 60 scans. For more, run the Python script with --dry-run.";
    else if (!state.exactRunning && $("#check-exact-note").dataset.kind !== "result") $("#check-exact-note").textContent = "";
  }

  // The cohort ID comes from the scan IDs alone. The revision is a separate pin:
  // it is in the share link and the scripts, so they fetch the same files later.
  function renderPin() {
    const pinned = C.isPinned(state.revision);
    $("#pin").textContent = pinned
      ? state.revision.slice(0, 7) + (state.revisionFrom === "link" ? ", from the shared link" : ", the newest when you opened this page")
      : "not pinned: the page could not read the dataset's revision, so the scripts fetch whatever is newest";
    $("#pin").classList.toggle("is-warning", !pinned);
    $("#unpinned").hidden = pinned;
  }

  function renderWarnings(s) {
    const box = $("#leak");
    const leak = s.test > 0 && s.train > 0;
    box.hidden = !leak;
    if (leak) {
      $("#leak-text").textContent =
        "This cohort mixes " + s.test.toLocaleString() + " scans from the official PanTS test set (PanTS_00009001 to PanTS_00009901) with training scans. " +
        "If you train on them, your results on the PanTS benchmark will not be comparable.";
    }
  }

  function renderComposition(s) {
    const pct = (k) => (s.n ? Math.round((100 * k) / s.n) : 0);
    const phase = s.phases.map((p) => p.value + " " + p.count.toLocaleString()).join(", ");
    const rows = [
      ["Tumor", s.tumor.toLocaleString() + " with a pancreatic tumor, " + s.noTumor.toLocaleString() + " without"],
      ["Split", s.train.toLocaleString() + " training, " + s.test.toLocaleString() + " official test"],
      ["CT phase", phase],
      ["Recorded", "age " + pct(s.recorded.age) + "%, sex " + pct(s.recorded.sex) + "%, scanner " + pct(s.recorded.manufacturer) + "%"],
    ];
    const dl = $("#composition");
    dl.textContent = "";
    for (const [k, v] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    }
  }

  // ---------------------------------------------------------------- tabs
  function meta() {
    const bytes = C.estimateBytes(state.cohort, state.includeMasks);
    return {
      description: C.describeFilters(state.filters),
      n: state.cohort.length,
      size: C.formatBytes(bytes),
      bytes,
      cohortId: state.cohortId,
      revision: state.revision,
      includeMasks: state.includeMasks,
      created: new Date().toISOString().slice(0, 10),
    };
  }

  const TABS = {
    cases: { file: null },
    bash: { file: "download_cohort.sh", make: () => C.makeBash(state.cohort, meta()) },
    python: { file: "download_cohort.py", make: () => C.makePython(state.cohort, meta()) },
    csv: { file: "cohort.csv", make: () => C.makeCsv(state.cohort) },
    recipe: { file: "cohort.json", make: () => C.makeRecipe(state.cohort, state.filters, meta()) },
  };

  function renderTab() {
    document.querySelectorAll("[role=tab]").forEach((t) => {
      const on = t.dataset.tab === state.tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
    });
    const isCases = state.tab === "cases";
    $("#panel-cases").hidden = !isCases;
    $("#panel-code").hidden = isCases;
    if (isCases) renderCases();
    else {
      const tab = TABS[state.tab];
      $("#code").textContent = tab.make();
      $("#code-name").textContent = tab.file;
      $("#panel-code").setAttribute("aria-labelledby", "tab-" + state.tab);
    }
  }

  function renderCases() {
    const body = $("#cases-body");
    body.textContent = "";
    for (const c of state.cohort.slice(0, 10)) {
      const tr = document.createElement("tr");
      const cells = [c.id, c.split === "test" ? "Test" : "Training", c.tumor === 1 ? "Yes" : c.tumor === 0 ? "No" : "", c.phase, { M: "M", F: "F" }[c.sex] || "", c.age ?? "", c.manufacturer === "Unknown" ? "" : c.manufacturer];
      cells.forEach((v, i) => {
        const td = document.createElement("td");
        if (i === 0) {
          const a = document.createElement("a");
          a.href = C.SOURCE.viewerCase(c.id);
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = v;
          a.title = "Open in the BodyMaps viewer (needs sign-in)";
          td.appendChild(a);
        } else td.textContent = v;
        tr.appendChild(td);
      });
      body.appendChild(tr);
    }
    const more = state.cohort.length - 10;
    $("#cases-more").textContent = more > 0 ? "Showing 10 of " + state.cohort.length.toLocaleString() + ". The CSV and scripts include all of them." : "";
  }

  // --------------------------------------------------------- exact size
  // A result belongs to one cohort, one mask choice and one revision. The key is
  // taken when the check starts; if the filters change while it runs, the result
  // is dropped instead of being shown for the new cohort.
  function exactKey() {
    return state.cohortId + "|" + state.includeMasks + "|" + state.revision;
  }

  async function checkExactSize() {
    if (state.exactRunning) return;
    const key = exactKey();
    const btn = $("#check-exact");
    const note = $("#check-exact-note");
    state.exactRunning = true;
    note.textContent = "";
    note.dataset.kind = "";
    btn.disabled = true;
    const folders = C.folderArgs(state.cohort, state.includeMasks).map((f) => f.slice(0, -1));
    const revision = state.revision;
    let bytes = 0;
    let files = 0;
    let done = 0;
    const queue = folders.slice();
    async function worker() {
      while (queue.length && exactKey() === key) {
        const folder = queue.shift();
        const r = await fetch(C.SOURCE.treeUrl(folder, revision));
        if (!r.ok) throw new Error("HTTP " + r.status);
        for (const item of await r.json()) if (item.type === "file") { bytes += item.size; files += 1; }
        done += 1;
        btn.textContent = "Checking " + done + " of " + folders.length + "…";
      }
    }
    try {
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (exactKey() === key) {
        state.exact = { key, bytes, files };
      } else {
        note.textContent = "The cohort changed during the check, so that result was dropped. Check again for this cohort.";
        note.dataset.kind = "result";
      }
    } catch (err) {
      note.textContent = "Could not reach Hugging Face (" + (err.message || err) + "). The estimate still stands.";
      note.dataset.kind = "result";
    } finally {
      state.exactRunning = false;
      renderSize();
    }
  }

  // ------------------------------------------------------------- actions
  async function copy(text, button) {
    try {
      await navigator.clipboard.writeText(text);
      flash(button, "Copied");
    } catch {
      // Fallback for pages opened from disk, where the async clipboard API may be blocked.
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      flash(button, ok ? "Copied" : "Select the text and copy it");
    }
  }

  function flash(button, text) {
    const old = button.textContent;
    button.textContent = text;
    setTimeout(() => (button.textContent = old), 1400);
  }

  function downloadText(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function wire() {
    document.querySelectorAll("[data-segment]").forEach((b) => {
      b.addEventListener("click", () => setSegment(b.dataset.segment, b.dataset.value));
      // Arrow keys move the choice inside a radio group, as in a native radio set.
      b.addEventListener("keydown", (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const group = [...b.parentElement.querySelectorAll("[data-segment]")];
        const next = group[(group.indexOf(b) + step + group.length) % group.length];
        setSegment(next.dataset.segment, next.dataset.value);
        next.focus();
      });
    });
    const clearAll = () => { state.filters = { ...C.EMPTY_FILTERS }; update(); };
    $("#reset").addEventListener("click", clearAll);
    $("#empty-reset").addEventListener("click", clearAll);
    $("#exclude-test").addEventListener("click", () => setSegment("split", "train"));
    $("#masks").addEventListener("change", (e) => { state.includeMasks = e.target.checked; update(); });
    $("#check-exact").addEventListener("click", checkExactSize);

    const tabs = [...document.querySelectorAll("[role=tab]")];
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => { state.tab = t.dataset.tab; renderTab(); });
      t.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
        state.tab = next.dataset.tab;
        renderTab();
        next.focus();
      });
    });

    $("#copy-code").addEventListener("click", (e) => copy($("#code").textContent, e.currentTarget));
    $("#download-file").addEventListener("click", () => downloadText(TABS[state.tab].file, $("#code").textContent));
    $("#copy-bibtex").addEventListener("click", (e) => copy(C.CITATION, e.currentTarget));
    // Build the link from state, not location.href: pages opened from disk cannot always update the address bar.
    $("#copy-link").addEventListener("click", (e) =>
      copy(location.href.split("#")[0] + "#" + C.encodeFilters(state.filters, state.revision), e.currentTarget));
    $("#metadata-file").addEventListener("change", (e) => e.target.files[0] && loadFromFile(e.target.files[0]));

    $("#bibtex").textContent = C.CITATION;
    const lic = $("#licenses");
    for (const l of C.LICENSES) {
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = l.license;
      const a = document.createElement("a");
      a.href = l.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = l.source;
      li.append(strong, document.createTextNode(" according to the "), a);
      lic.appendChild(li);
    }
    window.addEventListener("hashchange", () => {
      const f = C.decodeFilters(location.hash);
      if (C.encodeFilters(f) !== C.encodeFilters(state.filters)) { state.filters = f; update(); }
    });
  }

  wire();
  loadFromHub();
})();

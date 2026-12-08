// xlsx-lite.js
// A small, dependency-free reader for the first worksheet of an .xlsx file.
// An .xlsx file is a ZIP archive of XML files. We read the ZIP's central
// directory, inflate the two parts we need with the browser's built-in
// DecompressionStream, and turn the sheet XML into an array of row objects
// keyed by the header row.
//
// Works in modern browsers and in Node 18+ (both have DecompressionStream,
// Blob and Response).

(function (root) {
  "use strict";

  const EOCD_SIGNATURE = 0x06054b50; // "end of central directory" record

  function readZipDirectory(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === EOCD_SIGNATURE) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("This file is not a valid .xlsx (ZIP) file.");

    const entryCount = view.getUint16(eocd + 10, true);
    let p = view.getUint32(eocd + 16, true);
    const entries = {};
    for (let k = 0; k < entryCount; k++) {
      const method = view.getUint16(p + 10, true);
      const compressedSize = view.getUint32(p + 20, true);
      const nameLength = view.getUint16(p + 28, true);
      const extraLength = view.getUint16(p + 30, true);
      const commentLength = view.getUint16(p + 32, true);
      const localHeader = view.getUint32(p + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength));
      entries[name] = { method, compressedSize, localHeader };
      p += 46 + nameLength + extraLength + commentLength;
    }
    return { view, entries };
  }

  async function readZipEntry(bytes, zip, name) {
    const entry = zip.entries[name];
    if (!entry) return null;
    const l = entry.localHeader;
    const nameLength = zip.view.getUint16(l + 26, true);
    const extraLength = zip.view.getUint16(l + 28, true);
    const start = l + 30 + nameLength + extraLength;
    const data = bytes.subarray(start, start + entry.compressedSize);
    if (entry.method === 0) return new TextDecoder().decode(data); // stored
    if (entry.method !== 8) throw new Error("Unsupported ZIP compression in " + name);
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(stream).text();
  }

  function decodeXml(text) {
    return text
      .replace(/_x000D_/g, "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&");
  }

  function parseSharedStrings(xml) {
    if (!xml) return [];
    return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
      decodeXml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""))
    );
  }

  function columnOf(ref) {
    return ref.replace(/\d+/g, "");
  }

  function parseSheet(xml, strings) {
    const rows = [];
    for (const rowMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = {};
      for (const c of rowMatch[1].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const type = (/t="(\w+)"/.exec(c[2]) || [])[1];
        const body = c[3] || "";
        let value;
        if (type === "s") value = strings[Number((/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1])];
        else if (type === "inlineStr") value = decodeXml((/<t[^>]*>([\s\S]*?)<\/t>/.exec(body) || [])[1] || "");
        else value = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
        if (value !== undefined) cells[columnOf(c[1])] = value;
      }
      rows.push(cells);
    }
    return rows;
  }

  /** Read the first worksheet. Returns { header: string[], rows: object[] }.
   *  Header names are kept exactly as written (PanTS has "tumor " with a
   *  trailing space), and each row maps header name -> cell text. */
  async function readFirstSheet(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const zip = readZipDirectory(bytes);
    const strings = parseSharedStrings(await readZipEntry(bytes, zip, "xl/sharedStrings.xml"));
    const sheetName = Object.keys(zip.entries).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0];
    if (!sheetName) throw new Error("No worksheet found in this .xlsx file.");
    const grid = parseSheet(await readZipEntry(bytes, zip, sheetName), strings);
    const headerRow = grid[0] || {};
    const columns = Object.keys(headerRow);
    const header = columns.map((col) => headerRow[col]);
    const rows = grid.slice(1).map((cells) => {
      const record = {};
      columns.forEach((col) => { record[headerRow[col]] = cells[col]; });
      return record;
    });
    return { header, rows };
  }

  const api = { readFirstSheet };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.XlsxLite = api;
})(typeof window !== "undefined" ? window : globalThis);

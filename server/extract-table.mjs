import { createRequire } from "node:module";
import { posix } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import JSZip from "jszip";

const maxText = 200_000;
const maxRows = 20_000;
const maxColumns = 16_384;
const maxSheets = 32;
const maxPartBytes = 4 * 1024 * 1024;
const maxTotalBytes = 12 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function assert(ok) {
  if (!ok) throw new Error("Invalid or oversized table");
}

function singleLine(value) {
  return value.replace(/[\\\r\n\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, c =>
    c === "\\" ? "\\\\" : c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" :
      "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

function table() {
  const lines = [];
  let length = 0;
  let header = "";
  const append = line => {
    length += line.length + Number(!!lines.length);
    assert(length <= maxText);
    lines.push(line);
  };
  return {
    sheet(label) { header = label; },
    cell(address, value) {
      if (!value.trim()) return;
      if (header) { append(header); header = ""; }
      append(`[[${address}]] ${singleLine(value)}`);
    },
    text() { return lines.join("\n"); },
  };
}

function columnName(col) {
  let name = "";
  while (col) {
    col--;
    name = String.fromCharCode(65 + col % 26) + name;
    col = Math.floor(col / 26);
  }
  return name;
}

export function extractCsv(bytes) {
  const input = utf8.decode(bytes);
  assert(!input.includes("\0"));
  const out = table();
  out.sheet("[[CSV]]");
  let row = 1, col = 1, i = 0;
  while (i < input.length) {
    assert(row <= maxRows && col <= maxColumns);
    let value;
    if (input[i] === '"') {
      const parts = [];
      let start = ++i;
      for (;;) {
        i = input.indexOf('"', start);
        assert(i !== -1);
        parts.push(input.slice(start, i++));
        if (input[i] !== '"') break;
        parts.push('"');
        start = ++i;
      }
      value = parts.join("");
    } else {
      const start = i;
      while (i < input.length && !",\r\n".includes(input[i])) {
        assert(input[i] !== '"');
        i++;
      }
      value = input.slice(start, i);
    }
    out.cell(columnName(col) + row, value);
    if (i === input.length) break;
    if (input[i] === ",") {
      assert(++col <= maxColumns);
      i++;
    } else {
      assert(input[i] === "\r" || input[i] === "\n");
      if (input[i++] === "\r" && input[i] === "\n") i++;
      row++;
      col = 1;
    }
  }
  return { text: out.text(), notes: [
    "CSV按UTF-8及逗号分隔解析，用原表单元格坐标定位；空白单元格省略，换行等控制字符转义，不执行公式。",
  ] };
}

function checkZipDirectory(bytes) {
  // Restrict input to ordinary single-disk ZIPs and bound entry allocation
  // before passing the archive to JSZip. XLSX uploads do not need ZIP64.
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65_535);
  while (end >= min && (bytes.readUInt32LE(end) !== 0x06054b50 ||
    bytes.readUInt16LE(end + 20) !== bytes.length - end - 22)) end--;
  assert(end >= min);
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  assert(count > 0 && count <= 2_048 && bytes.readUInt32LE(end + 4) === 0 &&
    bytes.readUInt16LE(end + 8) === count && at + bytes.readUInt32LE(end + 12) === end);
  const names = new Set();
  for (let i = 0; i < count; i++) {
    assert(at + 46 <= end && bytes.readUInt32LE(at) === 0x02014b50);
    const nameEnd = at + 46 + bytes.readUInt16LE(at + 28);
    const next = nameEnd + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    assert(next <= end);
    const name = bytes.toString("utf8", at + 46, nameEnd);
    assert(name && !name.startsWith("/") && !name.includes("\\") && !name.includes("\0") &&
      !name.split("/").some(part => part === "." || part === "..") && !names.has(name));
    names.add(name);
    at = next;
  }
  assert(at === end);
}

async function zipXmlReader(bytes) {
  checkZipDirectory(bytes);
  const zip = await JSZip.loadAsync(bytes);
  let remaining = maxTotalBytes;
  return name => {
    const entry = zip.file(name);
    assert(entry?.unsafeOriginalName === name);
    // JSZip's public async() buffers the whole inflated member. Use the
    // compressed member JSZip located and bound actual output in native zlib,
    // independently of the size declared by the archive.
    const data = entry._data;
    const cap = Math.min(maxPartBytes, remaining);
    assert(data?.compressedContent instanceof Uint8Array &&
      Number.isInteger(data.uncompressedSize) && data.uncompressedSize > 0 && data.uncompressedSize <= cap);
    const method = data.compression.magic;
    assert(method === "\x00\x00" || method === "\x08\x00");
    const plain = method === "\x00\x00" ? data.compressedContent :
      inflateRawSync(data.compressedContent, { maxOutputLength: data.uncompressedSize });
    assert(plain.byteLength === data.uncompressedSize && crc32(plain) === data.crc32 >>> 0);
    remaining -= plain.byteLength;
    return utf8.decode(plain);
  };
}

const sheetsNs = new Set([
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  "http://purl.oclc.org/ooxml/spreadsheetml/main",
]);
const officeRelNs = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  "http://purl.oclc.org/ooxml/officeDocument/relationships",
]);
const packageRelNs = new Set(["http://schemas.openxmlformats.org/package/2006/relationships"]);
const require = createRequire(import.meta.url);
// Use the SAX parser already installed by the locked docx → xml-js dependency
// chain, resolving relative to those packages so package hoisting isn't needed.
const sax = () => createRequire(createRequire(require.resolve("docx")).resolve("xml-js"))("sax");

function xml(source, root, namespaces, visitor = {}) {
  const parser = sax().parser(true, { xmlns: true });
  const stack = [];
  let count = 0;
  let namespace;
  parser.onerror = error => { throw error; };
  parser.ondoctype = parser.onsgmldeclaration = () => assert(false);
  parser.onopentag = tag => {
    assert(++count <= 120_000 && stack.length < 48);
    if (!stack.length) {
      assert(!namespace && tag.local === root && namespaces.has(tag.uri));
      namespace = tag.uri;
    }
    stack.push(tag);
    if (tag.uri === namespace) visitor.open?.(tag, stack, namespace);
  };
  parser.onclosetag = () => {
    const tag = stack.at(-1);
    if (tag.uri === namespace) visitor.close?.(tag, stack, namespace);
    stack.pop();
  };
  parser.ontext = parser.oncdata = text => visitor.text?.(text, stack, namespace);
  parser.write(source).close();
  assert(namespace);
}

function pathIs(stack, namespace, ...path) {
  return stack.length === path.length && stack.every((tag, i) =>
    tag.local === path[i] && tag.uri === namespace);
}

function attr(tag, local, namespaces = new Set([""])) {
  return Object.values(tag.attributes).find(a => a.local === local && namespaces.has(a.uri))?.value;
}

function relType(rel, suffix) {
  return rel && [...officeRelNs].some(uri => rel.type === `${uri}/${suffix}`);
}

function target(rel) {
  assert(!rel.mode || rel.mode === "Internal");
  assert(/^[a-zA-Z0-9._/-]+$/.test(rel.target));
  const path = posix.resolve("/xl", rel.target);
  assert(path.startsWith("/xl/"));
  return path.slice(1);
}

function richText(stack, namespace, base) {
  return pathIs(stack, namespace, ...base, "t") ||
    pathIs(stack, namespace, ...base, "r", "t");
}

const excelEscapes = value => value.replace(/_x([\da-f]{4})_/gi, (_all, code) =>
  String.fromCharCode(parseInt(code, 16)));

function readSharedStrings(source) {
  const result = [];
  let parts = [];
  xml(source, "sst", sheetsNs, {
    close(_tag, stack, ns) {
      if (pathIs(stack, ns, "sst", "si")) {
        result.push(excelEscapes(parts.join("")));
        parts = [];
      }
    },
    text(text, stack, ns) {
      if (richText(stack, ns, ["sst", "si"])) parts.push(text);
    },
  });
  return result;
}

function readSheet(source, out, getStrings) {
  const rowPath = ["worksheet", "sheetData", "row"];
  const cellPath = [...rowPath, "c"];
  let row = 0, col = 0, rowCount = 0;
  let cell = null;
  xml(source, "worksheet", sheetsNs, {
    open(tag, stack, ns) {
      if (pathIs(stack, ns, ...rowPath)) {
        const number = attr(tag, "r") ?? String(row + 1);
        assert(/^[1-9]\d{0,6}$/.test(number) && +number > row && +number <= 1_048_576 &&
          ++rowCount <= maxRows);
        row = +number;
        col = 0;
      } else if (pathIs(stack, ns, ...cellPath)) {
        const coordinate = attr(tag, "r") ?? `${columnName(col + 1)}${row}`;
        const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(coordinate);
        assert(match && +match[2] === row);
        const column = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
        assert(column > col && column <= maxColumns);
        col = column;
        cell = { coordinate, type: attr(tag, "t") ?? "n", value: [], formula: false, values: 0 };
      } else if (cell && pathIs(stack, ns, ...cellPath, "f")) cell.formula = true;
      else if (cell && pathIs(stack, ns, ...cellPath, "v")) assert(++cell.values === 1);
    },
    close(_tag, stack, ns) {
      if (!pathIs(stack, ns, ...cellPath)) return;
      const { coordinate, type, value, formula } = cell;
      cell = null;
      if (formula || type === "e") return;
      const raw = value.join("");
      if (!raw) return;
      if (type === "s") {
        const strings = getStrings();
        assert(/^\d+$/.test(raw) && +raw < strings.length);
        out.cell(coordinate, strings[+raw]);
      } else if (type === "b") {
        assert(raw === "0" || raw === "1");
        out.cell(coordinate, raw === "1" ? "TRUE" : "FALSE");
      } else if (type === "n") {
        assert(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw));
        out.cell(coordinate, raw);
      } else if (["inlineStr", "str", "d"].includes(type)) {
        out.cell(coordinate, type === "d" ? raw : excelEscapes(raw));
      } else assert(false);
    },
    text(text, stack, ns) {
      if (!cell || cell.formula) return;
      if (cell.type === "inlineStr" ? richText(stack, ns, [...cellPath, "is"]) :
        pathIs(stack, ns, ...cellPath, "v")) cell.value.push(text);
    },
  });
}

export async function extractXlsx(bytes) {
  const read = await zipXmlReader(bytes);
  const relations = new Map();
  const sheets = [];
  xml(read("xl/_rels/workbook.xml.rels"), "Relationships", packageRelNs, {
    open(tag, stack, ns) {
      if (pathIs(stack, ns, "Relationships", "Relationship")) {
        const id = attr(tag, "Id");
        const rel = { target: attr(tag, "Target"), mode: attr(tag, "TargetMode"), type: attr(tag, "Type") };
        assert(id && rel.type && rel.target && !relations.has(id));
        relations.set(id, rel);
      }
    },
  });
  xml(read("xl/workbook.xml"), "workbook", sheetsNs, {
    open(tag, stack, ns) {
      if (!pathIs(stack, ns, "workbook", "sheets", "sheet")) return;
      const name = attr(tag, "name");
      const id = attr(tag, "id", officeRelNs);
      const state = attr(tag, "state") ?? "visible";
      assert(name && name.length <= 31 && id && sheets.length < maxSheets &&
        !sheets.some(s => s.name === name || s.id === id) &&
        ["visible", "hidden", "veryHidden"].includes(state));
      sheets.push({ id, name, state });
    },
  });
  let strings;
  const getStrings = () => {
    if (!strings) {
      const entries = [...relations.values()].filter(rel => relType(rel, "sharedStrings"));
      assert(entries.length === 1);
      strings = readSharedStrings(read(target(entries[0])));
    }
    return strings;
  };
  const out = table();
  const seen = new Set();
  for (const sheet of sheets) {
    const rel = relations.get(sheet.id);
    assert(rel);
    if (sheet.state !== "visible" || !relType(rel, "worksheet") || rel.mode === "External") continue;
    const name = target(rel);
    assert(!seen.has(name));
    seen.add(name);
    out.sheet(`[[工作表 "${singleLine(sheet.name).replace(/"/g, '\\"')}"]]`);
    readSheet(read(name), out, getStrings);
  }
  return { text: out.text(), notes: [
    "XLSX按可见工作表及原表单元格坐标提取存储值；空白、错误、公式及其缓存值、隐藏工作表、图表与外部链接不读取。",
    "日期与数字不套用显示格式（日期可能为序列值）；换行等控制字符转义，不支持加密或 ZIP64 工作簿。",
  ] };
}

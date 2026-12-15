// Fastest Nested JSON Flattener to Dotted CSV — Node 22, stdlib only.
// One JSON.parse; column paths interned in a trie keyed by single keys, so a
// repeated path costs one dictionary lookup per key instead of building and
// hashing the whole dotted name. A name registry unifies a dotted key
// ({"a.b":1}) with the nested path ({"a":{"b":2}}) into one column.
// Cells are converted to final CSV text once, stored sparse, then emitted
// either as a dense array join or as sparse comma runs, whichever the
// table's density favours. Output is built as a rope of pieces.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const NEEDS_QUOTE = /[",\n\r]/;
function quote(s) {
  if (!NEEDS_QUOTE.test(s)) return s;
  return '"' + (s.indexOf('"') === -1 ? s : s.replaceAll('"', '""')) + '"';
}

const names = []; // column id -> dotted name
const registry = Object.create(null); // dotted name -> column id
const cellCols = []; // column id per stored cell
const cellText = []; // final CSV text per stored cell
const rowStart = [0]; // first cell index of each row
let nCells = 0;

// Trie node: [dottedName, columnIdOrMinusOne, childrenByKey]
function walk(obj, node) {
  const kids = node[2];
  for (const k in obj) {
    const v = obj[k];
    let child = kids[k];
    if (child === undefined) {
      child = [node[0] === '' ? k : node[0] + '.' + k, -1, Object.create(null)];
      kids[k] = child;
    }
    const t = typeof v;
    if (t === 'object' && v !== null && !Array.isArray(v)) {
      walk(v, child);
    } else {
      let id = child[1];
      if (id < 0) {
        const full = child[0];
        id = registry[full];
        if (id === undefined) {
          id = names.length;
          registry[full] = id;
          names.push(full);
        }
        child[1] = id;
      }
      cellCols[nCells] = id;
      if (t === 'string') {
        cellText[nCells] = NEEDS_QUOTE.test(v)
          ? '"' + (v.indexOf('"') === -1 ? v : v.replaceAll('"', '""')) + '"'
          : v;
      } else if (t === 'object') {
        cellText[nCells] = v === null ? '' : quote(JSON.stringify(v));
      } else {
        cellText[nCells] = String(v); // number (JSON.stringify form) or boolean
      }
      nCells++;
    }
  }
}

const inName = readdirSync('/input')[0];
const rows = JSON.parse(readFileSync('/input/' + inName, 'utf8'));
const root = ['', -1, Object.create(null)];
for (let i = 0; i < rows.length; i++) {
  walk(rows[i], root);
  rowStart.push(nCells);
}

const nCols = names.length;
const nRows = rows.length;
const sorted = names.slice().sort(); // JS default order: UTF-16 code units
const posOf = new Int32Array(nCols);
for (let p = 0; p < nCols; p++) posOf[registry[sorted[p]]] = p;

// Header by hand: a map callback per column is wasted work when most
// column names need no quoting.
let out = '';
for (let p = 0; p < nCols; p++) out += (p === 0 ? '' : ',') + quote(sorted[p]);
out += '\n';
const avgCells = nRows === 0 ? 0 : nCells / nRows;
if (nCols === 0) {
  for (let i = 0; i < nRows; i++) out += '\n';
} else if (avgCells * 5 >= nCols) {
  // Dense table: reusable row array, native join.
  const row = new Array(nCols).fill('');
  for (let r = 0; r < nRows; r++) {
    const a = rowStart[r], b = rowStart[r + 1];
    for (let i = a; i < b; i++) row[posOf[cellCols[i]]] = cellText[i];
    out += row.join(',') + '\n';
    for (let i = a; i < b; i++) row[posOf[cellCols[i]]] = '';
  }
} else {
  // Sparse table: pack (position, cell index) into one integer, native
  // typed-array sort per row, then comma runs between present cells.
  const commas = [''];
  for (let i = 1; i <= nCols; i++) commas.push(commas[i - 1] + ',');
  let maxCells = 0;
  for (let r = 0; r < nRows; r++) {
    const k = rowStart[r + 1] - rowStart[r];
    if (k > maxCells) maxCells = k;
  }
  if (nCols < 2048 && nCells < 1048576) {
    const packed = new Int32Array(maxCells);
    for (let r = 0; r < nRows; r++) {
      const a = rowStart[r], b = rowStart[r + 1], k = b - a;
      if (k === 0) { out += commas[nCols - 1] + '\n'; continue; }
      for (let i = 0; i < k; i++) packed[i] = (posOf[cellCols[a + i]] << 20) | (a + i);
      const seg = packed.subarray(0, k);
      seg.sort();
      let prev = 0;
      for (let i = 0; i < k; i++) {
        const p = seg[i] >> 20;
        out += commas[p - prev] + cellText[seg[i] & 1048575];
        prev = p;
      }
      out += commas[nCols - 1 - prev] + '\n';
    }
  } else {
    const packed = new Float64Array(maxCells);
    const SCALE = nCells + 1;
    for (let r = 0; r < nRows; r++) {
      const a = rowStart[r], b = rowStart[r + 1], k = b - a;
      if (k === 0) { out += commas[nCols - 1] + '\n'; continue; }
      for (let i = 0; i < k; i++) packed[i] = posOf[cellCols[a + i]] * SCALE + (a + i);
      const seg = packed.subarray(0, k);
      seg.sort();
      let prev = 0;
      for (let i = 0; i < k; i++) {
        const p = Math.floor(seg[i] / SCALE);
        out += commas[p - prev] + cellText[seg[i] - p * SCALE];
        prev = p;
      }
      out += commas[nCols - 1 - prev] + '\n';
    }
  }
}

const outName = inName.endsWith('.in') ? inName.slice(0, -3) + '.out' : inName + '.out';
writeFileSync('/output/' + outName, out);

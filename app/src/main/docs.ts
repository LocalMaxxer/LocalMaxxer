import { BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import { pdfText } from './pdf.js';

export interface DocResult {
  ok: boolean;
  text: string;
  title: string;
  model?: string;
  path?: string;
  added?: number;
  removed?: number;
}

const UI_MAX = 20_000;

function readZip(buf: Buffer): Map<string, () => Buffer> {
  const out = new Map<string, () => Buffer>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a valid Office file (no zip directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    out.set(name, () => {
      const ln = buf.readUInt16LE(local + 26);
      const le = buf.readUInt16LE(local + 28);
      const start = local + 30 + ln + le;
      const data = buf.subarray(start, start + csize);
      return method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data);
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function writeZip(files: [string, string][]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const raw = Buffer.from(content, 'utf8');
    const data = zlib.deflateRawSync(raw);
    const nameB = Buffer.from(name, 'utf8');
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(0x00210000, 10);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameB.length, 26);
    parts.push(lh, nameB, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(0x00210000, 12);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameB.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameB);
    offset += 30 + nameB.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

const unxml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_m, d) => String.fromCodePoint(parseInt(d, 16))).replace(/&amp;/g, '&');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function docxText(z: Map<string, () => Buffer>): string {
  const xml = z.get('word/document.xml')?.().toString('utf8');
  if (!xml) throw new Error('this .docx has no document body');
  const body = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (tbl) =>
    `<w:p><w:r><w:t>${esc(
      Array.from(tbl.matchAll(/<w:tr[\s>][\s\S]*?<\/w:tr>/g))
        .map((tr) => `| ${Array.from(tr[0].matchAll(/<w:tc[\s>][\s\S]*?<\/w:tc>/g)).map((tc) => unxml(Array.from(tc[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)).map((m) => m[1]).join('')).trim()).join(' | ')} |`)
        .join('\n'),
    )}</w:t></w:r></w:p>`,
  );
  const out: string[] = [];
  for (const p of body.matchAll(/<w:p[\s>][\s\S]*?<\/w:p>/g)) {
    const x = p[0];
    const style = /<w:pStyle w:val="([^"]+)"/.exec(x)?.[1] ?? '';
    const text = unxml(
      x.replace(/<w:tab\/>/g, '<w:t>\t</w:t>').replace(/<w:br\/>/g, '<w:t>\n</w:t>').match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g)?.map((t) => t.replace(/<[^>]+>/g, '')).join('') ?? '',
    );
    const h = /^(?:Heading|heading)(\d)$/.exec(style)?.[1] ?? (style === 'Title' ? '1' : '');
    const list = /<w:numPr>/.test(x);
    out.push(h ? `${'#'.repeat(Number(h))} ${text}` : list ? `- ${text}` : text);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function colIndex(ref: string): number {
  const m = /^([A-Z]+)/.exec(ref);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function csvCell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function xlsxText(z: Map<string, () => Buffer>): string {
  const shared: string[] = [];
  const ss = z.get('xl/sharedStrings.xml')?.().toString('utf8') ?? '';
  for (const si of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(unxml(Array.from(si[1].matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)).map((m) => m[1]).join('')));
  const wb = z.get('xl/workbook.xml')?.().toString('utf8') ?? '';
  const rels = z.get('xl/_rels/workbook.xml.rels')?.().toString('utf8') ?? '';
  const target = new Map<string, string>();
  for (const r of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(r[0])?.[1];
    const t = /Target="([^"]+)"/.exec(r[0])?.[1];
    if (id && t) target.set(id, t.replace(/^\/?xl\//, ''));
  }
  const sheets = Array.from(wb.matchAll(/<sheet\b[^>]*>/g)).map((s) => ({ name: unxml(/name="([^"]+)"/.exec(s[0])?.[1] ?? 'Sheet'), file: `xl/${target.get(/r:id="([^"]+)"/.exec(s[0])?.[1] ?? '') ?? ''}` }));
  const out: string[] = [];
  for (const s of sheets) {
    const xml = z.get(s.file)?.().toString('utf8');
    if (!xml) continue;
    out.push(`## Sheet: ${s.name}`);
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const inner = c[2] ?? '';
        const i = colIndex(/r="([^"]+)"/.exec(attrs)?.[1] ?? '');
        const t = /t="([^"]+)"/.exec(attrs)?.[1];
        const v = /<v>([^<]*)<\/v>/.exec(inner)?.[1];
        let val = '';
        if (t === 's' && v !== undefined) val = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') val = unxml(Array.from(inner.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)).map((m) => m[1]).join(''));
        else if (v !== undefined) val = unxml(v);
        while (cells.length < i) cells.push('');
        cells[i] = csvCell(val);
      }
      out.push(cells.join(','));
    }
    out.push('');
  }
  return out.join('\n').trim();
}

function pptxText(z: Map<string, () => Buffer>): string {
  const slides = Array.from(z.keys()).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  return slides
    .map((k, i) => {
      const xml = z.get(k)!().toString('utf8');
      const paras = Array.from(xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)).map((p) => unxml(Array.from(p[1].matchAll(/<a:t>([^<]*)<\/a:t>/g)).map((m) => m[1]).join(''))).filter((s) => s.trim());
      return `## Slide ${i + 1}\n${paras.join('\n')}`;
    })
    .join('\n\n');
}

function odtText(z: Map<string, () => Buffer>): string {
  const xml = z.get('content.xml')?.().toString('utf8') ?? '';
  return Array.from(xml.matchAll(/<text:(p|h)\b[^>]*>([\s\S]*?)<\/text:\1>/g)).map((m) => unxml(m[2].replace(/<text:tab\/>/g, '\t').replace(/<[^>]+>/g, ''))).join('\n');
}

function window_(text: string, offset?: number, limit?: number, room = 40_000): { body: string; note: string } {
  const lines = text.split('\n');
  const s = Math.max(0, (offset ?? 1) - 1);
  const last = Math.min(lines.length, s + (limit ?? lines.length));
  let e = s;
  for (let size = 0; e < last; e++) {
    size += lines[e].length + 1;
    if (size > room && e > s) break;
  }
  const more = e < lines.length ? `\n… ${lines.length - e} more lines. Read again with offset=${e + 1}.` : '';
  return { body: lines.slice(s, e).join('\n'), note: more };
}

export function docPlainText(file: string): string | null {
  try {
    const ext = path.extname(file).toLowerCase();
    const buf = fs.readFileSync(file);
    if (ext === '.pdf') return pdfText(buf).text || null;
    const z = readZip(buf);
    const t = ext === '.docx' ? docxText(z) : ext === '.xlsx' || ext === '.xlsm' ? xlsxText(z) : ext === '.pptx' ? pptxText(z) : ext === '.odt' ? odtText(z) : '';
    return t || null;
  } catch {
    return null;
  }
}

function plain(b: Buffer): string | null {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le', 2);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.toString('utf8', 3);
  if (b.subarray(0, 4096).includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}

function readMany(pattern: string, offset = 1, limit = 1000, room = 40_000): DocResult {
  const dir = path.dirname(pattern);
  const like = new RegExp(`^${path.basename(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  if (dir.includes('*') || !fs.existsSync(dir)) return { ok: false, text: `The folder ${dir} does not exist. A pattern works only for the file name, for example folder/*.txt.`, title: 'Folder not found' };
  const names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && like.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!names.length) return { ok: false, text: `No file in ${dir} matches ${path.basename(pattern)}.`, title: 'No matching files' };
  const out: string[] = [];
  let size = 0;
  let i = Math.max(0, offset - 1);
  const first = i;
  for (; i < names.length && i - first < limit; i++) {
    const file = path.join(dir, names[i]);
    let text: string;
    try {
      if (/\.(docx|xlsx|xlsm|pptx|odt|pdf)$/i.test(names[i])) {
        const r = readDoc(file, undefined, undefined, room);
        text = r.ok ? r.text : `(${r.text})`;
      } else text = plain(fs.readFileSync(file)) ?? '(not a text file)';
    } catch {
      text = '(damaged: this file cannot be opened)';
    }
    text = text.trim() || '(empty)';
    const most = Math.max(1500, Math.floor(room / 6));
    const part = `### ${names[i]}\n${text.length > most ? `${text.slice(0, most)}\n… ${text.length - most} more characters in this file` : text}`;
    if (size + part.length > room && i > first) break;
    size += part.length + 2;
    out.push(part);
  }
  const more = i < names.length ? `\n\n[These are files ${first + 1} to ${i} of ${names.length}. For the next ones read the same pattern with offset=${i + 1}.]` : `\n\n[These are all ${names.length} files.]`.replace('all 1 files', 'the only file');
  const body = out.join('\n\n');
  return { ok: true, text: body.slice(0, UI_MAX), model: body + more, title: `Read ${i - first} files`, path: dir };
}

export function readDoc(file: string, offset?: number, limit?: number, room?: number): DocResult {
  if (/[*?]/.test(path.basename(file)) && !fs.existsSync(file)) return readMany(file, offset, limit, room);
  const ext = path.extname(file).toLowerCase();
  const name = path.basename(file);
  if (!fs.existsSync(file)) return { ok: false, text: `File not found: ${file}`, title: `${name} not found` };
  const buf = fs.readFileSync(file);
  let text: string;
  if (ext === '.pdf') {
    const p = pdfText(buf);
    text = p.text;
    if (p.locked) return { ok: false, text: 'This PDF is locked with a password, so it cannot be read without it.', title: `${name} is locked` };
    if (!p.readable) return { ok: false, text: 'This file is damaged: it has no readable PDF pages in it.', title: `${name} is damaged` };
    if (!text) return { ok: false, text: `This PDF has ${p.pages} page${p.pages === 1 ? '' : 's'} but no text in it. Its pages are most likely pictures, for example a scan.`, title: `No text in ${name}` };
  } else {
    const z = readZip(buf);
    text = ext === '.docx' ? docxText(z) : ext === '.xlsx' || ext === '.xlsm' ? xlsxText(z) : ext === '.pptx' ? pptxText(z) : ext === '.odt' ? odtText(z) : '';
  }
  const w = window_(text, offset, limit, room);
  const lines = text.split('\n').length;
  return { ok: true, text: w.body.slice(0, UI_MAX), model: `${file} (${lines} lines of text):\n${w.body}${w.note}`, title: `Read ${name} · ${lines} lines`, path: file };
}

function inline(s: string): string {
  const parts: string[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const run = (t: string, props = '') => parts.push(`<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`);
  while ((m = re.exec(s))) {
    if (m.index > last) run(s.slice(last, m.index));
    const x = m[0];
    if (x.startsWith('**')) run(x.slice(2, -2), '<w:b/>');
    else if (x.startsWith('`')) run(x.slice(1, -1), '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>');
    else run(x.slice(1, -1), '<w:i/>');
    last = m.index + x.length;
  }
  if (last < s.length) run(s.slice(last));
  return parts.join('');
}

function buildDocx(md: string): Buffer {
  const out: string[] = [];
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let code = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^```/.test(l)) {
      code = !code;
      continue;
    }
    if (code) {
      out.push(`<w:p><w:pPr><w:pStyle w:val="Code"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr><w:t xml:space="preserve">${esc(l)}</w:t></w:r></w:p>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
        i++;
      }
      i--;
      out.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('')}</w:tblBorders></w:tblPr>${rows.map((r, ri) => `<w:tr>${r.map((c) => `<w:tc><w:p>${ri === 0 ? inline(`**${c}**`) : inline(c)}</w:p></w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(l);
    if (h) {
      out.push(`<w:p><w:pPr><w:pStyle w:val="Heading${h[1].length}"/></w:pPr>${inline(h[2])}</w:p>`);
      continue;
    }
    const b = /^\s*[-*+]\s+(.*)$/.exec(l);
    if (b) {
      out.push(`<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:ind w:left="360" w:hanging="240"/></w:pPr>${inline(`• ${b[1]}`)}</w:p>`);
      continue;
    }
    const n = /^\s*(\d+)[.)]\s+(.*)$/.exec(l);
    if (n) {
      out.push(`<w:p><w:pPr><w:ind w:left="360" w:hanging="300"/></w:pPr>${inline(`${n[1]}. ${n[2]}`)}</w:p>`);
      continue;
    }
    out.push(l.trim() ? `<w:p>${inline(l)}</w:p>` : '<w:p/>');
  }
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const heading = (n: number, size: number) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  return writeZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${heading(1, 36)}${heading(2, 30)}${heading(3, 26)}<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style></w:styles>`],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${out.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`],
  ]);
}

function parseCsv(text: string): string[][] {
  const delim = text.split('\n')[0].includes('\t') && !text.split('\n')[0].includes(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function colName(i: number): string {
  let s = '';
  for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

function buildXlsx(csv: string): Buffer {
  const rows = parseCsv(csv.replace(/^﻿/, ''));
  const sheet = rows
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
      const ref = `${colName(ci)}${ri + 1}`;
      const t = v.trim();
      if (t !== '' && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(t) && !/^0\d/.test(t)) return `<c r="${ref}"${ri === 0 ? ' s="1"' : ''}><v>${t}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${ri === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    }).join('')}</row>`)
    .join('');
  const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  return writeZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${S} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet ${S}><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${S}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>${sheet}</sheetData></worksheet>`],
  ]);
}

function mdHtml(md: string): string {
  const body = md
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((blk) => {
      const h = /^(#{1,3})\s+(.*)$/.exec(blk);
      if (h) return `<h${h[1].length}>${esc(h[2])}</h${h[1].length}>`;
      if (/^```/.test(blk)) return `<pre>${esc(blk.replace(/^```\w*\n?|```$/g, ''))}</pre>`;
      if (/^\s*[-*+]\s/.test(blk)) return `<ul>${blk.split('\n').map((l) => `<li>${esc(l.replace(/^\s*[-*+]\s+/, ''))}</li>`).join('')}</ul>`;
      return `<p>${esc(blk).replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  return `<!doctype html><meta charset="utf-8"><style>body{font:11pt/1.5 "Segoe UI",Calibri,sans-serif;color:#111;margin:0}h1{font-size:20pt}h2{font-size:15pt}h3{font-size:12.5pt}pre{background:#f4f4f4;padding:8px;font:9.5pt Consolas,monospace;white-space:pre-wrap}</style>${body}`;
}

async function buildPdf(md: string): Promise<Buffer> {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false, offscreen: true } });
  try {
    await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(mdHtml(md))}`);
    return await w.webContents.printToPDF({ pageSize: 'A4', margins: { top: 0.7, bottom: 0.7, left: 0.7, right: 0.7 }, printBackground: true });
  } finally {
    w.destroy();
  }
}

export async function writeDoc(file: string, content: string): Promise<DocResult> {
  const ext = path.extname(file).toLowerCase();
  const name = path.basename(file);
  const existed = fs.existsSync(file);
  let buf: Buffer;
  if (ext === '.docx') buf = buildDocx(content);
  else if (ext === '.xlsx') buf = buildXlsx(content);
  else if (ext === '.pdf') buf = await buildPdf(content);
  else return { ok: false, text: `Writing ${ext} files is not supported. Write .docx (markdown), .xlsx (CSV), .pdf (markdown), or a text format instead.`, title: `Cannot write ${ext}` };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  const lines = content.split('\n').length;
  return { ok: true, text: content.slice(0, UI_MAX), model: `${existed ? 'Overwrote' : 'Created'} ${file} (${(buf.length / 1024).toFixed(0)} KB).`, title: `${existed ? 'Rewrote' : 'Created'} ${name}`, path: file, added: lines, removed: 0 };
}

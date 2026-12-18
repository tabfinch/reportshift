// Reading back what ReportShift produces: the text of a PDF (through pdf.js, a test-only dependency) and the
// parts of an XLSX workbook (a ZIP archive).
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { crc32 } from '../../src/zip.mjs';

// One string per page, words joined by single spaces.
export async function pdfPages(buffer) {
  const task = getDocument({ data: new Uint8Array(buffer), disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      pages.push(content.items.map(it => it.str).join(' ').replace(/\s+/g, ' ').trim());
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

// Every picture in the order it is drawn, with a fingerprint: two panels that look the same share one.
export async function pdfPictures(buffer) {
  const task = getDocument({ data: new Uint8Array(buffer), disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pictures = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { fnArray, argsArray } = await page.getOperatorList();
      for (let k = 0; k < fnArray.length; k++) {
        if (fnArray[k] !== OPS.paintImageXObject) continue;
        const [id] = argsArray[k];
        const image = await new Promise(resolve => (id.startsWith('g_') ? page.commonObjs : page.objs).get(id, resolve));
        pictures.push({ hash: createHash('sha1').update(image.data).digest('hex'), data: image.data, channels: image.data.length / (image.width * image.height) });
      }
    }
    return pictures;
  } finally {
    await task.destroy();
  }
}

export function showsColour({ data, channels }, rgb) {
  for (let i = 0; i < data.length; i += channels) if (rgb.every((v, k) => Math.abs(data[i + k] - v) < 6)) return true;
  return false;
}

// { name: Buffer } for every entry; checks each entry's CRC as a reader would.
export function unzip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('Not a ZIP archive');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('Broken central directory');
    const method = buf.readUInt16LE(off + 10);
    const crc = buf.readUInt32LE(off + 16);
    const size = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    const raw = method === 8 ? inflateRawSync(data) : Buffer.from(data);
    if (crc32(raw) !== crc) throw new Error(`CRC mismatch in ${name}`);
    files[name] = raw;
    off += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

// Sheet names and cell texts of a workbook written by tables.mjs (inline strings and numbers).
export function readXlsx(buf) {
  const files = unzip(buf);
  const names = [...files['xl/workbook.xml'].toString('utf8').matchAll(/<sheet name="([^"]*)"/g)].map(m => m[1].replace(/&amp;/g, '&'));
  const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const sheets = names.map((name, i) => {
    const x = files[`xl/worksheets/sheet${i + 1}.xml`].toString('utf8');
    const rows = [...x.matchAll(/<row [^>]*>(.*?)<\/row>/g)].map(r => [...r[1].matchAll(/<c [^>]*?(?:\/>|>(.*?)<\/c>)/g)].map(c => {
      const t = /<t[^>]*>(.*?)<\/t>/.exec(c[1] || '');
      if (t) return unxml(t[1]);
      const v = /<v>(.*?)<\/v>/.exec(c[1] || '');
      return v ? Number(v[1]) : null;
    }));
    return { name, rows };
  });
  return { files, sheets };
}

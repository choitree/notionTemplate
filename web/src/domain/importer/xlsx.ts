/**
 * 엑셀 파일 읽기 (가벼운 자체 구현)
 *  - .xlsx: zip(fflate) 안의 XML에서 첫 번째 시트를 행 배열로. 날짜 서식 셀은 'YYYY-MM-DD'
 *  - HTML 표를 .xls 확장자로 내려주는 사이트도 지원
 *  - 옛 바이너리 .xls(Excel 97-2003)는 안내 메시지
 */
import { unzipSync } from 'fflate';
import { decodeText } from './text';

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unescapeXml = (s: string): string =>
  String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e.toLowerCase()] ?? m;
  });
const utf8 = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);

export type FileKind = 'xlsx' | 'xls-binary' | 'html' | 'text';

export function sniff(bytes: Uint8Array): FileKind {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'xlsx';
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return 'xls-binary';
  const head = new TextDecoder('utf-8').decode(bytes.slice(0, 2048)).toLowerCase();
  if (/<table|<html|<\?xml[\s\S]*urn:schemas-microsoft-com:office:spreadsheet/.test(head)) return 'html';
  return 'text';
}

const colIndex = (ref: string): number => {
  const letters = ref.match(/^[A-Z]+/i);
  if (!letters) return -1;
  let n = 0;
  for (const ch of letters[0].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};
const attr = (s: string, name: string): string | null => s.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? null;
const textOf = (xml: string): string =>
  unescapeXml(
    xml
      .replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '')
      .match(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)
      ?.map((t) => t.replace(/<[^>]+>/g, ''))
      .join('') ?? '',
  );

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

export function isDateFormat(code: string): boolean {
  const c = String(code).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  return /[yd]/i.test(c) || (/m/i.test(c) && !/h|s/i.test(c));
}

export function serialToDate(serial: number, date1904 = false): string {
  const ms = Math.round((serial + (date1904 ? 1462 : 0)) * 86400000) + Date.UTC(1899, 11, 30);
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function readXlsx(bytes: Uint8Array): string[][] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error('엑셀 파일을 열 수 없습니다 (손상되었거나 암호가 걸린 파일일 수 있습니다).');
  }
  const get = (p: string) => (files[p] ? utf8(files[p]!) : null);
  const workbook = get('xl/workbook.xml');
  if (!workbook) throw new Error('엑셀(.xlsx) 파일 구조가 아닙니다.');
  const date1904 = /date1904="(1|true)"/.test(workbook);

  const sheetTags = workbook.match(/<(?:\w+:)?sheet\b[^>]*\/?>/g) ?? [];
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const rels = get('xl/_rels/workbook.xml.rels');
  if (sheetTags.length && rels) {
    const rid = attr(sheetTags[0]!, 'r:id');
    const rel = (rels.match(/<Relationship\b[^>]*\/?>/g) ?? []).find((r) => attr(r, 'Id') === rid);
    const target = rel ? attr(rel, 'Target') : null;
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
  }
  const sheet = get(sheetPath) ?? get(Object.keys(files).find((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)) ?? '');
  if (!sheet) throw new Error('엑셀 파일에서 시트를 찾지 못했습니다.');

  const sstXml = get('xl/sharedStrings.xml') ?? '';
  const sst = (sstXml.match(/<(?:\w+:)?si\b[\s\S]*?<\/(?:\w+:)?si>/g) ?? []).map(textOf);

  const stylesXml = get('xl/styles.xml') ?? '';
  const custom = new Map<number, string>();
  for (const m of stylesXml.match(/<(?:\w+:)?numFmt\b[^>]*\/?>/g) ?? []) custom.set(Number(attr(m, 'numFmtId')), unescapeXml(attr(m, 'formatCode') ?? ''));
  const xfsBlock = stylesXml.match(/<(?:\w+:)?cellXfs\b[\s\S]*?<\/(?:\w+:)?cellXfs>/)?.[0] ?? '';
  const dateStyle = (xfsBlock.match(/<(?:\w+:)?xf\b[^>]*\/?>/g) ?? []).map((xf) => {
    const id = Number(attr(xf, 'numFmtId') ?? 0);
    return BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!));
  });

  const rows: string[][] = [];
  const rowRe = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g;
  const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
  let rm: RegExpExecArray | null;
  let lastRow = 0;
  while ((rm = rowRe.exec(sheet))) {
    const rNum = Number(attr(rm[1]!, 'r')) || lastRow + 1;
    while (lastRow < rNum - 1) {
      rows.push([]);
      lastRow++;
    }
    lastRow = rNum;
    const row: string[] = [];
    let cm: RegExpExecArray | null;
    let lastCol = -1;
    while ((cm = cellRe.exec(rm[2]!))) {
      const a = cm[1]!;
      const inner = cm[2] ?? '';
      const ref = attr(a, 'r');
      const ci = ref ? colIndex(ref) : lastCol + 1;
      lastCol = ci;
      const t = attr(a, 't') ?? 'n';
      const s = Number(attr(a, 's') ?? 0);
      const v = inner.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];
      let val = '';
      if (t === 's') val = sst[Number(v)] ?? '';
      else if (t === 'inlineStr') val = textOf(inner);
      else if (t === 'str' || t === 'e') val = unescapeXml(v ?? '');
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
      else if (t === 'd') val = String(v ?? '').slice(0, 10);
      else if (v != null && v !== '') {
        const num = Number(v);
        val = dateStyle[s] && Number.isFinite(num) ? serialToDate(num, date1904) : String(num);
      }
      row[ci] = val;
    }
    for (let i = 0; i < row.length; i++) if (row[i] == null) row[i] = '';
    rows.push(row);
  }
  return rows;
}

export function readHtmlTable(text: string): string[][] {
  const rows: string[][] = [];
  const body = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  for (const tr of body.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? []) {
    const row: string[] = [];
    for (const td of tr.match(/<t[dh]\b[\s\S]*?<\/t[dh]>/gi) ?? []) {
      const span = Number(td.match(/colspan\s*=\s*"?(\d+)/i)?.[1] ?? 1);
      row.push(unescapeXml(td.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim());
      for (let i = 1; i < span; i++) row.push('');
    }
    rows.push(row);
  }
  return rows;
}

/** 파일 바이트 → 행 배열(엑셀·HTML 표) 또는 글자(CSV) */
export function readFileBytes(buffer: ArrayBuffer | Uint8Array): { kind: FileKind; rows?: string[][]; text?: string } {
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const kind = sniff(b);
  if (kind === 'xls-binary') {
    throw new Error('옛 엑셀 형식(.xls, Excel 97-2003)은 바로 읽을 수 없습니다. 엑셀에서 “다른 이름으로 저장 → Excel 통합 문서(.xlsx)” 또는 CSV로 저장해 주세요.');
  }
  if (kind === 'xlsx') return { kind, rows: readXlsx(b) };
  const text = decodeText(b);
  if (kind === 'html') return { kind, rows: readHtmlTable(text) };
  return { kind, text };
}

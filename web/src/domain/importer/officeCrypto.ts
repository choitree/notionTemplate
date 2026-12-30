/**
 * 암호가 걸린 엑셀(.xlsx) 열기 — MS-OFFCRYPTO "Agile" 암호화 (Excel 2010 이후 기본, 대부분의 라이브러리도 이 방식)
 *  - 파일은 CFB(복합 문서) 안에 EncryptionInfo(XML)와 EncryptedPackage(암호화된 zip)가 들어 있음
 *  - 암호 → SHA 반복(spinCount) → 키 → 실제 데이터 키 복호화 → 4096바이트 구간별 AES-CBC 복호화
 * 브라우저 안에서만 처리하고 암호·파일은 어디에도 보내지 않는다.
 */
import { cbc } from '@noble/ciphers/aes.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';

export class PasswordRequiredError extends Error {
  constructor() {
    super('암호가 걸린 엑셀 파일입니다. 파일 암호를 입력해 주세요.');
    this.name = 'PasswordRequiredError';
  }
}
export class WrongPasswordError extends Error {
  constructor() {
    super('엑셀 파일 암호가 맞지 않습니다.');
    this.name = 'WrongPasswordError';
  }
}

const CFB_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END = 0xfffffffe;

export const isCfb = (b: Uint8Array) => b.length >= 512 && CFB_SIG.every((x, i) => b[i] === x);

/** CFB 안의 스트림을 이름으로 읽는다 (하위 저장소 구분 없이 첫 번째 일치) */
export function readCfbStreams(b: Uint8Array): Map<string, Uint8Array> {
  if (!isCfb(b)) throw new Error('복합 문서(CFB) 형식이 아닙니다.');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (o: number) => dv.getUint32(o, true);
  const sectorSize = 1 << dv.getUint16(0x1e, true);
  const miniSize = 1 << dv.getUint16(0x20, true);
  const firstDir = u32(0x30);
  const miniCutoff = u32(0x38);
  const firstMiniFat = u32(0x3c);
  const firstDifat = u32(0x44);
  const nDifat = u32(0x48);
  const off = (s: number) => (s + 1) * sectorSize;

  // FAT 섹터 목록 (헤더의 109개 + DIFAT 섹터들)
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(0x4c + i * 4);
    if (s < END) fatSectors.push(s);
  }
  for (let s = firstDifat, n = 0; s < END && n < nDifat; n++) {
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per; i++) {
      const v = u32(off(s) + i * 4);
      if (v < END) fatSectors.push(v);
    }
    s = u32(off(s) + per * 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) for (let i = 0; i < sectorSize / 4; i++) fat.push(u32(off(s) + i * 4));

  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = [];
    for (let s = start; s < END && out.length <= table.length; s = table[s] ?? END) out.push(s);
    return out;
  };
  const readChain = (start: number, size: number): Uint8Array => {
    const out = new Uint8Array(chain(start, fat).length * sectorSize);
    chain(start, fat).forEach((s, i) => out.set(b.subarray(off(s), off(s) + sectorSize), i * sectorSize));
    return out.subarray(0, size);
  };

  // 디렉터리
  const dirBytes = readChain(firstDir, chain(firstDir, fat).length * sectorSize);
  const entries: { name: string; type: number; start: number; size: number }[] = [];
  const ddv = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  for (let o = 0; o + 128 <= dirBytes.length; o += 128) {
    const nameLen = ddv.getUint16(o + 0x40, true);
    const type = ddv.getUint8(o + 0x42);
    if (!type) continue;
    let name = '';
    for (let i = 0; i + 2 < nameLen; i += 2) name += String.fromCharCode(ddv.getUint16(o + i, true));
    entries.push({ name, type, start: ddv.getUint32(o + 0x74, true), size: ddv.getUint32(o + 0x78, true) });
  }
  const root = entries.find((e) => e.type === 5);
  const miniStream = root ? readChain(root.start, root.size) : new Uint8Array();
  const miniFat: number[] = [];
  if (firstMiniFat < END) {
    const mf = readChain(firstMiniFat, chain(firstMiniFat, fat).length * sectorSize);
    const mdv = new DataView(mf.buffer, mf.byteOffset, mf.byteLength);
    for (let i = 0; i + 4 <= mf.length; i += 4) miniFat.push(mdv.getUint32(i, true));
  }

  const streams = new Map<string, Uint8Array>();
  for (const e of entries) {
    if (e.type !== 2 || streams.has(e.name)) continue;
    if (e.size < miniCutoff) {
      const parts = chain(e.start, miniFat);
      const out = new Uint8Array(parts.length * miniSize);
      parts.forEach((s, i) => out.set(miniStream.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize));
      streams.set(e.name, out.subarray(0, e.size));
    } else {
      streams.set(e.name, readChain(e.start, e.size));
    }
  }
  return streams;
}

export function isEncryptedOffice(b: Uint8Array): boolean {
  if (!isCfb(b)) return false;
  try {
    const s = readCfbStreams(b);
    return s.has('EncryptionInfo') && s.has('EncryptedPackage');
  } catch {
    return false;
  }
}

const HASHES: Record<string, (m: Uint8Array) => Uint8Array> = { SHA1: sha1, 'SHA-1': sha1, SHA256: sha256, 'SHA-256': sha256, SHA384: sha384, 'SHA-384': sha384, SHA512: sha512, 'SHA-512': sha512 };

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const le32 = (n: number) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0, true);
  return out;
};
const fixLen = (b: Uint8Array, n: number) => {
  if (b.length >= n) return b.slice(0, n);
  const out = new Uint8Array(n).fill(0x36);
  out.set(b);
  return out;
};
const attrs = (tag: string): Record<string, string> => Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));

const BLOCK_VERIFIER_INPUT = Uint8Array.of(0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79);
const BLOCK_VERIFIER_HASH = Uint8Array.of(0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e);
const BLOCK_KEY = Uint8Array.of(0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6);
const SEGMENT = 4096;

/** 암호화된 엑셀 → 원래 .xlsx(zip) 바이트 */
export function decryptOffice(b: Uint8Array, password: string): Uint8Array {
  const streams = readCfbStreams(b);
  const info = streams.get('EncryptionInfo');
  const pkg = streams.get('EncryptedPackage');
  if (!info || !pkg) throw new Error('암호화된 엑셀 파일이 아닙니다.');
  const major = info[0]! | (info[1]! << 8);
  const minor = info[2]! | (info[3]! << 8);
  if (!(major === 4 && minor === 4)) {
    throw new Error('이 엑셀 파일의 암호 방식은 지원하지 않습니다. 엑셀에서 열어 암호 없이 다시 저장한 뒤 올려 주세요.');
  }
  const xml = new TextDecoder().decode(info.subarray(8));
  const keyData = attrs(xml.match(/<keyData\b[^>]*>/)?.[0] ?? '');
  const enc = attrs(xml.match(/<(?:\w+:)?encryptedKey\b[^>]*>/)?.[0] ?? '');
  const H = HASHES[enc.hashAlgorithm ?? ''];
  const HD = HASHES[keyData.hashAlgorithm ?? ''];
  if (!H || !HD || enc.cipherAlgorithm !== 'AES' || keyData.cipherAlgorithm !== 'AES' || !/CBC/i.test(enc.cipherChaining ?? '')) {
    throw new Error('이 엑셀 파일의 암호 방식은 지원하지 않습니다. 엑셀에서 열어 암호 없이 다시 저장한 뒤 올려 주세요.');
  }

  const salt = b64(enc.saltValue!);
  const keyBytes = Number(enc.keyBits) / 8;
  const hashSize = Number(enc.hashSize);
  const spin = Number(enc.spinCount);
  const pw = new Uint8Array(password.length * 2);
  for (let i = 0; i < password.length; i++) new DataView(pw.buffer).setUint16(i * 2, password.charCodeAt(i), true);

  let h = H(concat(salt, pw));
  const buf = new Uint8Array(4 + h.length);
  for (let i = 0; i < spin; i++) {
    new DataView(buf.buffer).setUint32(0, i, true);
    buf.set(h, 4);
    h = H(buf);
  }
  const keyFor = (block: Uint8Array) => fixLen(H(concat(h, block)), keyBytes);
  const dec = (key: Uint8Array, iv: Uint8Array, data: Uint8Array) => cbc(key, iv, { disablePadding: true }).decrypt(data);

  const verifierInput = dec(keyFor(BLOCK_VERIFIER_INPUT), salt, b64(enc.encryptedVerifierHashInput!)).slice(0, Number(enc.saltSize));
  const verifierHash = dec(keyFor(BLOCK_VERIFIER_HASH), salt, b64(enc.encryptedVerifierHashValue!)).slice(0, hashSize);
  const check = H(verifierInput).slice(0, hashSize);
  if (check.length !== verifierHash.length || check.some((x, i) => x !== verifierHash[i])) throw new WrongPasswordError();
  const secret = dec(keyFor(BLOCK_KEY), salt, b64(enc.encryptedKeyValue!)).slice(0, Number(keyData.keyBits) / 8);

  const dataSalt = b64(keyData.saltValue!);
  const blockSize = Number(keyData.blockSize);
  const size = Number(new DataView(pkg.buffer, pkg.byteOffset, 8).getBigUint64(0, true));
  const body = pkg.subarray(8);
  const out = new Uint8Array(body.length);
  for (let i = 0, o = 0; o < body.length; i++, o += SEGMENT) {
    const seg = body.subarray(o, Math.min(o + SEGMENT, body.length));
    const usable = seg.length - (seg.length % blockSize);
    if (!usable) break;
    const iv = fixLen(HD(concat(dataSalt, le32(i))), blockSize);
    out.set(dec(secret, iv, seg.subarray(0, usable)), o);
  }
  return out.subarray(0, size);
}

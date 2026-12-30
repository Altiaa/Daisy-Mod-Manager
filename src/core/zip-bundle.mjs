import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// Precomputed CRC32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function normalizeZipPath(p) {
  return p.replace(/\\/g, "/").replace(/^\/+/, "");
}

function isSafeRelativeZipPath(relPath) {
  if (!relPath || relPath.includes("\0")) return false;
  const norm = relPath.replace(/\\/g, "/");
  if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm)) return false;
  const parts = norm.split("/");
  for (const part of parts) {
    if (part === "..") return false;
  }
  return true;
}

function collectFilesRecursive(rootDir, prefix = "") {
  const out = [];
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      out.push({ entryName: normalizeZipPath(rel), data: fs.readFileSync(full) });
    }
  }
  return out;
}

/**
 * Writes a standard PKZIP archive from an array of { entryName, data } entries.
 */
export function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of entries) {
    const nameStr = normalizeZipPath(item.entryName);
    if (!isSafeRelativeZipPath(nameStr)) {
      throw new Error(`Unsafe zip entry path: ${nameStr}`);
    }
    const nameBuf = Buffer.from(nameStr, "utf8");
    const raw = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data);
    const crc = crc32(raw);
    const compressed = zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + name)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, payload);

    // Central directory header (46 bytes + name)
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4); // version made by
    ch.writeUInt16LE(20, 6); // version needed
    ch.writeUInt16LE(0x0800, 8); // UTF-8 flag
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);

    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * Parses a standard PKZIP buffer and returns [{ entryName, data }].
 * Strictly rejects any path traversal entries.
 */
export function parseZipBuffer(zipBuf) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error("Invalid ZIP file.");
  }

  // Locate End of Central Directory signature
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("ZIP end-of-central-directory signature not found.");
  }

  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10);
  let cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const entries = [];

  for (let i = 0; i < entryCount; i++) {
    if (cdOffset + 46 > zipBuf.length || zipBuf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error("Corrupted ZIP central directory header.");
    }
    const method = zipBuf.readUInt16LE(cdOffset + 10);
    const expectedCrc = zipBuf.readUInt32LE(cdOffset + 16);
    const compSize = zipBuf.readUInt32LE(cdOffset + 20);
    const uncompSize = zipBuf.readUInt32LE(cdOffset + 24);
    const nameLen = zipBuf.readUInt16LE(cdOffset + 28);
    const extraLen = zipBuf.readUInt16LE(cdOffset + 30);
    const commentLen = zipBuf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cdOffset + 42);

    const entryName = zipBuf.slice(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (!isSafeRelativeZipPath(entryName)) {
      throw new Error(`Unsafe path in ZIP archive rejected: ${entryName}`);
    }
    if (entryName.endsWith("/")) {
      continue;
    }

    if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupted local header for ZIP entry: ${entryName}`);
    }
    const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compSlice = zipBuf.slice(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = Buffer.from(compSlice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${entryName}`);
    }

    if (data.length !== uncompSize) {
      throw new Error(`ZIP size mismatch for ${entryName}`);
    }
    if (crc32(data) !== expectedCrc) {
      throw new Error(`ZIP CRC mismatch for ${entryName}`);
    }

    entries.push({ entryName: normalizeZipPath(entryName), data });
  }

  return entries;
}

export function exportModpackZip(outputZipPath, manifest, modFoldersToInclude = []) {
  const entries = [
    {
      entryName: "modpack.json",
      data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
    },
  ];

  for (const folder of modFoldersToInclude || []) {
    if (!folder || !folder.dirPath || !folder.folderName) continue;
    const safeFolder = path.basename(folder.folderName);
    entries.push(...collectFilesRecursive(folder.dirPath, `mods/${safeFolder}`));
  }

  const zipBuf = buildZipBuffer(entries);
  fs.mkdirSync(path.dirname(outputZipPath), { recursive: true });
  fs.writeFileSync(outputZipPath, zipBuf);
  return { outputZipPath, bytes: zipBuf.length, entryCount: entries.length };
}

export function inspectModpackZip(zipPath) {
  const zipBuf = fs.readFileSync(zipPath);
  const entries = parseZipBuffer(zipBuf);
  const manifestEntry = entries.find((e) => e.entryName === "modpack.json");
  if (!manifestEntry) {
    throw new Error("ZIP archive is missing modpack.json.");
  }
  const manifest = JSON.parse(manifestEntry.data.toString("utf8"));
  return {
    manifest,
    files: entries.map((e) => e.entryName),
    bundledFileCount: entries.filter((e) => e.entryName.startsWith("mods/")).length,
  };
}

export function importModpackZip(zipPath, extractModsDir) {
  const zipBuf = fs.readFileSync(zipPath);
  const entries = parseZipBuffer(zipBuf);
  const manifestEntry = entries.find((e) => e.entryName === "modpack.json");
  if (!manifestEntry) {
    throw new Error("ZIP archive is missing modpack.json.");
  }

  const manifest = JSON.parse(manifestEntry.data.toString("utf8"));
  const extractedFiles = [];

  if (extractModsDir) {
    const resolvedRoot = path.resolve(extractModsDir);
    for (const entry of entries) {
      if (!entry.entryName.startsWith("mods/")) continue;
      const relUnderMods = entry.entryName.slice("mods/".length);
      if (!isSafeRelativeZipPath(relUnderMods)) {
        throw new Error(`Unsafe extracted path rejected: ${entry.entryName}`);
      }
      const targetPath = path.resolve(resolvedRoot, relUnderMods);
      if (!targetPath.startsWith(resolvedRoot + path.sep)) {
        throw new Error(`Path escape rejected: ${entry.entryName}`);
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, entry.data);
      extractedFiles.push(targetPath);
    }
  }

  return {
    manifest,
    extractedFiles,
  };
}

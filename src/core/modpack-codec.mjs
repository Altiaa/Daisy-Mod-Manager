import zlib from "node:zlib";

export const DMM_PREFIX = "DMM1:";
export const LEGACY_CK_PREFIX = "CKMODS1:";

function sanitizeCode(raw) {
  if (typeof raw !== "string") return "";
  let s = raw.replace(/[\r\n\t\s]+/g, "");
  let stripped = true;
  while (stripped && s.length >= 2) {
    stripped = false;
    const f = s[0];
    const l = s[s.length - 1];
    if ((f === "`" && l === "`") || (f === '"' && l === '"') || (f === "'" && l === "'")) {
      s = s.slice(1, -1);
      stripped = true;
    }
  }
  return s;
}

function fromBase36(token) {
  if (!token || !/^[0-9a-zA-Z]+$/.test(token)) return null;
  let value = 0n;
  const lower = token.toLowerCase();
  for (const ch of lower) {
    const code = ch.charCodeAt(0);
    const digit = code >= 48 && code <= 57 ? code - 48 : code - 97 + 10;
    value = value * 36n + BigInt(digit);
  }
  return value > 0n ? value.toString() : null;
}

export function encodeModpackCode({ gameId = "core-keeper", name = "", mods = [], loadOrder = [] }) {
  const cleanMods = (mods || []).map((m) => ({
    k: String(m.modKey || m.id || ""),
    s: String(m.source || "steam"),
    i: String(m.sourceId || m.id || ""),
    n: String(m.name || m.displayName || ""),
    v: String(m.version || ""),
  })).filter((m) => m.k || m.i);

  const payload = {
    v: 1,
    g: String(gameId || "core-keeper"),
    t: String(name || "").slice(0, 60),
    m: cleanMods,
    o: (loadOrder || []).filter((x) => typeof x === "string"),
  };

  const jsonBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const compressed = zlib.deflateRawSync(jsonBytes, { level: 9 });
  return `${DMM_PREFIX}${compressed.toString("base64url")}`;
}

export function decodeModpackCode(raw) {
  const cleaned = sanitizeCode(raw);
  if (!cleaned) {
    return { ok: false, error: "Modpack code is empty." };
  }
  if (cleaned.length > 100_000) {
    return { ok: false, error: "Modpack code exceeds maximum allowed length." };
  }

  // Legacy WorkshopAutoSync code compatibility (CKMODS1:...)
  if (cleaned.toUpperCase().startsWith(LEGACY_CK_PREFIX)) {
    let body = cleaned.slice(LEGACY_CK_PREFIX.length);
    let joinString = null;
    const jIdx = body.toUpperCase().indexOf("|J:");
    if (jIdx >= 0) {
      joinString = body.slice(jIdx + 3) || null;
      body = body.slice(0, jIdx);
    }
    if (!body) {
      return { ok: false, error: "Legacy CKMODS1 code contains no mod IDs." };
    }
    const ids = [];
    const seen = new Set();
    for (const tok of body.split(".")) {
      const id = fromBase36(tok);
      if (!id) return { ok: false, error: `Invalid Base36 token '${tok}'.` };
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    return {
      ok: true,
      format: "CKMODS1",
      gameId: "core-keeper",
      name: "Imported CKMODS1 Pack",
      joinString,
      mods: ids.map((id) => ({
        modKey: id,
        source: "steam",
        sourceId: id,
        name: `Steam Mod ${id}`,
        version: "",
      })),
      loadOrder: ids,
    };
  }

  if (!cleaned.startsWith(DMM_PREFIX)) {
    return { ok: false, error: "Invalid modpack code prefix (expected DMM1: or CKMODS1:)." };
  }

  try {
    const b64 = cleaned.slice(DMM_PREFIX.length);
    const inflated = zlib.inflateRawSync(Buffer.from(b64, "base64url"));
    const parsed = JSON.parse(inflated.toString("utf8"));

    if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.m)) {
      return { ok: false, error: "Unsupported or corrupted DMM1 payload." };
    }

    const mods = parsed.m
      .filter((entry) => entry && typeof entry === "object")
      .map((entry) => ({
        modKey: String(entry.k || entry.i || "").trim(),
        source: String(entry.s || "steam").trim(),
        sourceId: String(entry.i || entry.k || "").trim(),
        name: String(entry.n || entry.i || entry.k || "").trim(),
        version: String(entry.v || "").trim(),
      }))
      .filter((entry) => entry.modKey || entry.sourceId);

    const loadOrder = Array.isArray(parsed.o)
      ? parsed.o.filter((x) => typeof x === "string")
      : mods.map((m) => m.modKey);

    return {
      ok: true,
      format: "DMM1",
      gameId: typeof parsed.g === "string" ? parsed.g : "core-keeper",
      name: typeof parsed.t === "string" ? parsed.t : "",
      joinString: null,
      mods,
      loadOrder,
    };
  } catch {
    return { ok: false, error: "Failed to decode DMM1 code (corrupt or truncated)." };
  }
}

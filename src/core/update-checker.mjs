const STEAM_DETAILS_URL =
  "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/";

function compareSemver(localVer, remoteVer) {
  const parse = (v) =>
    String(v || "0.0.0")
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(localVer);
  const b = parse(remoteVer);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (bv > av) return 1; // remote newer
    if (bv < av) return -1;
  }
  return 0;
}

/**
 * Checks Steam Workshop items and optional mod.daisy-logs.zip catalog for updates.
 * Never throws on offline/network errors.
 */
export async function checkModUpdates(mods, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const catalogUrl = options.catalogUrl || "";
  const token = options.token || "";
  const results = {};
  const errors = [];

  if (typeof fetchImpl !== "function") {
    return { results, errors: ["fetch is unavailable in this environment."] };
  }

  // 1. Steam Workshop batch check
  const steamMods = (mods || []).filter(
    (m) => m.source === "steam" && /^\d+$/.test(String(m.sourceId || ""))
  );

  if (steamMods.length > 0) {
    try {
      const form = new URLSearchParams();
      form.set("itemcount", String(steamMods.length));
      steamMods.forEach((m, idx) => {
        form.set(`publishedfileids[${idx}]`, String(m.sourceId));
      });

      const res = await fetchImpl(STEAM_DETAILS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });

      if (res.ok) {
        const json = await res.json();
        const details = json?.response?.publishedfiledetails || [];
        const byId = new Map();
        for (const d of details) {
          if (d?.publishedfileid) byId.set(String(d.publishedfileid), d);
        }

        for (const mod of steamMods) {
          const detail = byId.get(String(mod.sourceId));
          if (!detail || detail.result !== 1) continue;
          const remoteUpdatedMs = Number(detail.time_updated || 0) * 1000;
          const localMtimeMs = Number(mod.mtimeMs || 0);
          const updateAvailable = remoteUpdatedMs > 0 && localMtimeMs > 0 && remoteUpdatedMs > localMtimeMs + 60_000;
          results[mod.modKey] = {
            modKey: mod.modKey,
            source: "steam",
            updateAvailable,
            remoteTitle: detail.title || mod.displayName || mod.name,
            remoteUpdatedAt: remoteUpdatedMs ? new Date(remoteUpdatedMs).toISOString() : null,
          };
        }
      } else {
        errors.push(`Steam Workshop API returned HTTP ${res.status}.`);
      }
    } catch (err) {
      errors.push(`Steam update check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 2. Daisy catalog check (WorkshopAutoSync & Engineer Pack bundle)
  if (catalogUrl && token) {
    try {
      const res = await fetchImpl(catalogUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Daisy-Client": "mod-manager",
        },
      });
      if (res.ok) {
        const data = await res.json();
        const items = data?.items || [];
        for (const mod of mods || []) {
          const targetId =
            mod.source === "exclusive"
              ? "workshop-autosync"
              : mod.source === "bundle"
                ? "engineer-pack-bundle"
                : null;
          if (!targetId) continue;
          const remote = items.find((item) => item.id === targetId);
          if (!remote) continue;
          const updateAvailable = compareSemver(mod.version, remote.version) > 0;
          results[mod.modKey] = {
            modKey: mod.modKey,
            source: mod.source,
            updateAvailable,
            localVersion: mod.version,
            remoteVersion: remote.version,
          };
        }
      }
    } catch (err) {
      errors.push(`Daisy catalog check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { results, errors };
}

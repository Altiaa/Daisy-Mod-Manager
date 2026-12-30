import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CORE_KEEPER_APP_ID = "1621690";
export const PRELAUNCH_QUEUE_FILE = "autosync_prelaunch_queue.txt";

/**
 * Parses Steam's libraryfolders.vdf to return all configured library paths.
 */
export function parseSteamLibraryFoldersVdf(vdfText) {
  if (!vdfText || typeof vdfText !== "string") return [];
  const paths = [];
  const seen = new Set();
  const re = /"path"\s+"([^"]+)"/gi;
  let match;
  while ((match = re.exec(vdfText)) !== null) {
    const cleaned = match[1].replace(/\\\\/g, "\\").trim();
    if (cleaned && !seen.has(cleaned.toLowerCase())) {
      seen.add(cleaned.toLowerCase());
      paths.push(cleaned);
    }
  }
  return paths;
}

function defaultSteamRoots() {
  const roots = [
    "C:\\Program Files (x86)\\Steam",
    "C:\\Program Files\\Steam",
    "D:\\Steam",
    "D:\\SteamLibrary",
    "E:\\Steam",
    "E:\\SteamLibrary",
    "F:\\SteamLibrary",
  ];
  const vdfCandidates = [
    "C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf",
    "C:\\Program Files\\Steam\\steamapps\\libraryfolders.vdf",
  ];
  for (const vdf of vdfCandidates) {
    try {
      if (fs.existsSync(vdf)) {
        const parsed = parseSteamLibraryFoldersVdf(fs.readFileSync(vdf, "utf8"));
        for (const p of parsed) {
          if (!roots.includes(p)) roots.push(p);
        }
      }
    } catch {
      // Ignore unreadable Steam paths
    }
  }
  return roots;
}

function findFirstExistingConfig(persistentDataPath) {
  try {
    const steamRoot = path.join(persistentDataPath, "Steam");
    if (fs.existsSync(steamRoot)) {
      const entries = fs.readdirSync(steamRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(steamRoot, entry.name, "mods", "config.json");
        if (fs.existsSync(candidate)) return candidate;
      }
      const firstDir = entries.find((e) => e.isDirectory());
      if (firstDir) {
        return path.join(steamRoot, firstDir.name, "mods", "config.json");
      }
    }
  } catch {
    // Fallback below
  }
  return path.join(persistentDataPath, "mods", "config.json");
}

function detectCoreKeeperPaths(overrides = {}) {
  let gameDir = overrides.gameDir || "";
  let workshopDir = overrides.workshopDir || "";

  if (!gameDir || !workshopDir) {
    const roots = defaultSteamRoots();
    for (const root of roots) {
      const ck = path.join(root, "steamapps", "common", "Core Keeper");
      const ws = path.join(root, "steamapps", "workshop", "content", CORE_KEEPER_APP_ID);
      if (!gameDir && fs.existsSync(ck)) gameDir = ck;
      if (!workshopDir && fs.existsSync(ws)) workshopDir = ws;
    }
  }

  const localModsDir =
    overrides.localModsDir ||
    (gameDir ? path.join(gameDir, "CoreKeeper_Data", "StreamingAssets", "Mods") : "");

  const persistentDataPath =
    overrides.persistentDataPath ||
    path.join(os.homedir(), "AppData", "LocalLow", "Pugstorm", "Core Keeper");

  const modConfigPath =
    overrides.modConfigPath || findFirstExistingConfig(persistentDataPath);

  return {
    gameDir,
    workshopDir,
    localModsDir,
    persistentDataPath,
    modConfigPath,
  };
}

function normalizeDependencies(rawDeps) {
  if (!Array.isArray(rawDeps)) return [];
  const out = [];
  for (const dep of rawDeps) {
    if (typeof dep === "string" && dep.trim()) {
      out.push({ modName: dep.trim(), required: true });
    } else if (dep && typeof dep === "object") {
      const name = String(dep.modName || dep.name || dep.guid || "").trim();
      if (name) {
        out.push({
          modName: name,
          required: dep.required !== false,
        });
      }
    }
  }
  return out;
}

function normalizeIncompatibilities(manifest) {
  const list = [];
  for (const field of [manifest?.incompatibilities, manifest?.conflicts]) {
    if (!Array.isArray(field)) continue;
    for (const entry of field) {
      if (typeof entry === "string" && entry.trim()) {
        list.push(entry.trim());
      } else if (entry && typeof entry === "object" && (entry.modName || entry.name || entry.guid)) {
        list.push(String(entry.modName || entry.name || entry.guid).trim());
      }
    }
  }
  return list;
}

function scanModDirectory(baseDir, defaultSource) {
  const mods = [];
  if (!baseDir || !fs.existsSync(baseDir)) return mods;

  let entries = [];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return mods;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(baseDir, entry.name);
    const manifestPath = path.join(dirPath, "ModManifest.json");
    const bundleManifestPath = path.join(dirPath, "bundle-manifest.json");

    let manifest = null;
    let manifestError = null;
    let mtimeMs = 0;

    try {
      const stat = fs.statSync(dirPath);
      mtimeMs = stat.mtimeMs;
    } catch {
      mtimeMs = 0;
    }

    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        mtimeMs = fs.statSync(manifestPath).mtimeMs || mtimeMs;
      } catch (err) {
        manifestError = err instanceof Error ? err.message : "Invalid ModManifest.json";
      }
    } else if (fs.existsSync(bundleManifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(bundleManifestPath, "utf8"));
        mtimeMs = fs.statSync(bundleManifestPath).mtimeMs || mtimeMs;
      } catch (err) {
        manifestError = err instanceof Error ? err.message : "Invalid bundle-manifest.json";
      }
    } else {
      manifestError = "Missing ModManifest.json";
    }

    const name = String(manifest?.name || entry.name).trim();
    const guid = String(manifest?.guid || "").trim();
    const modKey = guid || name || entry.name;
    const displayName = String(manifest?.displayName || name).trim();
    const version = String(manifest?.version || "0.0.0").trim();

    let source = defaultSource;
    if (name.toLowerCase() === "workshopautosync" && defaultSource === "local") {
      source = "exclusive";
    } else if (
      (entry.name.toLowerCase() === "engineerpackbundle" ||
        name.toLowerCase().includes("industrylib_by_daisy")) &&
      defaultSource === "local"
    ) {
      source = "bundle";
    }

    mods.push({
      modKey,
      guid,
      name,
      displayName,
      version,
      source,
      sourceId: defaultSource === "steam" ? entry.name : name,
      folderName: entry.name,
      dirPath,
      requiredOn: Number(manifest?.requiredOn ?? 0),
      skipSafetyChecks: Boolean(manifest?.skipSafetyChecks),
      accessesExtraAssemblies: Boolean(manifest?.accessesExtraAssemblies),
      disableScripts: Boolean(manifest?.disableScripts),
      dependencies: normalizeDependencies(manifest?.dependencies),
      incompatibilities: normalizeIncompatibilities(manifest),
      manifestError,
      mtimeMs,
    });
  }

  return mods;
}

function discoverCoreKeeperMods(paths = {}) {
  const mods = [];
  if (paths.workshopDir) {
    mods.push(...scanModDirectory(paths.workshopDir, "steam"));
  }
  if (paths.localModsDir) {
    mods.push(...scanModDirectory(paths.localModsDir, "local"));
  }
  return mods;
}

function readModConfig(configPath) {
  const empty = {
    version: "1.3.0",
    unsupportedModsToLoad: [],
    preferredLoadOrder: [],
    disabledMods: [],
  };
  if (!configPath || !fs.existsSync(configPath)) return empty;
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return {
      version: typeof parsed?.version === "string" ? parsed.version : "1.3.0",
      unsupportedModsToLoad: Array.isArray(parsed?.unsupportedModsToLoad)
        ? parsed.unsupportedModsToLoad.filter((x) => typeof x === "string")
        : [],
      preferredLoadOrder: Array.isArray(parsed?.preferredLoadOrder)
        ? parsed.preferredLoadOrder.filter((x) => typeof x === "string")
        : [],
      disabledMods: Array.isArray(parsed?.disabledMods)
        ? parsed.disabledMods.filter((x) => typeof x === "string")
        : [],
    };
  } catch {
    return empty;
  }
}

function writeModConfig(configPath, config) {
  if (!configPath) throw new Error("modConfigPath is required.");
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });

  const normalized = {
    version: typeof config?.version === "string" ? config.version : "1.3.0",
    unsupportedModsToLoad: Array.isArray(config?.unsupportedModsToLoad)
      ? [...new Set(config.unsupportedModsToLoad.filter((x) => typeof x === "string"))]
      : [],
    preferredLoadOrder: Array.isArray(config?.preferredLoadOrder)
      ? [...new Set(config.preferredLoadOrder.filter((x) => typeof x === "string"))]
      : [],
    disabledMods: Array.isArray(config?.disabledMods)
      ? [...new Set(config.disabledMods.filter((x) => typeof x === "string"))]
      : [],
  };

  const tmpPath = `${configPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), "utf8");
  fs.renameSync(tmpPath, configPath);
  return normalized;
}

function writePrelaunchWorkshopQueue(persistentDataPath, steamWorkshopIds) {
  if (!persistentDataPath) throw new Error("persistentDataPath is required.");
  const ids = [...new Set((steamWorkshopIds || []).map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id) && id !== "0"))];
  fs.mkdirSync(persistentDataPath, { recursive: true });
  const queuePath = path.join(persistentDataPath, PRELAUNCH_QUEUE_FILE);
  if (ids.length === 0) {
    if (fs.existsSync(queuePath)) fs.unlinkSync(queuePath);
    return { queuePath, count: 0, ids: [] };
  }
  fs.writeFileSync(queuePath, ids.join(","), "utf8");
  return { queuePath, count: ids.length, ids };
}

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function installBundledMod(sourceDir, targetModsDir, folderName) {
  if (!sourceDir || !fs.existsSync(sourceDir)) {
    throw new Error(`Bundled mod source directory missing: ${sourceDir}`);
  }
  if (!targetModsDir) {
    throw new Error("Target mods directory is not configured.");
  }
  const safeName = path.basename(String(folderName || "").trim());
  if (!safeName || safeName === "." || safeName === "..") {
    throw new Error("Invalid mod folder name.");
  }
  const destDir = path.join(targetModsDir, safeName);
  copyDirRecursive(sourceDir, destDir);
  return { installedPath: destDir, folderName: safeName };
}

export function createCoreKeeperAdapter() {
  return {
    id: "core-keeper",
    name: "Core Keeper",
    steamAppId: CORE_KEEPER_APP_ID,
    detectPaths: detectCoreKeeperPaths,
    discoverMods: discoverCoreKeeperMods,
    readModConfig,
    writeModConfig,
    writePrelaunchWorkshopQueue,
    installBundledMod,
    getLaunchUri() {
      return `steam://rungameid/${CORE_KEEPER_APP_ID}`;
    },
  };
}

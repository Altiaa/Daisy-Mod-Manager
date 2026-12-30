const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, dialog, ipcMain, shell, clipboard } = require("electron");

let core = null;
let mainWindow = null;

function getStatePath() {
  return path.join(app.getPath("userData"), "daisy-mod-manager-state.json");
}

function normalizeTheme(raw) {
  return raw === "forest" || raw === "boring" || raw === "trans" ? raw : "trans";
}

function loadState() {
  try {
    const p = getStatePath();
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
      return {
        apiBaseUrl: parsed.apiBaseUrl || "https://mod.daisy-logs.zip",
        token: parsed.token || "",
        user: parsed.user || null,
        selectedGameId: parsed.selectedGameId || "core-keeper",
        pathOverrides: parsed.pathOverrides || {},
        theme: normalizeTheme(parsed.theme),
      };
    }
  } catch {
    // Fallback below
  }
  return {
    apiBaseUrl: "https://mod.daisy-logs.zip",
    token: "",
    user: null,
    selectedGameId: "core-keeper",
    pathOverrides: {},
    theme: "trans",
  };
}

function saveState(next) {
  fs.mkdirSync(path.dirname(getStatePath()), { recursive: true });
  fs.writeFileSync(getStatePath(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

function getBundledSources() {
  const base = path.join(__dirname, "..", "resources", "mods");
  return {
    workshopAutoSyncDir: path.join(base, "WorkshopAutoSync"),
    engineerPackDir: path.join(base, "EngineerPackBundle"),
  };
}

function getAdapter(gameId) {
  return core.registry.get(gameId || "core-keeper") || core.registry.get("core-keeper");
}

function getCloudClient(state) {
  return core.createCloudClient({
    baseUrl: state.apiBaseUrl || "https://mod.daisy-logs.zip",
    token: state.token || "",
  });
}

function scanCurrentGame(state) {
  const adapter = getAdapter(state.selectedGameId);
  const paths = adapter.detectPaths(state.pathOverrides[adapter.id] || {});
  const rawMods = adapter.discoverMods(paths);
  const config = adapter.readModConfig(paths.modConfigPath);
  const disabledSet = new Set(config.disabledMods || []);

  // Build effective display order from preferredLoadOrder + any newly discovered mods
  const rec = core.computeRecommendedLoadOrder(rawMods);
  const orderedKeys = [];
  const seen = new Set();
  for (const k of config.preferredLoadOrder || []) {
    if (rawMods.some((m) => m.modKey === k) && !seen.has(k)) {
      seen.add(k);
      orderedKeys.push(k);
    }
  }
  for (const k of rec.order) {
    if (!seen.has(k)) {
      seen.add(k);
      orderedKeys.push(k);
    }
  }

  const modByKey = new Map();
  for (const m of rawMods) {
    if (!modByKey.has(m.modKey)) modByKey.set(m.modKey, m);
  }

  const orderedMods = orderedKeys
    .map((k) => modByKey.get(k))
    .filter(Boolean)
    .map((m) => ({
      ...m,
      enabled: !disabledSet.has(m.modKey),
      category: rec.categories[m.modKey] || { id: "gameplay", tier: 3, label: "Gameplay / Tweaks" },
    }));

  const diagnostics = core.analyzeMods(rawMods, orderedKeys, disabledSet);

  return {
    gameId: adapter.id,
    gameName: adapter.name,
    paths,
    config,
    mods: orderedMods,
    loadOrder: orderedKeys,
    diagnostics,
    cycles: rec.cycles,
    availableGames: core.registry.list(),
  };
}

async function initCore() {
  const [
    adapterMod,
    ckMod,
    loadOrderMod,
    codecMod,
    zipMod,
    updateMod,
    cloudMod,
    authMod,
    syncMod,
  ] = await Promise.all([
    import("./core/adapters/game-adapter.mjs"),
    import("./core/adapters/core-keeper-adapter.mjs"),
    import("./core/load-order-engine.mjs"),
    import("./core/modpack-codec.mjs"),
    import("./core/zip-bundle.mjs"),
    import("./core/update-checker.mjs"),
    import("./core/cloud-client.mjs"),
    import("./core/desktop-auth.mjs"),
    import("./core/sync-executor.mjs"),
  ]);

  const registry = adapterMod.createAdapterRegistry([ckMod.createCoreKeeperAdapter()]);
  core = {
    registry,
    ...loadOrderMod,
    ...codecMod,
    ...zipMod,
    ...updateMod,
    ...cloudMod,
    ...authMod,
    ...syncMod,
  };
}

function registerIpc() {
  // ---- Settings (Theme Persistence) ----
  ipcMain.handle("settings:getTheme", () => normalizeTheme(loadState().theme));
  ipcMain.handle("settings:setTheme", (_e, theme) => {
    const safe = normalizeTheme(theme);
    const s = loadState();
    saveState({ ...s, theme: safe });
    return { ok: true, theme: safe };
  });

  // ---- Auth ----
  ipcMain.handle("auth:getSession", () => {
    const s = loadState();
    return { apiBaseUrl: s.apiBaseUrl, token: s.token, user: s.user, loggedIn: Boolean(s.token && s.user) };
  });

  ipcMain.handle("auth:loginWithGoogle", async () => {
    const s = loadState();
    const res = await core.startDesktopGoogleLogin({
      baseUrl: s.apiBaseUrl,
      openExternal: (url) => shell.openExternal(url),
    });
    saveState({ ...s, token: res.token, user: res.user });
    return { ok: true, user: res.user };
  });

  ipcMain.handle("auth:claimUsername", async (_e, username) => {
    const s = loadState();
    const client = getCloudClient(s);
    const res = await client.claimUsername(username);
    saveState({ ...s, user: res.user });
    return res;
  });

  ipcMain.handle("auth:logout", () => {
    const s = loadState();
    saveState({ ...s, token: "", user: null });
    return { ok: true };
  });

  // ---- Games / Mods / Load Order ----
  ipcMain.handle("mods:scan", () => {
    return scanCurrentGame(loadState());
  });

  ipcMain.handle("mods:saveConfig", (_e, { loadOrder, disabledMods }) => {
    const s = loadState();
    const adapter = getAdapter(s.selectedGameId);
    const paths = adapter.detectPaths(s.pathOverrides[adapter.id] || {});
    const existing = adapter.readModConfig(paths.modConfigPath);
    adapter.writeModConfig(paths.modConfigPath, {
      ...existing,
      preferredLoadOrder: loadOrder,
      disabledMods,
    });
    return scanCurrentGame(s);
  });

  ipcMain.handle("mods:autoSort", () => {
    const s = loadState();
    const adapter = getAdapter(s.selectedGameId);
    const paths = adapter.detectPaths(s.pathOverrides[adapter.id] || {});
    const rawMods = adapter.discoverMods(paths);
    const existing = adapter.readModConfig(paths.modConfigPath);
    const rec = core.computeRecommendedLoadOrder(rawMods);
    adapter.writeModConfig(paths.modConfigPath, {
      ...existing,
      preferredLoadOrder: rec.order,
    });
    return scanCurrentGame(s);
  });

  ipcMain.handle("mods:checkUpdates", async () => {
    const s = loadState();
    const scan = scanCurrentGame(s);
    return core.checkModUpdates(scan.mods, {
      catalogUrl: s.token ? `${s.apiBaseUrl}/api/downloads/catalog` : "",
      token: s.token || "",
    });
  });

  ipcMain.handle("mods:installWorkshopAutoSync", async () => {
    const s = loadState();
    const adapter = getAdapter(s.selectedGameId);
    const paths = adapter.detectPaths(s.pathOverrides[adapter.id] || {});
    if (!paths.localModsDir) {
      throw new Error("Core Keeper Mods folder not detected. Pick your game folder first.");
    }
    const sources = getBundledSources();
    const res = adapter.installBundledMod(sources.workshopAutoSyncDir, paths.localModsDir, "WorkshopAutoSync");
    return { ok: true, installedPath: res.installedPath, scan: scanCurrentGame(s) };
  });

  ipcMain.handle("mods:installEngineerBundle", async () => {
    const s = loadState();
    const adapter = getAdapter(s.selectedGameId);
    const paths = adapter.detectPaths(s.pathOverrides[adapter.id] || {});
    if (!paths.localModsDir) {
      throw new Error("Core Keeper Mods folder not detected. Pick your game folder first.");
    }
    const sources = getBundledSources();
    const res = adapter.installBundledMod(sources.engineerPackDir, paths.localModsDir, "EngineerPackBundle");
    return { ok: true, installedPath: res.installedPath, scan: scanCurrentGame(s) };
  });

  ipcMain.handle("mods:pickGameFolder", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Select Core Keeper Installation Folder",
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    const s = loadState();
    const gameDir = result.filePaths[0];
    const nextOverrides = {
      ...s.pathOverrides,
      [s.selectedGameId]: {
        ...(s.pathOverrides[s.selectedGameId] || {}),
        gameDir,
        localModsDir: path.join(gameDir, "CoreKeeper_Data", "StreamingAssets", "Mods"),
      },
    };
    saveState({ ...s, pathOverrides: nextOverrides });
    return { canceled: false, scan: scanCurrentGame(loadState()) };
  });

  ipcMain.handle("mods:launchGame", async () => {
    const s = loadState();
    const adapter = getAdapter(s.selectedGameId);
    await shell.openExternal(adapter.getLaunchUri());
    return { ok: true, uri: adapter.getLaunchUri() };
  });

  ipcMain.handle("util:openExternal", async (_e, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
    return { ok: true };
  });

  ipcMain.handle("util:copyText", (_e, text) => {
    clipboard.writeText(String(text || ""));
    return { ok: true };
  });

  // ---- Friends ----
  ipcMain.handle("friends:list", async () => getCloudClient(loadState()).getFriends());
  ipcMain.handle("friends:invite", async (_e, username) => getCloudClient(loadState()).inviteFriend(username));
  ipcMain.handle("friends:respond", async (_e, { requestId, action }) =>
    getCloudClient(loadState()).respondFriendRequest(requestId, action)
  );
  ipcMain.handle("friends:remove", async (_e, username) => getCloudClient(loadState()).removeFriend(username));

  // ---- Groups / Teams & Sync ----
  ipcMain.handle("groups:list", async () => getCloudClient(loadState()).getGroups());
  ipcMain.handle("groups:create", async (_e, { name, gameId }) =>
    getCloudClient(loadState()).createGroup(name, gameId)
  );
  ipcMain.handle("groups:invite", async (_e, { groupId, username }) =>
    getCloudClient(loadState()).inviteToGroup(groupId, username)
  );
  ipcMain.handle("groups:join", async (_e, groupId) => getCloudClient(loadState()).joinGroup(groupId));
  ipcMain.handle("groups:decline", async (_e, groupId) =>
    getCloudClient(loadState()).declineGroupInvite(groupId)
  );
  ipcMain.handle("groups:leave", async (_e, groupId) => getCloudClient(loadState()).leaveGroup(groupId));

  ipcMain.handle("groups:pushSync", async (_e, groupId) => {
    const s = loadState();
    const scan = scanCurrentGame(s);
    const enabledMods = scan.mods
      .filter((m) => m.enabled)
      .map((m) => ({
        modKey: m.modKey,
        source: m.source,
        sourceId: m.sourceId,
        name: m.name,
        version: m.version,
      }));
    const syncCode = core.encodeModpackCode({
      gameId: scan.gameId,
      name: `Team ${groupId.slice(0, 6)}`,
      mods: enabledMods,
      loadOrder: scan.loadOrder.filter((k) => enabledMods.some((m) => m.modKey === k)),
    });
    return getCloudClient(s).pushGroupSync(groupId, {
      mods: enabledMods,
      loadOrder: scan.loadOrder.filter((k) => enabledMods.some((m) => m.modKey === k)),
      syncCode,
    });
  });

  ipcMain.handle("groups:pullAndApplySync", async (_e, groupId) => {
    const s = loadState();
    const syncData = await getCloudClient(s).getGroupSync(groupId);
    const adapter = getAdapter(s.selectedGameId);
    const paths = adapter.detectPaths(s.pathOverrides[adapter.id] || {});
    const localMods = adapter.discoverMods(paths);
    const localConfig = adapter.readModConfig(paths.modConfigPath);

    const plan = core.planTeamSync(localMods, localConfig, syncData.mods, syncData.loadOrder);
    const applied = core.applySyncPlan({
      adapter,
      paths,
      localConfig,
      plan,
      bundledSources: getBundledSources(),
    });
    return { ok: true, revision: syncData.revision, plan, applied, scan: scanCurrentGame(s) };
  });

  // ---- Share: Code & .zip ----
  ipcMain.handle("share:exportCode", (_e, packName) => {
    const s = loadState();
    const scan = scanCurrentGame(s);
    const enabledMods = scan.mods.filter((m) => m.enabled);
    const code = core.encodeModpackCode({
      gameId: scan.gameId,
      name: packName || `${scan.gameName} Modpack`,
      mods: enabledMods,
      loadOrder: scan.loadOrder.filter((k) => enabledMods.some((m) => m.modKey === k)),
    });
    clipboard.writeText(code);
    return { ok: true, code, modCount: enabledMods.length };
  });

  ipcMain.handle("share:decodeCode", (_e, rawCode) => core.decodeModpackCode(rawCode));

  ipcMain.handle("share:applyCode", (_e, rawCode) => {
    const decoded = core.decodeModpackCode(rawCode);
    if (!decoded.ok) return decoded;
    const s = loadState();
    const adapter = getAdapter(s.selectedGameId);
    const paths = adapter.detectPaths(s.pathOverrides[adapter.id] || {});
    const localMods = adapter.discoverMods(paths);
    const localConfig = adapter.readModConfig(paths.modConfigPath);

    const plan = core.planTeamSync(localMods, localConfig, decoded.mods, decoded.loadOrder);
    const applied = core.applySyncPlan({
      adapter,
      paths,
      localConfig,
      plan,
      bundledSources: getBundledSources(),
    });
    return { ok: true, decoded, plan, applied, scan: scanCurrentGame(s) };
  });

  ipcMain.handle("share:exportZip", async (_e, includeLocalFolders = true) => {
    const s = loadState();
    const scan = scanCurrentGame(s);
    const enabledMods = scan.mods.filter((m) => m.enabled);
    const save = await dialog.showSaveDialog(mainWindow, {
      title: "Export Modpack ZIP",
      defaultPath: "CoreKeeper-Modpack.zip",
      filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
    });
    if (save.canceled || !save.filePath) return { canceled: true };

    const manifest = {
      format: "daisy-modpack-v1",
      gameId: scan.gameId,
      exportedAt: new Date().toISOString(),
      mods: enabledMods.map((m) => ({
        modKey: m.modKey,
        source: m.source,
        sourceId: m.sourceId,
        name: m.name,
        version: m.version,
        folderName: m.folderName,
      })),
      loadOrder: scan.loadOrder.filter((k) => enabledMods.some((m) => m.modKey === k)),
    };

    const folders = includeLocalFolders
      ? enabledMods
          .filter((m) => m.source === "local" || m.source === "exclusive" || m.source === "bundle")
          .map((m) => ({ dirPath: m.dirPath, folderName: m.folderName }))
      : [];

    const out = core.exportModpackZip(save.filePath, manifest, folders);
    return { canceled: false, ...out };
  });

  ipcMain.handle("share:importZip", async () => {
    const open = await dialog.showOpenDialog(mainWindow, {
      title: "Import Modpack ZIP",
      properties: ["openFile"],
      filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
    });
    if (open.canceled || !open.filePaths[0]) return { canceled: true };

    const s = loadState();
    const adapter = getAdapter(s.selectedGameId);
    const paths = adapter.detectPaths(s.pathOverrides[adapter.id] || {});
    const imported = core.importModpackZip(open.filePaths[0], paths.localModsDir);

    const localMods = adapter.discoverMods(paths);
    const localConfig = adapter.readModConfig(paths.modConfigPath);
    const plan = core.planTeamSync(
      localMods,
      localConfig,
      imported.manifest.mods || [],
      imported.manifest.loadOrder || []
    );
    const applied = core.applySyncPlan({
      adapter,
      paths,
      localConfig,
      plan,
      bundledSources: getBundledSources(),
    });
    return { canceled: false, ok: true, imported, plan, applied, scan: scanCurrentGame(s) };
  });

  // ---- Saved Modpacks (Profile, 4-pack limit, public & private) ----
  ipcMain.handle("modpacks:listPublic", async (_e, { q = "", gameId = "" } = {}) =>
    getCloudClient(loadState()).listPublicModpacks(q, gameId)
  );
  ipcMain.handle("modpacks:listMine", async () => getCloudClient(loadState()).listMyModpacks());
  ipcMain.handle("modpacks:saveCurrent", async (_e, { name, description = "", visibility = "public" } = {}) => {
    const s = loadState();
    const scan = scanCurrentGame(s);
    const enabledMods = scan.mods
      .filter((m) => m.enabled)
      .map((m) => ({
        modKey: m.modKey,
        source: m.source,
        sourceId: m.sourceId,
        name: m.name,
        version: m.version,
      }));
    const loadOrder = scan.loadOrder.filter((k) => enabledMods.some((m) => m.modKey === k));
    const modlistCode = core.encodeModpackCode({
      gameId: scan.gameId,
      name: name || `${scan.gameName} Modpack`,
      mods: enabledMods,
      loadOrder,
    });
    return getCloudClient(s).createModpack({
      name,
      description,
      visibility: visibility === "private" ? "private" : "public",
      gameId: scan.gameId,
      modlistCode,
      mods: enabledMods,
      loadOrder,
    });
  });
  ipcMain.handle("modpacks:update", async (_e, { id, payload }) =>
    getCloudClient(loadState()).updateModpack(id, payload)
  );
  ipcMain.handle("modpacks:delete", async (_e, id) => getCloudClient(loadState()).deleteModpack(id));
  ipcMain.handle("modpacks:apply", async (_e, modpack) => {
    const s = loadState();
    const adapter = getAdapter(s.selectedGameId);
    const paths = adapter.detectPaths(s.pathOverrides[adapter.id] || {});
    const localMods = adapter.discoverMods(paths);
    const localConfig = adapter.readModConfig(paths.modConfigPath);

    let mods = Array.isArray(modpack?.mods) ? modpack.mods : [];
    let loadOrder = Array.isArray(modpack?.loadOrder) ? modpack.loadOrder : [];
    if (mods.length === 0 && typeof modpack?.modlistCode === "string") {
      const decoded = core.decodeModpackCode(modpack.modlistCode);
      if (!decoded.ok) return decoded;
      mods = decoded.mods;
      loadOrder = decoded.loadOrder;
    }

    const plan = core.planTeamSync(localMods, localConfig, mods, loadOrder);
    const applied = core.applySyncPlan({
      adapter,
      paths,
      localConfig,
      plan,
      bundledSources: getBundledSources(),
    });
    return { ok: true, plan, applied, scan: scanCurrentGame(s) };
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 940,
    minHeight: 640,
    backgroundColor: "#11131a",
    title: "Daisy Mod Manager",
    icon: path.join(__dirname, "..", "build", process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(async () => {
  await initCore();
  registerIpc();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

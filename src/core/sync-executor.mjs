function matchesLocalMod(localMod, target) {
  const targetKey = String(target.modKey || target.id || "").toLowerCase();
  const targetSourceId = String(target.sourceId || "").toLowerCase();
  const targetName = String(target.name || "").toLowerCase();

  if (targetKey && String(localMod.modKey || "").toLowerCase() === targetKey) return true;
  if (
    target.source === "steam" &&
    localMod.source === "steam" &&
    targetSourceId &&
    String(localMod.sourceId || "").toLowerCase() === targetSourceId
  ) {
    return true;
  }
  if (targetName && String(localMod.name || "").toLowerCase() === targetName) return true;
  return false;
}

/**
 * Computes a complete sync plan comparing local mods/config against a target
 * team/code/zip mod list and load order.
 */
export function planTeamSync(localMods, localConfig, targetMods, targetLoadOrder = [], options = {}) {
  const disableExtras = options.disableExtras !== false;
  const disabledSet = new Set(localConfig?.disabledMods || []);
  const targets = Array.isArray(targetMods) ? targetMods : [];

  const toDownload = [];
  const toEnable = [];
  const matchedLocalKeys = new Set();
  const targetKeyToLocalKey = new Map();

  for (const target of targets) {
    const found = (localMods || []).find((lm) => matchesLocalMod(lm, target));
    const tKey = String(target.modKey || target.sourceId || target.name || "");
    if (!found) {
      toDownload.push({
        modKey: tKey,
        source: target.source || "steam",
        sourceId: String(target.sourceId || target.modKey || ""),
        name: target.name || tKey,
        version: target.version || "",
      });
      continue;
    }

    matchedLocalKeys.add(found.modKey);
    if (tKey) targetKeyToLocalKey.set(tKey, found.modKey);
    if (disabledSet.has(found.modKey)) {
      toEnable.push(found.modKey);
    }
  }

  const toDisable = [];
  if (disableExtras) {
    for (const lm of localMods || []) {
      if (!matchedLocalKeys.has(lm.modKey) && !disabledSet.has(lm.modKey)) {
        // Keep WorkshopAutoSync enabled when Steam mods need downloading
        if (lm.source === "exclusive" && toDownload.some((d) => d.source === "steam")) {
          continue;
        }
        toDisable.push(lm.modKey);
      }
    }
  }

  const resultingLoadOrder = [];
  const seen = new Set();
  const orderedSource = targetLoadOrder.length > 0
    ? targetLoadOrder
    : targets.map((t) => String(t.modKey || t.sourceId || t.name || ""));

  for (const rawKey of orderedSource) {
    const resolved = targetKeyToLocalKey.get(rawKey) || rawKey;
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      resultingLoadOrder.push(resolved);
    }
  }

  for (const lm of localMods || []) {
    if (!seen.has(lm.modKey)) {
      seen.add(lm.modKey);
      resultingLoadOrder.push(lm.modKey);
    }
  }

  return {
    toDownload,
    toEnable,
    toDisable,
    resultingLoadOrder,
  };
}

/**
 * Applies a sync plan cleanly to the adapter paths:
 * - Installs missing exclusive (WorkshopAutoSync) & bundled (IndustryLib+Engineer) mods
 * - Queues missing Steam Workshop mods for WorkshopAutoSync pre-launch download
 * - Updates Core Keeper config.json preferredLoadOrder & disabledMods
 */
export function applySyncPlan({
  adapter,
  paths,
  localConfig,
  plan,
  bundledSources = {},
}) {
  const installedBundled = [];
  const queuedSteamIds = [];
  const missingManual = [];
  const nextDisabled = new Set(localConfig?.disabledMods || []);

  for (const key of plan.toEnable) {
    nextDisabled.delete(key);
  }
  for (const key of plan.toDisable) {
    nextDisabled.add(key);
  }

  for (const item of plan.toDownload) {
    if (item.source === "exclusive" && bundledSources.workshopAutoSyncDir && paths.localModsDir) {
      const res = adapter.installBundledMod(
        bundledSources.workshopAutoSyncDir,
        paths.localModsDir,
        "WorkshopAutoSync"
      );
      installedBundled.push({ id: "workshop-autosync", path: res.installedPath });
    } else if (item.source === "bundle" && bundledSources.engineerPackDir && paths.localModsDir) {
      const res = adapter.installBundledMod(
        bundledSources.engineerPackDir,
        paths.localModsDir,
        "EngineerPackBundle"
      );
      installedBundled.push({ id: "engineer-pack-bundle", path: res.installedPath });
    } else if (item.source === "steam" && /^\d+$/.test(String(item.sourceId || ""))) {
      queuedSteamIds.push(String(item.sourceId));
    } else {
      missingManual.push(item);
    }
  }

  let queueResult = null;
  if (queuedSteamIds.length > 0 && paths.persistentDataPath) {
    queueResult = adapter.writePrelaunchWorkshopQueue(paths.persistentDataPath, queuedSteamIds);
    // Ensure WorkshopAutoSync is present if bundled source is available so pre-launch download runs
    if (bundledSources.workshopAutoSyncDir && paths.localModsDir && !installedBundled.some((b) => b.id === "workshop-autosync")) {
      const res = adapter.installBundledMod(
        bundledSources.workshopAutoSyncDir,
        paths.localModsDir,
        "WorkshopAutoSync"
      );
      installedBundled.push({ id: "workshop-autosync", path: res.installedPath });
    }
  }

  const nextConfig = adapter.writeModConfig(paths.modConfigPath, {
    ...(localConfig || {}),
    preferredLoadOrder: plan.resultingLoadOrder,
    disabledMods: [...nextDisabled],
  });

  return {
    installedBundled,
    queuedSteamIds,
    queuePath: queueResult?.queuePath || null,
    missingManual,
    config: nextConfig,
  };
}

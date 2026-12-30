export const LOAD_ORDER_CATEGORIES = [
  { id: "framework", tier: 0, label: "Framework / Lib" },
  { id: "sync", tier: 1, label: "Sync / Utility" },
  { id: "content", tier: 2, label: "Content / Overhaul" },
  { id: "gameplay", tier: 3, label: "Gameplay / Tweaks" },
  { id: "qol", tier: 4, label: "QoL / Inventory / Map" },
  { id: "ui-visual", tier: 5, label: "UI / Visual / Audio" },
];

function getCategoryMeta(id) {
  return LOAD_ORDER_CATEGORIES.find((c) => c.id === id) || LOAD_ORDER_CATEGORIES[3];
}

function buildReferencedDependencyNames(mods) {
  const refs = new Set();
  for (const mod of mods || []) {
    for (const dep of mod.dependencies || []) {
      const n = String(dep.modName || "").trim().toLowerCase();
      if (n) refs.add(n);
    }
  }
  return refs;
}

/**
 * Classifies a mod into its recommended load-order tier based on manifest hints
 * and community-recommended Core Keeper load-order conventions.
 */
export function categorizeMod(mod, allMods = []) {
  const name = String(mod?.name || "").toLowerCase();
  const display = String(mod?.displayName || "").toLowerCase();
  const combined = `${name} ${display}`;
  const refs = buildReferencedDependencyNames(allMods);

  if (
    refs.has(name) ||
    (mod?.guid && refs.has(String(mod.guid).toLowerCase())) ||
    /\b(corelib|industrylib|pugmod|harmony|modlib|framework|sdk|library|api)\b/.test(combined) ||
    /(lib|api|framework)$/.test(name)
  ) {
    return getCategoryMeta("framework");
  }

  if (/\b(workshopautosync|autosync|modsync|multiplayer|coop|lobby|sync)\b/.test(combined)) {
    return getCategoryMeta("sync");
  }

  if (/\b(engineer|automation|reactor|biome|boss|dungeon|world|overhaul|machine|pack|content|expansion|items|weapons|enemies|flora)\b/.test(combined)) {
    return getCategoryMeta("content");
  }

  if (/\b(health ?bars?|hud|ui|gui|sprites?|skins?|textures?|shaders?|colors?|music|audio|sound|sfx|fonts?|localization|translations?|lang|tooltips?)\b/.test(combined)) {
    return getCategoryMeta("ui-visual");
  }

  if (/\b(sort|stack|chests?|inventory|map|minimap|clock|tracker|search|filter|quick|auto|highlight|recipe browser|qol)\b/.test(combined)) {
    return getCategoryMeta("qol");
  }

  return getCategoryMeta("gameplay");
}

function findMatchingMod(depName, mods) {
  const needle = String(depName || "").trim().toLowerCase();
  if (!needle) return null;
  return (
    mods.find(
      (m) =>
        String(m.name || "").toLowerCase() === needle ||
        String(m.guid || "").toLowerCase() === needle ||
        String(m.modKey || "").toLowerCase() === needle
    ) || null
  );
}

/**
 * Deterministic topological sort honoring all dependencies, breaking ties by
 * recommended category tier (0..5) then alphabetical name.
 */
export function computeRecommendedLoadOrder(mods) {
  const list = [...(mods || [])];
  const categoryMap = new Map();
  for (const mod of list) {
    categoryMap.set(mod.modKey, categorizeMod(mod, list));
  }

  const keyToMod = new Map();
  for (const mod of list) {
    if (!keyToMod.has(mod.modKey)) keyToMod.set(mod.modKey, mod);
  }

  const uniqueMods = [...keyToMod.values()];
  const inDegree = new Map();
  const dependents = new Map();

  for (const mod of uniqueMods) {
    inDegree.set(mod.modKey, 0);
    dependents.set(mod.modKey, []);
  }

  for (const mod of uniqueMods) {
    const addedEdges = new Set();
    for (const dep of mod.dependencies || []) {
      const target = findMatchingMod(dep.modName, uniqueMods);
      if (!target || target.modKey === mod.modKey || addedEdges.has(target.modKey)) continue;
      addedEdges.add(target.modKey);
      dependents.get(target.modKey).push(mod.modKey);
      inDegree.set(mod.modKey, (inDegree.get(mod.modKey) || 0) + 1);
    }
  }

  const compareKeys = (a, b) => {
    const catA = categoryMap.get(a)?.tier ?? 9;
    const catB = categoryMap.get(b)?.tier ?? 9;
    if (catA !== catB) return catA - catB;
    const nameA = String(keyToMod.get(a)?.name || a).toLowerCase();
    const nameB = String(keyToMod.get(b)?.name || b).toLowerCase();
    return nameA.localeCompare(nameB);
  };

  const ready = uniqueMods
    .filter((m) => (inDegree.get(m.modKey) || 0) === 0)
    .map((m) => m.modKey)
    .sort(compareKeys);

  const ordered = [];
  const emitted = new Set();

  while (ready.length > 0) {
    const current = ready.shift();
    if (emitted.has(current)) continue;
    emitted.add(current);
    ordered.push(current);

    for (const depKey of dependents.get(current) || []) {
      const next = (inDegree.get(depKey) || 1) - 1;
      inDegree.set(depKey, next);
      if (next === 0) {
        ready.push(depKey);
        ready.sort(compareKeys);
      }
    }
  }

  const cycles = [];
  if (ordered.length < uniqueMods.length) {
    const remaining = uniqueMods
      .filter((m) => !emitted.has(m.modKey))
      .map((m) => m.modKey)
      .sort(compareKeys);
    cycles.push(...remaining);
    ordered.push(...remaining);
  }

  return {
    order: ordered,
    categories: Object.fromEntries([...categoryMap.entries()].map(([k, v]) => [k, v])),
    cycles,
  };
}

/**
 * Analyzes mods against current load order & disabled set to surface
 * missing dependencies, disabled dependencies, load-order violations,
 * incompatibilities/duplicates, and manifest warnings.
 */
export function analyzeMods(mods, currentOrder = [], disabledSet = new Set()) {
  const list = [...(mods || [])];
  const disabled = disabledSet instanceof Set ? disabledSet : new Set(disabledSet || []);
  const orderIndex = new Map();
  currentOrder.forEach((key, idx) => {
    if (!orderIndex.has(key)) orderIndex.set(key, idx);
  });

  const missingDependencies = [];
  const loadOrderViolations = [];
  const incompatibilities = [];
  const warnings = [];

  // Duplicate detection across sources (e.g., Steam + local sideload copy)
  const byName = new Map();
  const byKey = new Map();
  for (const mod of list) {
    const isEnabled = !disabled.has(mod.modKey);
    if (mod.manifestError) {
      warnings.push({
        modKey: mod.modKey,
        modName: mod.name,
        message: `Manifest issue: ${mod.manifestError}`,
      });
    }
    if (mod.disableScripts && isEnabled) {
      warnings.push({
        modKey: mod.modKey,
        modName: mod.name,
        message: "Scripts are disabled in manifest (asset-only mode).",
      });
    }

    const nameKey = String(mod.name || "").trim().toLowerCase();
    if (nameKey) {
      if (!byName.has(nameKey)) byName.set(nameKey, []);
      byName.get(nameKey).push(mod);
    }
    if (!byKey.has(mod.modKey)) byKey.set(mod.modKey, []);
    byKey.get(mod.modKey).push(mod);
  }

  for (const [nameKey, group] of byName.entries()) {
    if (group.length > 1) {
      const enabledDupes = group.filter((m) => !disabled.has(m.modKey));
      if (enabledDupes.length > 1) {
        incompatibilities.push({
          type: "duplicate",
          modKeys: enabledDupes.map((m) => m.modKey),
          message: `Duplicate copies of '${nameKey}' installed (${enabledDupes.map((m) => m.source).join(", ")}). Disable or remove one.`,
        });
      }
    }
  }

  for (const mod of list) {
    if (disabled.has(mod.modKey)) continue;

    // Dependencies check
    for (const dep of mod.dependencies || []) {
      const target = findMatchingMod(dep.modName, list);
      if (!target) {
        if (dep.required) {
          missingDependencies.push({
            modKey: mod.modKey,
            modName: mod.name,
            dependency: dep.modName,
            status: "missing",
            message: `'${mod.displayName || mod.name}' requires missing mod '${dep.modName}'.`,
          });
        }
        continue;
      }

      if (disabled.has(target.modKey)) {
        missingDependencies.push({
          modKey: mod.modKey,
          modName: mod.name,
          dependency: target.name,
          dependencyKey: target.modKey,
          status: "disabled",
          message: `'${mod.displayName || mod.name}' depends on disabled mod '${target.displayName || target.name}'.`,
        });
        continue;
      }

      const modIdx = orderIndex.has(mod.modKey) ? orderIndex.get(mod.modKey) : Number.MAX_SAFE_INTEGER;
      const depIdx = orderIndex.has(target.modKey) ? orderIndex.get(target.modKey) : Number.MAX_SAFE_INTEGER;
      if (depIdx > modIdx) {
        loadOrderViolations.push({
          modKey: mod.modKey,
          modName: mod.name,
          dependencyKey: target.modKey,
          dependencyName: target.name,
          message: `'${target.displayName || target.name}' must load BEFORE '${mod.displayName || mod.name}'.`,
        });
      }
    }

    // Explicit incompatibilities declared in manifest
    for (const conflictName of mod.incompatibilities || []) {
      const conflict = findMatchingMod(conflictName, list);
      if (conflict && !disabled.has(conflict.modKey)) {
        const pair = [mod.modKey, conflict.modKey].sort();
        const exists = incompatibilities.some(
          (i) => i.type === "declared" && i.modKeys[0] === pair[0] && i.modKeys[1] === pair[1]
        );
        if (!exists) {
          incompatibilities.push({
            type: "declared",
            modKeys: pair,
            message: `'${mod.displayName || mod.name}' is incompatible with '${conflict.displayName || conflict.name}'.`,
          });
        }
      }
    }
  }

  return {
    missingDependencies,
    loadOrderViolations,
    incompatibilities,
    warnings,
    healthy:
      missingDependencies.length === 0 &&
      loadOrderViolations.length === 0 &&
      incompatibilities.length === 0,
  };
}

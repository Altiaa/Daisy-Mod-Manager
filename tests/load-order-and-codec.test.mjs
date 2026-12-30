import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeMods,
  categorizeMod,
  computeRecommendedLoadOrder,
} from "../src/core/load-order-engine.mjs";
import { decodeModpackCode, encodeModpackCode } from "../src/core/modpack-codec.mjs";

test("Auto-categorization assigns recommended Core Keeper tiers", () => {
  const mods = [
    { modKey: "k_health", name: "HealthBars", displayName: "Enemy Health Bars", dependencies: [] },
    { modKey: "k_qol", name: "QuickStack", displayName: "Auto Quick Stack Chests", dependencies: [] },
    { modKey: "k_eng", name: "Engineer_by_Daisy", displayName: "Daisy the Engineer's Pack", dependencies: [{ modName: "IndustryLib_by_Daisy", required: true }] },
    { modKey: "k_sync", name: "WorkshopAutoSync", displayName: "Workshop Auto-Sync", dependencies: [] },
    { modKey: "k_ind", name: "IndustryLib_by_Daisy", displayName: "IndustryLib", dependencies: [{ modName: "CoreLib", required: true }] },
    { modKey: "k_core", name: "CoreLib", displayName: "CoreLib", dependencies: [] },
  ];

  assert.equal(categorizeMod(mods.find((m) => m.name === "CoreLib"), mods).id, "framework");
  assert.equal(categorizeMod(mods.find((m) => m.name === "IndustryLib_by_Daisy"), mods).id, "framework");
  assert.equal(categorizeMod(mods.find((m) => m.name === "WorkshopAutoSync"), mods).id, "sync");
  assert.equal(categorizeMod(mods.find((m) => m.name === "Engineer_by_Daisy"), mods).id, "content");
  assert.equal(categorizeMod(mods.find((m) => m.name === "QuickStack"), mods).id, "qol");
  assert.equal(categorizeMod(mods.find((m) => m.name === "HealthBars"), mods).id, "ui-visual");

  const rec = computeRecommendedLoadOrder(mods);
  assert.equal(rec.cycles.length, 0);
  // Dependencies must strictly precede dependents
  assert.ok(rec.order.indexOf("k_core") < rec.order.indexOf("k_ind"));
  assert.ok(rec.order.indexOf("k_ind") < rec.order.indexOf("k_eng"));
  assert.ok(rec.order.indexOf("k_sync") < rec.order.indexOf("k_qol"));
  assert.ok(rec.order.indexOf("k_qol") < rec.order.indexOf("k_health"));
});

test("Topological sort detects cycles cleanly without hanging", () => {
  const mods = [
    { modKey: "a", name: "ModA", dependencies: [{ modName: "ModB", required: true }] },
    { modKey: "b", name: "ModB", dependencies: [{ modName: "ModA", required: true }] },
  ];
  const rec = computeRecommendedLoadOrder(mods);
  assert.equal(rec.order.length, 2);
  assert.equal(rec.cycles.length, 2);
});

test("Diagnostics catches missing/disabled deps, load-order violations, duplicates, and conflicts", () => {
  const mods = [
    {
      modKey: "eng",
      name: "Engineer_by_Daisy",
      displayName: "Engineer",
      source: "bundle",
      dependencies: [
        { modName: "IndustryLib_by_Daisy", required: true },
        { modName: "MissingLib", required: true },
      ],
      incompatibilities: ["OldPowerMod"],
    },
    { modKey: "ind", name: "IndustryLib_by_Daisy", displayName: "IndustryLib", source: "bundle", dependencies: [] },
    { modKey: "old", name: "OldPowerMod", displayName: "OldPowerMod", source: "steam", dependencies: [] },
    { modKey: "dup1", name: "MapTeleport", displayName: "MapTeleport", source: "steam", dependencies: [] },
    { modKey: "dup2", name: "MapTeleport", displayName: "MapTeleport", source: "local", dependencies: [] },
  ];

  // Disabled dependency + wrong load order when enabled
  const diag1 = analyzeMods(mods, ["eng", "ind", "old", "dup1", "dup2"], new Set(["ind"]));
  assert.equal(diag1.healthy, false);
  assert.equal(diag1.missingDependencies.some((d) => d.dependency === "MissingLib" && d.status === "missing"), true);
  assert.equal(diag1.missingDependencies.some((d) => d.dependency === "IndustryLib_by_Daisy" && d.status === "disabled"), true);
  assert.equal(diag1.incompatibilities.some((c) => c.type === "declared"), true);
  assert.equal(diag1.incompatibilities.some((c) => c.type === "duplicate"), true);

  const diag2 = analyzeMods(mods, ["eng", "ind", "old", "dup1", "dup2"], new Set());
  assert.equal(diag2.loadOrderViolations.length, 1);
  assert.equal(diag2.loadOrderViolations[0].dependencyKey, "ind");
});

test("DMM1 multi-source modpack codec round-trips, sanitizes paste, reads legacy CKMODS1, and rejects bad input", () => {
  const code = encodeModpackCode({
    gameId: "core-keeper",
    name: "Daisy Squad Pack",
    mods: [
      { modKey: "corelib", source: "steam", sourceId: "3673289586", name: "CoreLib", version: "2.1.0" },
      { modKey: "ws_sync", source: "exclusive", sourceId: "WorkshopAutoSync", name: "WorkshopAutoSync", version: "1.0.0" },
      { modKey: "eng", source: "bundle", sourceId: "engineer-pack-bundle", name: "IndustryLib_by_Daisy + Engineer_by_Daisy", version: "0.1.0-alpha" },
    ],
    loadOrder: ["corelib", "ws_sync", "eng"],
  });

  assert.ok(code.startsWith("DMM1:"));
  const messy = `  \r\n\`"${code.slice(0, 15)}\n${code.slice(15)}"\`  `;
  const decoded = decodeModpackCode(messy);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.format, "DMM1");
  assert.equal(decoded.gameId, "core-keeper");
  assert.equal(decoded.mods.length, 3);
  assert.deepEqual(decoded.loadOrder, ["corelib", "ws_sync", "eng"]);

  // Legacy CKMODS1 code compatibility (3673289586 in base36 = 1oor9f6)
  const legacy = decodeModpackCode(`CKMODS1:${(3673289586n).toString(36)}.${(3673560740n).toString(36)}|J:AbC99`);
  assert.equal(legacy.ok, true);
  assert.equal(legacy.format, "CKMODS1");
  assert.equal(legacy.joinString, "AbC99");
  assert.equal(legacy.mods[0].sourceId, "3673289586");
  assert.equal(legacy.mods[1].sourceId, "3673560740");

  // Reject malformed codes
  assert.equal(decodeModpackCode("").ok, false);
  assert.equal(decodeModpackCode("BAD1:abc").ok, false);
  assert.equal(decodeModpackCode("DMM1:!!!notbase64!!!").ok, false);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createCoreKeeperAdapter,
  parseSteamLibraryFoldersVdf,
  PRELAUNCH_QUEUE_FILE,
} from "../src/core/adapters/core-keeper-adapter.mjs";
import {
  buildZipBuffer,
  exportModpackZip,
  importModpackZip,
  inspectModpackZip,
  parseZipBuffer,
} from "../src/core/zip-bundle.mjs";
import { checkModUpdates } from "../src/core/update-checker.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("Parses Steam libraryfolders.vdf cleanly", () => {
  const vdf = `
    "libraryfolders"
    {
      "0" { "path" "C:\\\\Program Files (x86)\\\\Steam" }
      "1" { "path" "D:\\\\SteamLibrary" }
      "2" { "path" "d:\\\\SteamLibrary" }
    }
  `;
  const libs = parseSteamLibraryFoldersVdf(vdf);
  assert.deepEqual(libs, ["C:\\Program Files (x86)\\Steam", "D:\\SteamLibrary"]);
});

test("Core Keeper adapter discovers mock mods, preserves config.json fields, and writes pre-launch queue", () => {
  const tmp = makeTempDir("dmm-ck-");
  try {
    const workshopDir = path.join(tmp, "workshop");
    const localModsDir = path.join(tmp, "localMods");
    const persistentDataPath = path.join(tmp, "persistent");
    const modConfigPath = path.join(tmp, "mods", "config.json");

    fs.mkdirSync(path.join(workshopDir, "3673289586"), { recursive: true });
    fs.writeFileSync(
      path.join(workshopDir, "3673289586", "ModManifest.json"),
      JSON.stringify({ guid: "guid-corelib", name: "CoreLib", displayName: "CoreLib", version: "2.0.0", dependencies: [] })
    );

    fs.mkdirSync(path.join(localModsDir, "WorkshopAutoSync"), { recursive: true });
    fs.writeFileSync(
      path.join(localModsDir, "WorkshopAutoSync", "ModManifest.json"),
      JSON.stringify({ guid: "guid-ws", name: "WorkshopAutoSync", displayName: "Workshop Auto-Sync", version: "1.0.0" })
    );

    const adapter = createCoreKeeperAdapter();
    const discovered = adapter.discoverMods({ workshopDir, localModsDir });
    assert.equal(discovered.length, 2);
    assert.equal(discovered.find((m) => m.name === "CoreLib").source, "steam");
    assert.equal(discovered.find((m) => m.name === "WorkshopAutoSync").source, "exclusive");

    adapter.writeModConfig(modConfigPath, {
      version: "1.3.0.6",
      unsupportedModsToLoad: ["legacy-guid"],
      preferredLoadOrder: ["guid-corelib", "guid-ws"],
      disabledMods: ["guid-ws"],
    });
    const readBack = adapter.readModConfig(modConfigPath);
    assert.equal(readBack.version, "1.3.0.6");
    assert.deepEqual(readBack.unsupportedModsToLoad, ["legacy-guid"]);
    assert.deepEqual(readBack.preferredLoadOrder, ["guid-corelib", "guid-ws"]);
    assert.deepEqual(readBack.disabledMods, ["guid-ws"]);

    const q = adapter.writePrelaunchWorkshopQueue(persistentDataPath, ["3673289586", "0", "bad", "3673560740", "3673289586"]);
    assert.equal(q.count, 2);
    assert.equal(fs.readFileSync(path.join(persistentDataPath, PRELAUNCH_QUEUE_FILE), "utf8"), "3673289586,3673560740");
    assert.equal(adapter.getLaunchUri(), "steam://rungameid/1621690");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("ZIP modpack export, inspect, import round-trip, and path traversal rejection", () => {
  const tmp = makeTempDir("dmm-zip-");
  try {
    const modDir = path.join(tmp, "srcMod");
    fs.mkdirSync(path.join(modDir, "Scripts"), { recursive: true });
    fs.writeFileSync(path.join(modDir, "ModManifest.json"), JSON.stringify({ name: "MyLocalMod", version: "1.0.0" }));
    fs.writeFileSync(path.join(modDir, "Scripts", "Test.cs"), "// hello core keeper");

    const zipPath = path.join(tmp, "out", "pack.zip");
    const exported = exportModpackZip(
      zipPath,
      { format: "daisy-modpack-v1", gameId: "core-keeper", mods: [{ modKey: "MyLocalMod", source: "local", name: "MyLocalMod" }], loadOrder: ["MyLocalMod"] },
      [{ dirPath: modDir, folderName: "MyLocalMod" }]
    );
    assert.equal(exported.entryCount, 3);
    assert.ok(fs.existsSync(zipPath));

    const inspected = inspectModpackZip(zipPath);
    assert.equal(inspected.manifest.gameId, "core-keeper");
    assert.equal(inspected.bundledFileCount, 2);

    const extractDir = path.join(tmp, "extracted");
    const imported = importModpackZip(zipPath, extractDir);
    assert.equal(imported.extractedFiles.length, 2);
    assert.equal(
      fs.readFileSync(path.join(extractDir, "MyLocalMod", "Scripts", "Test.cs"), "utf8"),
      "// hello core keeper"
    );

    // Path traversal must be rejected
    assert.throws(() => buildZipBuffer([{ entryName: "../evil.txt", data: Buffer.from("nope") }]), /Unsafe zip entry path/);
    // Craft raw ZIP containing traversal header check
    const good = buildZipBuffer([{ entryName: "ok.txt", data: Buffer.from("ok") }]);
    assert.equal(parseZipBuffer(good).length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Update checker flags newer Steam Workshop timestamps and Daisy catalog versions", async () => {
  const oldMtime = Date.parse("2026-12-01T00:00:00.000Z");
  const newerUnix = Math.floor(Date.parse("2026-12-29T00:00:00.000Z") / 1000);
  const mockFetch = async (url) => {
    if (String(url).includes("GetPublishedFileDetails")) {
      return {
        ok: true,
        async json() {
          return {
            response: {
              publishedfiledetails: [
                { publishedfileid: "3673289586", result: 1, title: "CoreLib", time_updated: newerUnix },
              ],
            },
          };
        },
      };
    }
    return {
      ok: true,
      async json() {
        return {
          items: [{ id: "workshop-autosync", version: "1.1.0" }],
        };
      },
    };
  };

  const out = await checkModUpdates(
    [
      { modKey: "k_core", source: "steam", sourceId: "3673289586", name: "CoreLib", mtimeMs: oldMtime },
      { modKey: "k_ws", source: "exclusive", name: "WorkshopAutoSync", version: "1.0.0" },
    ],
    { fetchImpl: mockFetch, catalogUrl: "https://mod.daisy-logs.zip/api/downloads/catalog", token: "tok" }
  );

  assert.equal(out.errors.length, 0);
  assert.equal(out.results.k_core.updateAvailable, true);
  assert.equal(out.results.k_ws.updateAvailable, true);
  assert.equal(out.results.k_ws.remoteVersion, "1.1.0");
});

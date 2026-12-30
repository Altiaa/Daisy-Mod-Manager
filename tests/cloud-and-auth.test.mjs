import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createCoreKeeperAdapter, PRELAUNCH_QUEUE_FILE } from "../src/core/adapters/core-keeper-adapter.mjs";
import { createCloudClient } from "../src/core/cloud-client.mjs";
import { startDesktopGoogleLogin } from "../src/core/desktop-auth.mjs";
import { applySyncPlan, planTeamSync } from "../src/core/sync-executor.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("startDesktopGoogleLogin completes full loopback PKCE handshake against mock mod.daisy-logs.zip", async () => {
  const issuedCodes = new Map();

  const mockCloud = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/auth/desktop/start") {
      const redirectUri = url.searchParams.get("redirect_uri");
      const challenge = url.searchParams.get("code_challenge");
      const state = url.searchParams.get("state");
      const code = "one_time_code_123";
      issuedCodes.set(code, challenge);
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      target.searchParams.set("state", state);
      res.writeHead(302, { Location: target.toString() });
      res.end();
      return;
    }
    if (url.pathname === "/api/auth/desktop/exchange" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const parsed = JSON.parse(body);
        const expected = issuedCodes.get(parsed.code);
        const actual = crypto.createHash("sha256").update(parsed.codeVerifier).digest("base64url");
        if (!expected || expected !== actual) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "PKCE mismatch" }));
          return;
        }
        issuedCodes.delete(parsed.code);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, token: "tok_desktop_abc", expiresAt: "2027-01-30T00:00:00Z", user: { username: "daisy" } }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockCloud.listen(0, "127.0.0.1", resolve));
  const cloudPort = mockCloud.address().port;
  const baseUrl = `http://127.0.0.1:${cloudPort}`;

  try {
    const loginRes = await startDesktopGoogleLogin({
      baseUrl,
      openExternal: async (startUrl) => {
        // Simulate browser following /auth/desktop/start -> redirect to loopback /callback
        const step1 = await fetch(startUrl, { redirect: "manual" });
        const cbUrl = step1.headers.get("location");
        await fetch(cbUrl);
      },
      timeoutMs: 5000,
    });

    assert.equal(loginRes.token, "tok_desktop_abc");
    assert.equal(loginRes.user.username, "daisy");
  } finally {
    await new Promise((resolve) => mockCloud.close(resolve));
  }
});

test("createCloudClient always sends Authorization Bearer and X-Daisy-Client: mod-manager", async () => {
  const seenHeaders = [];
  const client = createCloudClient({
    baseUrl: "https://mod.daisy-logs.zip",
    token: "secret_tok",
    fetchImpl: async (url, init) => {
      seenHeaders.push({ url, headers: init.headers });
      return { ok: true, async json() { return { ok: true, mod: { id: "workshop-autosync" } }; } };
    },
  });
  await client.downloadWorkshopAutoSync();
  assert.equal(seenHeaders[0].headers.Authorization, "Bearer secret_tok");
  assert.equal(seenHeaders[0].headers["X-Daisy-Client"], "mod-manager");
});

test("planTeamSync + applySyncPlan installs exclusive/bundled mods, enables disabled mods, updates config.json, and queues Steam IDs", () => {
  const tmp = makeTempDir("dmm-sync-");
  try {
    const bundledWs = path.join(tmp, "bundle_ws");
    const bundledEng = path.join(tmp, "bundle_eng");
    fs.mkdirSync(bundledWs, { recursive: true });
    fs.writeFileSync(path.join(bundledWs, "ModManifest.json"), JSON.stringify({ name: "WorkshopAutoSync", version: "1.0.0" }));
    fs.mkdirSync(bundledEng, { recursive: true });
    fs.writeFileSync(path.join(bundledEng, "bundle-manifest.json"), JSON.stringify({ name: "IndustryLib_by_Daisy + Engineer_by_Daisy" }));

    const localModsDir = path.join(tmp, "game", "Mods");
    const persistentDataPath = path.join(tmp, "persistent");
    const modConfigPath = path.join(tmp, "config.json");

    const localMods = [
      { modKey: "k_core", source: "steam", sourceId: "3673289586", name: "CoreLib" },
      { modKey: "k_extra", source: "steam", sourceId: "9999999999", name: "ExtraMod" },
    ];
    const localConfig = {
      version: "1.3.0",
      unsupportedModsToLoad: [],
      preferredLoadOrder: ["k_extra", "k_core"],
      disabledMods: ["k_core"],
    };

    const targetMods = [
      { modKey: "k_core", source: "steam", sourceId: "3673289586", name: "CoreLib" },
      { modKey: "k_missing", source: "steam", sourceId: "3673560740", name: "MapTeleport" },
      { modKey: "ws", source: "exclusive", sourceId: "WorkshopAutoSync", name: "WorkshopAutoSync" },
      { modKey: "eng", source: "bundle", sourceId: "engineer-pack-bundle", name: "IndustryLib_by_Daisy + Engineer_by_Daisy" },
    ];
    const targetLoadOrder = ["k_core", "ws", "eng", "k_missing"];

    const plan = planTeamSync(localMods, localConfig, targetMods, targetLoadOrder);
    assert.deepEqual(plan.toEnable, ["k_core"]);
    assert.deepEqual(plan.toDisable, ["k_extra"]);
    assert.equal(plan.toDownload.length, 3);

    const adapter = createCoreKeeperAdapter();
    const applied = applySyncPlan({
      adapter,
      paths: { localModsDir, persistentDataPath, modConfigPath },
      localConfig,
      plan,
      bundledSources: { workshopAutoSyncDir: bundledWs, engineerPackDir: bundledEng },
    });

    assert.equal(applied.installedBundled.length, 2);
    assert.deepEqual(applied.queuedSteamIds, ["3673560740"]);
    assert.ok(fs.existsSync(path.join(localModsDir, "WorkshopAutoSync", "ModManifest.json")));
    assert.ok(fs.existsSync(path.join(localModsDir, "EngineerPackBundle", "bundle-manifest.json")));
    assert.equal(fs.readFileSync(path.join(persistentDataPath, PRELAUNCH_QUEUE_FILE), "utf8"), "3673560740");

    const updatedConfig = adapter.readModConfig(modConfigPath);
    assert.equal(updatedConfig.disabledMods.includes("k_core"), false);
    assert.equal(updatedConfig.disabledMods.includes("k_extra"), true);
    assert.equal(updatedConfig.preferredLoadOrder[0], "k_core");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

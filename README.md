# Daisy Mod Manager (`Daisy-Mod-Manager-by-Daisy`)

> Part of **Daisy_Logs.zip** (`daisy-logs.zip` • `mod.daisy-logs.zip`) — Built by Daisy

Windows desktop mod manager for **Core Keeper** (built with an extensible game-adapter architecture so more games can be added later).

## Features
- **Google Sign-In & Immutable Usernames** via `https://mod.daisy-logs.zip` (PKCE loopback OAuth, plus offline mode).
- **Exclusive `WorkshopAutoSync` Installer** (bundled directly inside the Mod Manager).
- **Bundled `IndustryLib_by_Daisy + Engineer_by_Daisy`** card & wiki link (`https://wiki.daisy-logs.zip`).
- **Friends & Teams Sync (Recommended):** Invite friends by `@username`, create teams, push/pull the exact mod list & load order, and queue missing Steam Workshop mods for automatic download on launch via `WorkshopAutoSync`.
- **Adjustable Load Order & Recommended Auto-Categorization:** Tiered sorting (`Framework` -> `Sync` -> `Content` -> `Gameplay` -> `QoL` -> `UI/Visual`) honoring all manifest dependencies.
- **Diagnostics:** Missing dependencies (with 1-click enable for disabled mods), load-order violations, incompatibilities/duplicate mods, and Steam Workshop + Daisy catalog update checks.
- **Share Without a Team:** Long multi-source shareable codes (`DMM1:...`, also reads legacy `CKMODS1:...`) and standard `.zip` modpack export/import (with path-traversal protection).

## Development & Packaging
```powershell
npm install
npm test
npm start
npm run package:dir
```

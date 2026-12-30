# AGENT_README — Daisy Mod Manager (`GIT_Daisy_Mod_Manager`)

## Basic Idea
Cross-game Electron desktop mod manager (Core Keeper 1.3.0.6 adapter first) synced with `mod.daisy-logs.zip`: Google OAuth login (PKCE), Friends by immutable username, Teams/Groups mod & load-order sync, exclusive `WorkshopAutoSync` installer, bundled `IndustryLib_by_Daisy + Engineer_by_Daisy`, recommended load-order auto-categorization, dependency/incompatibility/update checks, and `.zip` / `DMM1:` code sharing.

## 6-Question Intake Spec
1. **Target Platforms:** Windows Desktop (Electron)
2. **Connectivity / Hosting:** Connects to `https://mod.daisy-logs.zip` (shared D1) + Steam Workshop update checks; supports offline mode
3. **Distribution / Packaging:** `mod.daisy-logs.zip` (Phase 2), future Steam & mod.io
4. **Tech Stack, Plugins & Commands:** Electron 35, electron-builder 26, Pure ESM Node core, Node built-in test runner
5. **GitHub Release Goal & Public Name (-by-Daisy):** `Daisy-Mod-Manager-by-Daisy`
6. **Repository Mode (GIT_ vs LOCAL_):** `GIT_`

## Plan & Notes Rule
- `PLAN\PLAN_V1\PLAN.txt` is immutable once finalized (no OS `+R` lock).
- Small amendments go in `PLAN\PLAN_V1\PLAN_notes.txt`. When it exceeds 40 lines, start `PLAN_V2\`.

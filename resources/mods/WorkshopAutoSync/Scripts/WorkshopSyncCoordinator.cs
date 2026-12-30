using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using PugMod;
using Steamworks;
using Steamworks.Data;
using Steamworks.Ugc;
using UnityEngine;

namespace WorkshopAutoSync
{
    public enum SyncState
    {
        Idle,
        Checking,
        Downloading,
        Restarting,
        Error
    }

    public sealed class WorkshopSyncCoordinator
    {
        public const string MOD_NAME = "WorkshopAutoSync";
        public const uint CORE_KEEPER_APP_ID = 1621690U;
        public const string LOBBY_KEY_MODS = "ck_autosync_workshop_ids";
        public const string LOBBY_KEY_JOIN = "ck_autosync_join_string";
        public const string REJOIN_FILE_NAME = "autosync_rejoin_lobby.txt";
        public const string PRELAUNCH_QUEUE_FILE_NAME = "autosync_prelaunch_queue.txt";

        private const int PER_ITEM_TIMEOUT_MS = 300000;
        private const int PROGRESS_UPDATE_DELAY_MS = 150;

        private readonly object _stateLock = new object();
        private SyncState _state = SyncState.Idle;
        private string _statusMessage = string.Empty;
        private int _completedCount = 0;
        private int _totalCount = 0;
        private float _currentItemProgress = 0f;

        private CancellationTokenSource _cts;
        private Action _pendingMainThreadAction;
        private bool _restartQueued = false;

        public SyncState State
        {
            get
            {
                lock (_stateLock)
                {
                    return _state;
                }
            }
        }

        public string StatusMessage
        {
            get
            {
                lock (_stateLock)
                {
                    return _statusMessage;
                }
            }
        }

        public int CompletedCount
        {
            get
            {
                lock (_stateLock)
                {
                    return _completedCount;
                }
            }
        }

        public int TotalCount
        {
            get
            {
                lock (_stateLock)
                {
                    return _totalCount;
                }
            }
        }

        public float CurrentItemProgress
        {
            get
            {
                lock (_stateLock)
                {
                    return _currentItemProgress;
                }
            }
        }

        public bool IsBusy
        {
            get
            {
                lock (_stateLock)
                {
                    return _state == SyncState.Checking ||
                           _state == SyncState.Downloading ||
                           _state == SyncState.Restarting;
                }
            }
        }

        public static string RejoinFilePath
        {
            get
            {
                return Path.Combine(Application.persistentDataPath, REJOIN_FILE_NAME);
            }
        }

        public static string PrelaunchQueueFilePath
        {
            get
            {
                return Path.Combine(Application.persistentDataPath, PRELAUNCH_QUEUE_FILE_NAME);
            }
        }

        public void ProcessPrelaunchQueueOnStartup()
        {
            string path = PrelaunchQueueFilePath;
            if (!File.Exists(path))
            {
                return;
            }

            string content = null;
            try
            {
                content = File.ReadAllText(path);
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to read pre-launch queue file: {1}", MOD_NAME, ex.Message));
            }
            finally
            {
                try
                {
                    if (File.Exists(path))
                    {
                        File.Delete(path);
                    }
                }
                catch (Exception ex)
                {
                    UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to delete pre-launch queue file: {1}", MOD_NAME, ex.Message));
                }
            }

            List<ulong> ids = ModCodeCodec.ParseLobbyPayload(content);
            if (ids.Count == 0)
            {
                return;
            }

            UnityEngine.Debug.Log(string.Format("[{0}] Processing {1} pre-launch Workshop ID(s) from Daisy Mod Manager.", MOD_NAME, ids.Count));
            BeginSync(ids, 0UL, string.Empty, "Daisy Mod Manager", false);
        }

        public List<ulong> GetEnabledLocalWorkshopIds()
        {
            List<ulong> result = new List<ulong>();
            Loader loader = Loader.Instance;
            if (loader == null)
            {
                return result;
            }

            try
            {
                HashSet<long> loadedIds = new HashSet<long>();
                IEnumerable<LoadedMod> loadedMods = loader.LoadedMods;
                if (loadedMods != null)
                {
                    foreach (LoadedMod loaded in loadedMods)
                    {
                        if (loaded != null && loaded.ModId > 0L)
                        {
                            loadedIds.Add(loaded.ModId);
                        }
                    }
                }

                HashSet<ulong> seen = new HashSet<ulong>();
                IEnumerable<Loader.Mod> allMods = loader.Mods;
                if (allMods != null)
                {
                    foreach (Loader.Mod mod in allMods)
                    {
                        if (mod.Source != ModSource.SteamWorkshop) continue;
                        if (mod.ModId <= 0L) continue;

                        string modKey = Loader.GetModKey(mod.Metadata);
                        if (loader.IsModDisabled(modKey)) continue;
                        if (!loadedIds.Contains(mod.ModId)) continue;

                        ulong id = (ulong)mod.ModId;
                        if (seen.Add(id))
                        {
                            result.Add(id);
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to read enabled Workshop mods: {1}", MOD_NAME, ex.Message));
            }

            result.Sort();
            return result;
        }

        public string GetCurrentJoinString()
        {
            try
            {
                NetworkingManager networking = Manager.networking;
                if (networking != null && !string.IsNullOrEmpty(networking.CurrentSessionID))
                {
                    return networking.CurrentSessionID;
                }
            }
            catch (Exception)
            {
                // Manager.networking may not be initialized yet during early startup.
            }

            return string.Empty;
        }

        public string GenerateLocalModCode(bool includeJoinString)
        {
            List<ulong> ids = GetEnabledLocalWorkshopIds();
            string joinString = includeJoinString ? GetCurrentJoinString() : null;
            return ModCodeCodec.EncodeModCode(ids, joinString);
        }

        public void BeginSync(
            IEnumerable<ulong> targetWorkshopIds,
            ulong lobbyId,
            string joinString,
            string sourceLabel,
            bool verifyWorkshopAppId)
        {
            if (targetWorkshopIds == null)
            {
                return;
            }

            List<ulong> targets = new List<ulong>();
            HashSet<ulong> seen = new HashSet<ulong>();
            foreach (ulong id in targetWorkshopIds)
            {
                if (id != 0UL && seen.Add(id))
                {
                    targets.Add(id);
                }
            }

            if (targets.Count == 0)
            {
                return;
            }

            if (!SteamClient.IsValid)
            {
                SetError("Steam client is not initialized.");
                return;
            }

            CancellationToken token;
            lock (_stateLock)
            {
                if (_state == SyncState.Checking ||
                    _state == SyncState.Downloading ||
                    _state == SyncState.Restarting)
                {
                    return;
                }

                if (_cts != null)
                {
                    _cts.Dispose();
                }
                _cts = new CancellationTokenSource();
                token = _cts.Token;
                _restartQueued = false;
                _state = SyncState.Checking;
                _completedCount = 0;
                _totalCount = targets.Count;
                _currentItemProgress = 0f;
                _statusMessage = string.Format("Checking {0} mod(s) from {1}...", targets.Count, sourceLabel);
            }

            // Snapshot PugMod state on the Unity main thread before entering background async work.
            List<ulong> enabledList = GetEnabledLocalWorkshopIds();
            HashSet<ulong> enabledSet = new HashSet<ulong>(enabledList);
            Dictionary<ulong, string> disabledModKeys = CollectDisabledWorkshopModKeys();
            string effectiveJoin = string.IsNullOrEmpty(joinString) ? GetCurrentJoinString() : joinString.Trim();

            UnityEngine.Debug.Log(string.Format("[{0}] Checking {1} target Workshop ID(s) from {2}.", MOD_NAME, targets.Count, sourceLabel));

            Task unused = RunSyncAsync(targets, enabledSet, disabledModKeys, lobbyId, effectiveJoin, sourceLabel, verifyWorkshopAppId, token);
        }

        public void CancelSync()
        {
            lock (_stateLock)
            {
                if (_cts != null && !_cts.IsCancellationRequested)
                {
                    _cts.Cancel();
                }

                if (_state == SyncState.Checking || _state == SyncState.Downloading)
                {
                    _state = SyncState.Idle;
                    _statusMessage = "Sync canceled.";
                    _currentItemProgress = 0f;
                }
            }
        }

        public void ClearError()
        {
            lock (_stateLock)
            {
                if (_state == SyncState.Error)
                {
                    _state = SyncState.Idle;
                    _statusMessage = string.Empty;
                }
            }
        }

        public void TickMainThread()
        {
            Action actionToRun = null;
            lock (_stateLock)
            {
                if (_pendingMainThreadAction != null)
                {
                    actionToRun = _pendingMainThreadAction;
                    _pendingMainThreadAction = null;
                }
            }

            if (actionToRun != null)
            {
                actionToRun();
            }
        }

        private Dictionary<ulong, string> CollectDisabledWorkshopModKeys()
        {
            Dictionary<ulong, string> result = new Dictionary<ulong, string>();
            Loader loader = Loader.Instance;
            if (loader == null)
            {
                return result;
            }

            try
            {
                IEnumerable<Loader.Mod> allMods = loader.Mods;
                if (allMods == null)
                {
                    return result;
                }

                foreach (Loader.Mod mod in allMods)
                {
                    if (mod.Source != ModSource.SteamWorkshop) continue;
                    if (mod.ModId <= 0L) continue;

                    string modKey = Loader.GetModKey(mod.Metadata);
                    if (loader.IsModDisabled(modKey))
                    {
                        ulong id = (ulong)mod.ModId;
                        if (!result.ContainsKey(id))
                        {
                            result[id] = modKey;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to read disabled Workshop mods: {1}", MOD_NAME, ex.Message));
            }

            return result;
        }

        private async Task RunSyncAsync(
            List<ulong> targets,
            HashSet<ulong> enabledLocalIds,
            Dictionary<ulong, string> disabledModKeys,
            ulong lobbyId,
            string joinString,
            string sourceLabel,
            bool verifyWorkshopAppId,
            CancellationToken ct)
        {
            try
            {
                List<ulong> missingOrDisabled = new List<ulong>();
                for (int i = 0; i < targets.Count; i++)
                {
                    if (!enabledLocalIds.Contains(targets[i]))
                    {
                        missingOrDisabled.Add(targets[i]);
                    }
                }

                if (missingOrDisabled.Count == 0)
                {
                    UnityEngine.Debug.Log(string.Format("[{0}] All {1} Workshop mod(s) from {2} are already enabled.", MOD_NAME, targets.Count, sourceLabel));
                    SetIdle();
                    return;
                }

                List<string> keysToEnable = new List<string>();
                List<ulong> toDownload = new List<ulong>();

                for (int i = 0; i < missingOrDisabled.Count; i++)
                {
                    ct.ThrowIfCancellationRequested();
                    ulong modId = missingOrDisabled[i];

                    string disabledKey;
                    if (disabledModKeys.TryGetValue(modId, out disabledKey))
                    {
                        keysToEnable.Add(disabledKey);
                    }

                    PublishedFileId fileId = new PublishedFileId();
                    fileId.Value = modId;
                    Item ugcItem = new Item(fileId);

                    if (!ugcItem.IsInstalled || ugcItem.NeedsUpdate)
                    {
                        if (verifyWorkshopAppId)
                        {
                            Item? queried = await SteamUGC.QueryFileAsync(fileId);
                            if (!queried.HasValue || queried.Value.ConsumerApp.Value != CORE_KEEPER_APP_ID)
                            {
                                UnityEngine.Debug.Log(string.Format("[{0}] Skipping non-Core Keeper Workshop ID {1}.", MOD_NAME, modId));
                                continue;
                            }
                        }

                        toDownload.Add(modId);
                    }
                }

                bool reEnabledAny = keysToEnable.Count > 0;
                if (reEnabledAny)
                {
                    List<string> keysCopy = new List<string>(keysToEnable);
                    EnqueueMainThread(delegate
                    {
                        Loader loader = Loader.Instance;
                        if (loader == null) return;
                        for (int k = 0; k < keysCopy.Count; k++)
                        {
                            try
                            {
                                loader.SetModDisabled(keysCopy[k], false);
                                UnityEngine.Debug.Log(string.Format("[{0}] Re-enabled locally disabled mod key '{1}'.", MOD_NAME, keysCopy[k]));
                            }
                            catch (Exception ex)
                            {
                                UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to re-enable mod '{1}': {2}", MOD_NAME, keysCopy[k], ex.Message));
                            }
                        }
                    });
                }

                bool downloadedAny = false;
                List<ulong> failedIds = new List<ulong>();

                if (toDownload.Count > 0)
                {
                    UpdateProgress(SyncState.Downloading, 0, toDownload.Count, 0f,
                        string.Format("Downloading {0} missing Workshop mod(s)...", toDownload.Count));

                    for (int i = 0; i < toDownload.Count; i++)
                    {
                        ct.ThrowIfCancellationRequested();
                        ulong modId = toDownload[i];
                        int displayIndex = i + 1;

                        PublishedFileId fileId = new PublishedFileId();
                        fileId.Value = modId;
                        Item item = new Item(fileId);

                        UpdateProgress(SyncState.Downloading, i, toDownload.Count, 0f,
                            string.Format("Subscribing mod {0}/{1} ({2})...", displayIndex, toDownload.Count, modId));

                        bool subscribed = await item.Subscribe();
                        if (!subscribed)
                        {
                            UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to subscribe Workshop item {1}.", MOD_NAME, modId));
                            failedIds.Add(modId);
                            continue;
                        }

                        UpdateProgress(SyncState.Downloading, i, toDownload.Count, 0f,
                            string.Format("Downloading mod {0}/{1} ({2})...", displayIndex, toDownload.Count, modId));

                        bool downloaded = false;
                        using (CancellationTokenSource itemTimeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct))
                        {
                            itemTimeoutCts.CancelAfter(PER_ITEM_TIMEOUT_MS);
                            int capturedIndex = i;
                            int capturedTotal = toDownload.Count;
                            ulong capturedId = modId;

                            downloaded = await SteamUGC.DownloadAsync(
                                fileId,
                                delegate(float p)
                                {
                                    UpdateProgress(
                                        SyncState.Downloading,
                                        capturedIndex,
                                        capturedTotal,
                                        p,
                                        string.Format("Downloading mod {0}/{1} ({2}): {3}%",
                                            capturedIndex + 1,
                                            capturedTotal,
                                            capturedId,
                                            Mathf.RoundToInt(Mathf.Clamp01(p) * 100f)));
                                },
                                PROGRESS_UPDATE_DELAY_MS,
                                itemTimeoutCts.Token);
                        }

                        if (!downloaded)
                        {
                            UnityEngine.Debug.LogWarning(string.Format("[{0}] Download failed or timed out for Workshop item {1}.", MOD_NAME, modId));
                            failedIds.Add(modId);
                            continue;
                        }

                        downloadedAny = true;
                        UpdateProgress(SyncState.Downloading, i + 1, toDownload.Count, 1f,
                            string.Format("Downloaded mod {0}/{1} ({2}).", displayIndex, toDownload.Count, modId));
                    }
                }

                ct.ThrowIfCancellationRequested();

                if (failedIds.Count > 0)
                {
                    string failedCsv = string.Join(", ", failedIds.ConvertAll(delegate(ulong id) { return id.ToString(); }).ToArray());
                    SetError(string.Format("Failed to download {0} mod(s): {1}. Restart canceled.", failedIds.Count, failedCsv));
                    UnityEngine.Debug.LogError(string.Format("[{0}] Aborting restart due to failed Workshop item(s): {1}", MOD_NAME, failedCsv));
                    return;
                }

                if (!downloadedAny && !reEnabledAny)
                {
                    UnityEngine.Debug.Log(string.Format("[{0}] No Workshop changes required.", MOD_NAME));
                    SetIdle();
                    return;
                }

                lock (_stateLock)
                {
                    if (_restartQueued)
                    {
                        return;
                    }
                    _restartQueued = true;
                    _state = SyncState.Restarting;
                    _currentItemProgress = 1f;
                    _statusMessage = "All mods ready! Restarting Core Keeper in 3s...";
                }

                ulong finalLobbyId = lobbyId;
                string finalJoin = joinString;
                EnqueueMainThread(delegate
                {
                    SaveRejoinTargetAndRestart(finalLobbyId, finalJoin);
                });
            }
            catch (OperationCanceledException)
            {
                UnityEngine.Debug.Log(string.Format("[{0}] Sync canceled by user.", MOD_NAME));
                SetIdle();
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogError(string.Format("[{0}] Workshop sync error: {1}", MOD_NAME, ex));
                SetError(string.Format("Sync error: {0}", ex.Message));
            }
        }

        private void SaveRejoinTargetAndRestart(ulong lobbyId, string joinString)
        {
            try
            {
                if (lobbyId != 0UL || !string.IsNullOrEmpty(joinString))
                {
                    string payload = ModCodeCodec.FormatRejoinFile(lobbyId, joinString, DateTime.UtcNow);
                    File.WriteAllText(RejoinFilePath, payload);
                    UnityEngine.Debug.Log(string.Format("[{0}] Saved rejoin target (lobby={1}, hasJoinString={2}).",
                        MOD_NAME, lobbyId, !string.IsNullOrEmpty(joinString)));
                }

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "cmd.exe";
                psi.Arguments = string.Format("/C timeout /t 3 /nobreak > NUL && start \"\" \"steam://rungameid/{0}\"", CORE_KEEPER_APP_ID);
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                Process.Start(psi);

                UnityEngine.Debug.Log(string.Format("[{0}] Relauncher spawned. Quitting Core Keeper...", MOD_NAME));
                Application.Quit();
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogError(string.Format("[{0}] Failed to save rejoin target or restart game: {1}", MOD_NAME, ex));
                SetError(string.Format("Restart failed: {0}", ex.Message));
            }
        }

        private void EnqueueMainThread(Action action)
        {
            lock (_stateLock)
            {
                Action previous = _pendingMainThreadAction;
                if (previous == null)
                {
                    _pendingMainThreadAction = action;
                }
                else
                {
                    _pendingMainThreadAction = delegate
                    {
                        previous();
                        action();
                    };
                }
            }
        }

        private void UpdateProgress(SyncState state, int completed, int total, float itemProgress, string message)
        {
            lock (_stateLock)
            {
                _state = state;
                _completedCount = completed;
                _totalCount = total;
                _currentItemProgress = itemProgress;
                _statusMessage = message;
            }
        }

        private void SetIdle()
        {
            lock (_stateLock)
            {
                _state = SyncState.Idle;
                _statusMessage = string.Empty;
                _currentItemProgress = 0f;
            }
        }

        private void SetError(string message)
        {
            lock (_stateLock)
            {
                _state = SyncState.Error;
                _statusMessage = message;
                _currentItemProgress = 0f;
            }
        }
    }
}

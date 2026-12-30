using System;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using HarmonyLib;
using Steamworks;
using Steamworks.Data;
using UnityEngine;

namespace WorkshopAutoSync
{
    public sealed class AutoRejoinController
    {
        private const float SETTLE_DELAY_SECONDS = 1.0f;
        private const float MAX_STARTUP_WAIT_SECONDS = 45.0f;
        private static readonly TimeSpan REJOIN_MAX_AGE = TimeSpan.FromMinutes(5);

        private bool _hasPendingRejoin = false;
        private RejoinRecord _pending;
        private float _elapsedWait = 0f;
        private float _readyTimer = 0f;
        private string _statusMessage = string.Empty;

        public bool HasPendingRejoin
        {
            get { return _hasPendingRejoin; }
        }

        public string StatusMessage
        {
            get { return _statusMessage; }
        }

        public void LoadPendingRejoinOnStartup()
        {
            string path = WorkshopSyncCoordinator.RejoinFilePath;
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
                UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to read rejoin file: {1}", WorkshopSyncCoordinator.MOD_NAME, ex.Message));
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
                    UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to delete rejoin file: {1}", WorkshopSyncCoordinator.MOD_NAME, ex.Message));
                }
            }

            RejoinRecord record;
            if (!ModCodeCodec.TryParseRejoinFile(content, DateTime.UtcNow, REJOIN_MAX_AGE, out record))
            {
                UnityEngine.Debug.Log(string.Format("[{0}] Ignoring expired or invalid rejoin file.", WorkshopSyncCoordinator.MOD_NAME));
                return;
            }

            _pending = record;
            _hasPendingRejoin = true;
            _elapsedWait = 0f;
            _readyTimer = 0f;
            _statusMessage = "Waiting for title screen to auto-rejoin host...";

            UnityEngine.Debug.Log(string.Format("[{0}] Pending auto-rejoin queued (lobby={1}, hasJoinString={2}).",
                WorkshopSyncCoordinator.MOD_NAME, record.LobbyId, !string.IsNullOrEmpty(record.JoinString)));
        }

        public void CancelPendingRejoin()
        {
            if (!_hasPendingRejoin)
            {
                return;
            }

            _hasPendingRejoin = false;
            _statusMessage = string.Empty;
            UnityEngine.Debug.Log(string.Format("[{0}] Auto-rejoin canceled by user.", WorkshopSyncCoordinator.MOD_NAME));
        }

        public void Update()
        {
            if (!_hasPendingRejoin)
            {
                return;
            }

            float dt = Time.unscaledDeltaTime;
            _elapsedWait += dt;

            if (_elapsedWait > MAX_STARTUP_WAIT_SECONDS)
            {
                _hasPendingRejoin = false;
                _statusMessage = string.Empty;
                UnityEngine.Debug.LogWarning(string.Format("[{0}] Auto-rejoin timed out waiting for title screen.", WorkshopSyncCoordinator.MOD_NAME));
                return;
            }

            bool steamReady = false;
            NetworkingManager networking = null;
            SceneHandler sceneHandler = null;
            LoadManager loadManager = null;

            try
            {
                steamReady = SteamClient.IsValid;
                networking = Manager.networking;
                sceneHandler = Manager.sceneHandler;
                loadManager = Manager.load;
            }
            catch (Exception)
            {
                return;
            }

            if (!steamReady || networking == null || sceneHandler == null || loadManager == null)
            {
                _readyTimer = 0f;
                return;
            }

            if (!sceneHandler.isTitle || loadManager.IsLoading())
            {
                _readyTimer = 0f;
                return;
            }

            _readyTimer += dt;
            if (_readyTimer < SETTLE_DELAY_SECONDS)
            {
                return;
            }

            RejoinRecord target = _pending;
            _hasPendingRejoin = false;
            _statusMessage = string.Empty;

            if (!string.IsNullOrEmpty(target.JoinString))
            {
                UnityEngine.Debug.Log(string.Format("[{0}] Auto-rejoining via ProcessJoinRequest({1}).",
                    WorkshopSyncCoordinator.MOD_NAME, target.JoinString));
                try
                {
                    MethodInfo processJoin = AccessTools.Method(typeof(NetworkingManager), "ProcessJoinRequest", new Type[] { typeof(string) });
                    if (processJoin != null)
                    {
                        processJoin.Invoke(networking, new object[] { target.JoinString });
                    }
                    else
                    {
                        networking.OfflineSession = false;
                        networking.JoinSessionDirect(target.JoinString, false);
                    }
                }
                catch (Exception ex)
                {
                    UnityEngine.Debug.LogError(string.Format("[{0}] ProcessJoinRequest failed: {1}",
                        WorkshopSyncCoordinator.MOD_NAME, ex));
                }
            }
            else if (target.LobbyId != 0UL)
            {
                UnityEngine.Debug.Log(string.Format("[{0}] Auto-rejoining raw Steam lobby {1}.",
                    WorkshopSyncCoordinator.MOD_NAME, target.LobbyId));
                SteamId sid = new SteamId();
                sid.Value = target.LobbyId;
                Task<Lobby?> unused = SteamMatchmaking.JoinLobbyAsync(sid);
            }
        }
    }
}

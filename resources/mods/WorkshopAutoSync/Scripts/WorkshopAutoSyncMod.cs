using System;
using System.Collections.Generic;
using HarmonyLib;
using PugMod;
using Steamworks;
using Steamworks.Data;
using UnityEngine;

namespace WorkshopAutoSync
{
    public class WorkshopAutoSyncMod : IMod
    {
        private WorkshopSyncCoordinator _coordinator;
        private AutoRejoinController _rejoinController;
        private WorkshopSyncOverlay _overlay;
        private Harmony _harmony;

        private Lobby? _hostedLobby;
        private string _publishedJoinString;
        private ulong _lastHandledLobbyId = 0UL;
        private bool _eventsSubscribed = false;

        public void EarlyInit()
        {
        }

        public void Init()
        {
            _coordinator = new WorkshopSyncCoordinator();
            _rejoinController = new AutoRejoinController();

            _harmony = new Harmony("daisy.corekeeper.workshopautosync");
            WorkshopSyncPatches.Apply(_harmony, _coordinator);

            SubscribeSteamEvents();
            _rejoinController.LoadPendingRejoinOnStartup();
            if (!_rejoinController.HasPendingRejoin)
            {
                _coordinator.ProcessPrelaunchQueueOnStartup();
            }
            _overlay = WorkshopSyncOverlay.Create(_coordinator, _rejoinController);

            List<ulong> localIds = _coordinator.GetEnabledLocalWorkshopIds();
            UnityEngine.Debug.Log(string.Format("[{0}] Initialized for Core Keeper 1.3.0.6 ({1} enabled Steam Workshop mod(s)). Press F8 for mod code panel.",
                WorkshopSyncCoordinator.MOD_NAME, localIds.Count));
        }

        public void Shutdown()
        {
            UnsubscribeSteamEvents();

            if (_coordinator != null)
            {
                _coordinator.CancelSync();
            }

            if (_rejoinController != null)
            {
                _rejoinController.CancelPendingRejoin();
            }

            WorkshopSyncPatches.Unpatch(_harmony);
            _harmony = null;

            if (_overlay != null)
            {
                UnityEngine.Object.Destroy(_overlay.gameObject);
                _overlay = null;
            }

            _hostedLobby = null;
            _publishedJoinString = null;
            _lastHandledLobbyId = 0UL;
        }

        public void ModObjectLoaded(UnityEngine.Object obj)
        {
        }

        public bool CanBeUnloaded()
        {
            return false;
        }

        public void Update()
        {
            if (_coordinator != null)
            {
                _coordinator.TickMainThread();
            }

            if (_rejoinController != null)
            {
                _rejoinController.Update();
            }

            TryPublishHostedJoinString();
        }

        private void SubscribeSteamEvents()
        {
            if (_eventsSubscribed)
            {
                return;
            }

            SteamMatchmaking.OnLobbyCreated += OnLobbyCreated;
            SteamMatchmaking.OnLobbyEntered += OnLobbyEntered;
            SteamMatchmaking.OnLobbyDataChanged += OnLobbyDataChanged;
            _eventsSubscribed = true;
        }

        private void UnsubscribeSteamEvents()
        {
            if (!_eventsSubscribed)
            {
                return;
            }

            SteamMatchmaking.OnLobbyCreated -= OnLobbyCreated;
            SteamMatchmaking.OnLobbyEntered -= OnLobbyEntered;
            SteamMatchmaking.OnLobbyDataChanged -= OnLobbyDataChanged;
            _eventsSubscribed = false;
        }

        private void OnLobbyCreated(Result result, Lobby lobby)
        {
            if (result != Result.OK || _coordinator == null)
            {
                return;
            }

            _hostedLobby = lobby;
            _publishedJoinString = null;

            List<ulong> enabledWorkshopIds = _coordinator.GetEnabledLocalWorkshopIds();
            string payload = ModCodeCodec.FormatLobbyPayload(enabledWorkshopIds);
            lobby.SetData(WorkshopSyncCoordinator.LOBBY_KEY_MODS, payload);

            UnityEngine.Debug.Log(string.Format("[{0}] Published {1} enabled Workshop mod ID(s) to Steam lobby {2}.",
                WorkshopSyncCoordinator.MOD_NAME, enabledWorkshopIds.Count, lobby.Id.Value));

            TryPublishHostedJoinString();
        }

        private void TryPublishHostedJoinString()
        {
            if (!_hostedLobby.HasValue || _coordinator == null || !SteamClient.IsValid)
            {
                return;
            }

            string currentSessionId = _coordinator.GetCurrentJoinString();
            if (string.IsNullOrEmpty(currentSessionId))
            {
                return;
            }

            if (string.Equals(currentSessionId, _publishedJoinString, StringComparison.Ordinal))
            {
                return;
            }

            Lobby lobby = _hostedLobby.Value;
            lobby.SetData(WorkshopSyncCoordinator.LOBBY_KEY_JOIN, currentSessionId);
            _publishedJoinString = currentSessionId;

            UnityEngine.Debug.Log(string.Format("[{0}] Published join string to Steam lobby {1}.",
                WorkshopSyncCoordinator.MOD_NAME, lobby.Id.Value));
        }

        private void OnLobbyEntered(Lobby lobby)
        {
            HandleRemoteLobby(lobby);
        }

        private void OnLobbyDataChanged(Lobby lobby)
        {
            HandleRemoteLobby(lobby);
        }

        private void HandleRemoteLobby(Lobby lobby)
        {
            if (_coordinator == null || !SteamClient.IsValid)
            {
                return;
            }

            if (lobby.Id.Value == 0UL || lobby.IsOwnedBy(SteamClient.SteamId))
            {
                return;
            }

            if (_lastHandledLobbyId == lobby.Id.Value || _coordinator.IsBusy)
            {
                return;
            }

            string rawIds = lobby.GetData(WorkshopSyncCoordinator.LOBBY_KEY_MODS);
            if (string.IsNullOrEmpty(rawIds))
            {
                // Host may not have WorkshopAutoSync (handled by ModInfoRPC fallback) or data hasn't arrived yet.
                return;
            }

            List<ulong> hostIds = ModCodeCodec.ParseLobbyPayload(rawIds);
            if (hostIds.Count == 0)
            {
                return;
            }

            string joinString = lobby.GetData(WorkshopSyncCoordinator.LOBBY_KEY_JOIN);
            if (string.IsNullOrEmpty(joinString))
            {
                joinString = _coordinator.GetCurrentJoinString();
            }

            _lastHandledLobbyId = lobby.Id.Value;
            _coordinator.BeginSync(hostIds, lobby.Id.Value, joinString, "Host Lobby", false);
        }
    }
}

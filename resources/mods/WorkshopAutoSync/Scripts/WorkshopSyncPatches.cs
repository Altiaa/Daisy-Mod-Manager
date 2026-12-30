using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using UnityEngine;

namespace WorkshopAutoSync
{
    public static class WorkshopSyncPatches
    {
        private static WorkshopSyncCoordinator _coordinator;
        private static FieldInfo _modsToCheckField;
        private static FieldInfo _allModsReceivedField;
        private static FieldInfo _modCheckIdField;
        private static MethodInfo _chatRenderTextMethod;
        private static readonly HashSet<ulong> _handledRpcIds = new HashSet<ulong>();

        public static void Apply(Harmony harmony, WorkshopSyncCoordinator coordinator)
        {
            _coordinator = coordinator;
            _handledRpcIds.Clear();

            if (harmony == null)
            {
                return;
            }

            ApplyNetworkClientStartPatch(harmony);
            ApplyChatWindowPatch(harmony);
        }

        public static void Unpatch(Harmony harmony)
        {
            if (harmony != null)
            {
                try
                {
                    harmony.UnpatchSelf();
                }
                catch (Exception ex)
                {
                    UnityEngine.Debug.LogWarning(string.Format("[{0}] Failed to unpatch Harmony: {1}", WorkshopSyncCoordinator.MOD_NAME, ex.Message));
                }
            }

            _coordinator = null;
            _handledRpcIds.Clear();
        }

        public static void ResetRpcTracking()
        {
            _handledRpcIds.Clear();
        }

        private static void ApplyNetworkClientStartPatch(Harmony harmony)
        {
            try
            {
                Type targetType = AccessTools.TypeByName("NetworkClientStartSystem");
                if (targetType == null)
                {
                    UnityEngine.Debug.LogWarning(string.Format("[{0}] NetworkClientStartSystem not found; joiner-only fallback disabled.", WorkshopSyncCoordinator.MOD_NAME));
                    return;
                }

                MethodInfo targetMethod = AccessTools.Method(targetType, "UpdateModChecks");
                if (targetMethod == null)
                {
                    UnityEngine.Debug.LogWarning(string.Format("[{0}] NetworkClientStartSystem.UpdateModChecks not found; joiner-only fallback disabled.", WorkshopSyncCoordinator.MOD_NAME));
                    return;
                }

                _modsToCheckField = AccessTools.Field(targetType, "modsToCheck");
                _allModsReceivedField = AccessTools.Field(targetType, "allModsReceived");

                Type modCheckType = AccessTools.TypeByName("NetworkClientStartSystem+ModCheck");
                if (modCheckType != null)
                {
                    _modCheckIdField = AccessTools.Field(modCheckType, "modId");
                }

                MethodInfo prefix = AccessTools.Method(typeof(WorkshopSyncPatches), "UpdateModChecksPrefix");
                harmony.Patch(targetMethod, new HarmonyMethod(prefix), null, null, null, null);
                UnityEngine.Debug.Log(string.Format("[{0}] Patched NetworkClientStartSystem.UpdateModChecks (joiner-only fallback enabled).", WorkshopSyncCoordinator.MOD_NAME));
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning(string.Format("[{0}] Could not patch NetworkClientStartSystem.UpdateModChecks: {1}", WorkshopSyncCoordinator.MOD_NAME, ex.Message));
            }
        }

        private static void ApplyChatWindowPatch(Harmony harmony)
        {
            try
            {
                MethodInfo targetMethod = AccessTools.Method(typeof(ChatWindow), "Deactivate", new Type[] { typeof(bool) });
                if (targetMethod == null)
                {
                    UnityEngine.Debug.LogWarning(string.Format("[{0}] ChatWindow.Deactivate(bool) not found; chat commands disabled.", WorkshopSyncCoordinator.MOD_NAME));
                    return;
                }

                _chatRenderTextMethod = AccessTools.Method(typeof(ChatWindow), "RenderText", new Type[] { typeof(string) });

                MethodInfo prefix = AccessTools.Method(typeof(WorkshopSyncPatches), "ChatWindowDeactivatePrefix");
                harmony.Patch(targetMethod, new HarmonyMethod(prefix), null, null, null, null);
                UnityEngine.Debug.Log(string.Format("[{0}] Patched ChatWindow.Deactivate (/modcode and /modsync enabled).", WorkshopSyncCoordinator.MOD_NAME));
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning(string.Format("[{0}] Could not patch ChatWindow.Deactivate: {1}", WorkshopSyncCoordinator.MOD_NAME, ex.Message));
            }
        }

        private static bool UpdateModChecksPrefix(object __instance)
        {
            if (_coordinator == null || __instance == null || _modsToCheckField == null || _allModsReceivedField == null)
            {
                return true;
            }

            if (_coordinator.IsBusy)
            {
                // Hold off Core Keeper's mod.io check dialog while Steam Workshop sync runs.
                return false;
            }

            try
            {
                bool allModsReceived = (bool)_allModsReceivedField.GetValue(__instance);
                IList modsToCheck = _modsToCheckField.GetValue(__instance) as IList;

                if (!allModsReceived || modsToCheck == null || modsToCheck.Count == 0)
                {
                    if (modsToCheck == null || modsToCheck.Count == 0)
                    {
                        _handledRpcIds.Clear();
                    }
                    return true;
                }

                List<ulong> candidateIds = new List<ulong>();
                for (int i = 0; i < modsToCheck.Count; i++)
                {
                    object modCheck = modsToCheck[i];
                    if (modCheck == null) continue;

                    FieldInfo idField = _modCheckIdField;
                    if (idField == null)
                    {
                        idField = AccessTools.Field(modCheck.GetType(), "modId");
                        _modCheckIdField = idField;
                    }
                    if (idField == null) continue;

                    long rawId = (long)idField.GetValue(modCheck);
                    if (rawId <= 0L) continue;

                    ulong id = (ulong)rawId;
                    if (_handledRpcIds.Add(id))
                    {
                        candidateIds.Add(id);
                    }
                }

                if (candidateIds.Count == 0)
                {
                    return true;
                }

                string joinString = _coordinator.GetCurrentJoinString();
                UnityEngine.Debug.Log(string.Format("[{0}] Intercepted {1} mod ID(s) from ModInfoRPC; checking Steam Workshop...",
                    WorkshopSyncCoordinator.MOD_NAME, candidateIds.Count));

                _coordinator.BeginSync(candidateIds, 0UL, joinString, "Host (ModInfoRPC)", true);
                return false;
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning(string.Format("[{0}] UpdateModChecksPrefix error: {1}", WorkshopSyncCoordinator.MOD_NAME, ex.Message));
                return true;
            }
        }

        private static bool ChatWindowDeactivatePrefix(ChatWindow __instance, ref bool commit)
        {
            if (!commit || __instance == null || _coordinator == null)
            {
                return true;
            }

            try
            {
                string raw = __instance.GetInputText();
                if (string.IsNullOrEmpty(raw))
                {
                    return true;
                }

                string text = raw.Trim();
                if (text.StartsWith("/modcode", StringComparison.OrdinalIgnoreCase))
                {
                    bool includeJoin = text.IndexOf("join", StringComparison.OrdinalIgnoreCase) >= 0;
                    string code = _coordinator.GenerateLocalModCode(includeJoin);
                    GUIUtility.systemCopyBuffer = code;

                    int count = _coordinator.GetEnabledLocalWorkshopIds().Count;
                    string msg = includeJoin
                        ? string.Format("[WorkshopAutoSync] Copied mod code + join ID ({0} Workshop mod(s)) to clipboard.", count)
                        : string.Format("[WorkshopAutoSync] Copied mod code ({0} Workshop mod(s)) to clipboard.", count);
                    ShowLocalChatMessage(__instance, msg);

                    commit = false;
                    return true;
                }

                if (text.StartsWith("/modsync", StringComparison.OrdinalIgnoreCase))
                {
                    string arg = text.Length > 8 ? text.Substring(8).Trim() : string.Empty;
                    if (string.IsNullOrEmpty(arg))
                    {
                        arg = GUIUtility.systemCopyBuffer;
                    }

                    ParsedModCode parsed;
                    string error;
                    if (!ModCodeCodec.TryDecodeModCode(arg, out parsed, out error))
                    {
                        ShowLocalChatMessage(__instance, "[WorkshopAutoSync] " + error);
                    }
                    else
                    {
                        ShowLocalChatMessage(__instance,
                            string.Format("[WorkshopAutoSync] Syncing {0} Workshop mod(s) from code...", parsed.WorkshopIds.Count));
                        _coordinator.BeginSync(parsed.WorkshopIds, 0UL, parsed.JoinString, "Chat /modsync", false);
                    }

                    commit = false;
                    return true;
                }
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning(string.Format("[{0}] Chat command error: {1}", WorkshopSyncCoordinator.MOD_NAME, ex.Message));
            }

            return true;
        }

        private static void ShowLocalChatMessage(ChatWindow chatWindow, string message)
        {
            UnityEngine.Debug.Log(message);
            if (chatWindow == null || _chatRenderTextMethod == null)
            {
                return;
            }

            try
            {
                _chatRenderTextMethod.Invoke(chatWindow, new object[] { message });
            }
            catch (Exception)
            {
                // Local echo is best-effort only.
            }
        }
    }
}

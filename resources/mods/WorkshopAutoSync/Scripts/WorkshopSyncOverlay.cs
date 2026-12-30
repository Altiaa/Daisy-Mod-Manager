using System;
using System.Collections.Generic;
using UnityEngine;

namespace WorkshopAutoSync
{
    public class WorkshopSyncOverlay : MonoBehaviour
    {
        private const int WINDOW_ID = 16216908;

        private WorkshopSyncCoordinator _coordinator;
        private AutoRejoinController _rejoinController;
        private bool _showPanel = false;
        private string _pasteCodeInput = string.Empty;
        private string _feedbackMessage = string.Empty;
        private Rect _windowRect = new Rect(0f, 0f, 460f, 250f);
        private bool _windowPositioned = false;

        public static WorkshopSyncOverlay Create(WorkshopSyncCoordinator coordinator, AutoRejoinController rejoinController)
        {
            GameObject go = new GameObject("WorkshopAutoSyncOverlay");
            DontDestroyOnLoad(go);
            WorkshopSyncOverlay overlay = go.AddComponent<WorkshopSyncOverlay>();
            overlay._coordinator = coordinator;
            overlay._rejoinController = rejoinController;
            return overlay;
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.F8))
            {
                _showPanel = !_showPanel;
                if (_showPanel && !_windowPositioned)
                {
                    _windowRect.x = Mathf.Max(20f, (Screen.width - _windowRect.width) * 0.5f);
                    _windowRect.y = Mathf.Max(20f, (Screen.height - _windowRect.height) * 0.5f);
                    _windowPositioned = true;
                }
            }
        }

        private void OnGUI()
        {
            if (_coordinator == null || _rejoinController == null)
            {
                return;
            }

            DrawStatusBanner();

            if (_showPanel)
            {
                _windowRect = GUI.Window(WINDOW_ID, _windowRect, DrawModCodeWindow, "Workshop Auto-Sync (F8)");
            }
        }

        private void DrawStatusBanner()
        {
            SyncState state = _coordinator.State;
            bool showSync = _coordinator.IsBusy || state == SyncState.Error;
            bool showRejoin = _rejoinController.HasPendingRejoin;

            if (!showSync && !showRejoin)
            {
                return;
            }

            float width = Mathf.Min(560f, Screen.width - 40f);
            float height = 66f;
            Rect box = new Rect((Screen.width - width) * 0.5f, 18f, width, height);
            GUI.Box(box, GUIContent.none);

            string message = showSync ? _coordinator.StatusMessage : _rejoinController.StatusMessage;
            GUI.Label(new Rect(box.x + 12f, box.y + 8f, box.width - 110f, 24f), message);

            Rect buttonRect = new Rect(box.xMax - 90f, box.y + 8f, 78f, 24f);
            if (showSync && state == SyncState.Error)
            {
                if (GUI.Button(buttonRect, "Dismiss"))
                {
                    _coordinator.ClearError();
                }
            }
            else if (showSync && state != SyncState.Restarting)
            {
                if (GUI.Button(buttonRect, "Cancel"))
                {
                    _coordinator.CancelSync();
                }
            }
            else if (showRejoin)
            {
                if (GUI.Button(buttonRect, "Cancel"))
                {
                    _rejoinController.CancelPendingRejoin();
                }
            }

            if (showSync && state == SyncState.Downloading)
            {
                int total = Mathf.Max(1, _coordinator.TotalCount);
                float overall = Mathf.Clamp01((_coordinator.CompletedCount + _coordinator.CurrentItemProgress) / (float)total);
                Rect barBg = new Rect(box.x + 12f, box.y + 40f, box.width - 24f, 14f);
                GUI.Box(barBg, string.Empty);

                Rect barFill = new Rect(barBg.x + 2f, barBg.y + 2f, (barBg.width - 4f) * overall, barBg.height - 4f);
                Color prev = GUI.color;
                GUI.color = new Color(0.28f, 0.78f, 0.44f, 1f);
                GUI.DrawTexture(barFill, Texture2D.whiteTexture);
                GUI.color = prev;
            }
        }

        private void DrawModCodeWindow(int windowId)
        {
            List<ulong> enabledIds = _coordinator.GetEnabledLocalWorkshopIds();
            string joinString = _coordinator.GetCurrentJoinString();
            bool hasJoin = !string.IsNullOrEmpty(joinString);

            GUILayout.Space(6f);
            GUILayout.Label(string.Format("Enabled Steam Workshop mods: {0}", enabledIds.Count));
            GUILayout.Label("Commands: /modcode, /modcode join, /modsync <code>");

            GUILayout.Space(8f);
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Copy My Mod Code", GUILayout.Height(28f)))
            {
                string code = _coordinator.GenerateLocalModCode(false);
                GUIUtility.systemCopyBuffer = code;
                _feedbackMessage = string.Format("Copied mod code ({0} mod(s)) to clipboard.", enabledIds.Count);
            }

            bool prevEnabled = GUI.enabled;
            GUI.enabled = prevEnabled && hasJoin;
            if (GUILayout.Button("Copy Code + Join Game", GUILayout.Height(28f)))
            {
                string codeWithJoin = _coordinator.GenerateLocalModCode(true);
                GUIUtility.systemCopyBuffer = codeWithJoin;
                _feedbackMessage = string.Format("Copied mod code + join ID ({0} mod(s)).", enabledIds.Count);
            }
            GUI.enabled = prevEnabled;
            GUILayout.EndHorizontal();

            GUILayout.Space(10f);
            GUILayout.Label("Paste a friend's mod code:");
            _pasteCodeInput = GUILayout.TextField(_pasteCodeInput);

            GUILayout.Space(6f);
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Paste Clipboard", GUILayout.Height(26f)))
            {
                _pasteCodeInput = GUIUtility.systemCopyBuffer ?? string.Empty;
                _feedbackMessage = "Pasted clipboard contents.";
            }

            if (GUILayout.Button("Sync Mods", GUILayout.Height(26f)))
            {
                ParsedModCode parsed;
                string error;
                if (!ModCodeCodec.TryDecodeModCode(_pasteCodeInput, out parsed, out error))
                {
                    _feedbackMessage = "Error: " + error;
                }
                else
                {
                    _feedbackMessage = string.Format("Syncing {0} Workshop mod(s)...", parsed.WorkshopIds.Count);
                    _coordinator.BeginSync(parsed.WorkshopIds, 0UL, parsed.JoinString, "F8 Mod Code", false);
                }
            }

            if (GUILayout.Button("Close", GUILayout.Width(68f), GUILayout.Height(26f)))
            {
                _showPanel = false;
            }
            GUILayout.EndHorizontal();

            if (!string.IsNullOrEmpty(_feedbackMessage))
            {
                GUILayout.Space(8f);
                GUILayout.Label(_feedbackMessage);
            }

            GUI.DragWindow(new Rect(0f, 0f, _windowRect.width, 22f));
        }
    }
}

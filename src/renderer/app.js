(function () {
  const api = window.daisyModApi;

  const state = {
    session: { loggedIn: false, user: null, apiBaseUrl: "https://mod.daisy-logs.zip" },
    offlineMode: false,
    activeTab: "mods",
    scan: null,
    updates: {},
    friends: { friends: [], incomingRequests: [], outgoingRequests: [] },
    groups: [],
    myModpacks: [],
    myModpackCount: 0,
    myModpackLimit: 4,
    publicModpacks: [],
    modpackQuery: "",
    filter: "",
    shareCodeOutput: "",
    shareCodeInput: "",
    decodedPreview: null,
    banner: null,
    busy: false,
  };

  function setBanner(text, tone = "ok") {
    state.banner = { text, tone };
    render();
  }

  async function refreshMods() {
    state.scan = await api.mods.scan();
    render();
  }

  async function refreshSocial() {
    if (!state.session.loggedIn) return;
    try {
      const [fr, gr, mp] = await Promise.all([
        api.friends.list(),
        api.groups.list(),
        api.modpacks.listMine().catch(() => ({ modpacks: [], count: 0, limit: 4 })),
      ]);
      state.friends = fr;
      state.groups = gr.groups || [];
      state.myModpacks = mp.modpacks || [];
      state.myModpackCount = Number(mp.count ?? state.myModpacks.length);
      state.myModpackLimit = Number(mp.limit ?? 4);
    } catch (err) {
      setBanner(`Cloud sync warning: ${err.message}`, "warn");
    }
    render();
  }

  async function refreshPublicModpacks() {
    try {
      const res = await api.modpacks.listPublic(state.modpackQuery || "", state.scan?.gameId || "core-keeper");
      state.publicModpacks = res.modpacks || [];
    } catch (err) {
      setBanner(`Could not load public modpacks: ${err.message}`, "warn");
    }
    render();
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : String(v));
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (!child) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

  async function moveMod(modKey, delta) {
    if (!state.scan) return;
    const order = [...state.scan.loadOrder];
    const idx = order.indexOf(modKey);
    if (idx === -1) return;
    const nextIdx = delta === "top" ? 0 : delta === "bottom" ? order.length - 1 : idx + delta;
    if (nextIdx < 0 || nextIdx >= order.length || nextIdx === idx) return;
    const [item] = order.splice(idx, 1);
    order.splice(nextIdx, 0, item);
    state.scan = await api.mods.saveConfig({
      loadOrder: order,
      disabledMods: state.scan.config.disabledMods,
    });
    render();
  }

  async function toggleMod(modKey) {
    if (!state.scan) return;
    const disabled = new Set(state.scan.config.disabledMods || []);
    if (disabled.has(modKey)) disabled.delete(modKey);
    else disabled.add(modKey);
    state.scan = await api.mods.saveConfig({
      loadOrder: state.scan.loadOrder,
      disabledMods: [...disabled],
    });
    render();
  }

  function renderLoginGate() {
    return el("div", { class: "login-gate" }, [
      el("div", { class: "login-card" }, [
        el("h1", { text: "Daisy Mod Manager" }),
        el("p", {
          class: "muted",
          text: "Sign in with Google to sync mods & load order with friends and teams, and unlock exclusive WorkshopAutoSync downloads.",
        }),
        state.banner
          ? el("div", { class: `banner ${state.banner.tone}`, text: state.banner.text })
          : null,
        el("button", {
          class: "btn btn-primary",
          disabled: state.busy,
          text: state.busy ? "Waiting for browser login..." : "Sign in with Google",
          onclick: async () => {
            state.busy = true;
            state.banner = null;
            render();
            try {
              const res = await api.auth.loginWithGoogle();
              state.session = await api.auth.getSession();
              state.offlineMode = false;
              setBanner(`Welcome @${res.user.username || res.user.name}! Invite friends in the Friends tab.`, "ok");
              await Promise.all([refreshMods(), refreshSocial()]);
            } catch (err) {
              setBanner(`Login failed: ${err.message}`, "error");
            } finally {
              state.busy = false;
              render();
            }
          },
        }),
        el("button", {
          class: "btn",
          text: "Continue Offline (Local Load Order & Share Codes)",
          onclick: async () => {
            state.offlineMode = true;
            await refreshMods();
          },
        }),
      ]),
    ]);
  }

  function renderDiagnostics(diag) {
    if (!diag) return null;
    const items = [];
    for (const d of diag.missingDependencies) {
      const row = el("div", { class: "banner error row" }, [
        el("span", { text: d.message }),
        d.status === "disabled" && d.dependencyKey
          ? el("button", {
              class: "btn btn-sm",
              text: "Enable Dependency",
              onclick: () => void toggleMod(d.dependencyKey),
            })
          : null,
      ]);
      items.push(row);
    }
    for (const v of diag.loadOrderViolations) {
      items.push(el("div", { class: "banner warn", text: v.message }));
    }
    for (const c of diag.incompatibilities) {
      items.push(el("div", { class: "banner error", text: c.message }));
    }
    for (const w of diag.warnings) {
      items.push(el("div", { class: "banner", text: `${w.modName}: ${w.message}` }));
    }

    if (items.length === 0) {
      return el("div", { class: "banner ok", text: "All enabled mods are healthy — no missing dependencies, order violations, or incompatibilities." });
    }
    return el("div", { class: "panel" }, [el("h3", { text: `Diagnostics (${items.length})` }), ...items]);
  }

  function renderModsTab() {
    const scan = state.scan;
    if (!scan) return el("div", { class: "panel", text: "Scanning Core Keeper mods..." });

    const q = state.filter.trim().toLowerCase();
    const filtered = scan.mods.filter(
      (m) =>
        !q ||
        m.name.toLowerCase().includes(q) ||
        m.displayName.toLowerCase().includes(q) ||
        m.category.label.toLowerCase().includes(q)
    );

    const hasAutoSync = scan.mods.some((m) => m.name.toLowerCase() === "workshopautosync");

    return el("div", { class: "content" }, [
      el("div", { class: "grid-2" }, [
        el("div", { class: "panel" }, [
          el("div", { class: "panel-header" }, [
            el("h3", { text: "WorkshopAutoSync (Exclusive)" }),
            el("span", {
              class: `badge ${hasAutoSync ? "badge-ok" : "badge-warn"}`,
              text: hasAutoSync ? "INSTALLED" : "NOT INSTALLED",
            }),
          ]),
          el("p", {
            class: "muted",
            text: "Auto-downloads missing Steam Workshop mods on launch & when joining hosts. Exclusively available inside Daisy Mod Manager.",
          }),
          el("button", {
            class: "btn btn-primary",
            text: hasAutoSync ? "Reinstall / Update WorkshopAutoSync" : "Install WorkshopAutoSync",
            onclick: async () => {
              try {
                const res = await api.mods.installWorkshopAutoSync();
                state.scan = res.scan;
                setBanner(`Installed WorkshopAutoSync to ${res.installedPath}`, "ok");
              } catch (err) {
                setBanner(err.message, "error");
              }
            },
          }),
        ]),
        el("div", { class: "panel" }, [
          el("div", { class: "panel-header" }, [
            el("h3", { text: "IndustryLib_by_Daisy + Engineer_by_Daisy" }),
            el("span", { class: "badge badge-blue", text: "BUNDLED" }),
          ]),
          el("p", {
            class: "muted",
            text: "Bundled into one mod for now. Open the official wiki for recipes, blueprints, and Blocks <-> Lua guides.",
          }),
          el("div", { class: "row" }, [
            el("button", {
              class: "btn",
              text: "Install Bundle Manifest",
              onclick: async () => {
                try {
                  const res = await api.mods.installEngineerBundle();
                  state.scan = res.scan;
                  setBanner(`Installed Engineer Pack Bundle to ${res.installedPath}`, "ok");
                } catch (err) {
                  setBanner(err.message, "error");
                }
              },
            }),
            el("button", {
              class: "btn",
              text: "Open Wiki",
              onclick: () => void api.util.openExternal("https://wiki.daisy-logs.zip"),
            }),
          ]),
        ]),
      ]),

      renderDiagnostics(scan.diagnostics),

      el("div", { class: "panel" }, [
        el("div", { class: "panel-header" }, [
          el("h2", { text: `Mods & Load Order (${scan.mods.length})` }),
          el("div", { class: "row" }, [
            el("input", {
              class: "input",
              placeholder: "Filter mods...",
              value: state.filter,
              oninput: (e) => {
                state.filter = e.target.value;
                render();
              },
            }),
            el("button", {
              class: "btn",
              text: "Pick Folder",
              onclick: async () => {
                const res = await api.mods.pickGameFolder();
                if (!res.canceled && res.scan) {
                  state.scan = res.scan;
                  setBanner("Updated Core Keeper folder.", "ok");
                }
              },
            }),
            el("button", {
              class: "btn",
              text: "Auto-Sort Recommended",
              onclick: async () => {
                state.scan = await api.mods.autoSort();
                setBanner("Applied recommended dependency-aware load order.", "ok");
              },
            }),
            el("button", {
              class: "btn",
              text: "Check Updates",
              onclick: async () => {
                setBanner("Checking Steam Workshop & Daisy catalog for updates...", "ok");
                const res = await api.mods.checkUpdates();
                state.updates = res.results || {};
                const count = Object.values(state.updates).filter((u) => u.updateAvailable).length;
                setBanner(
                  res.errors?.length
                    ? `Checked updates (${count} available). Note: ${res.errors[0]}`
                    : `Update check complete — ${count} update(s) available.`,
                  count > 0 ? "warn" : "ok"
                );
              },
            }),
          ]),
        ]),
        el("div", { class: "muted", text: `Game: ${scan.paths.gameDir || "Not detected"}  •  Workshop: ${scan.paths.workshopDir || "Not detected"}` }),
        filtered.length === 0
          ? el("div", { class: "banner", text: "No mods found. Use 'Pick Folder' or install WorkshopAutoSync above." })
          : el(
              "div",
              { class: "mod-list" },
              filtered.map((m, idx) => {
                const upd = state.updates[m.modKey];
                return el("div", { class: `mod-row ${m.enabled ? "" : "disabled"}` }, [
                  el("div", { class: "muted", text: `#${idx + 1}` }),
                  el("div", {}, [
                    el("div", { class: "mod-title" }, [
                      el("span", { text: m.displayName || m.name }),
                      el("span", { class: "badge badge-blue", text: m.category.label }),
                      el("span", { class: "badge", text: m.source.toUpperCase() }),
                      upd?.updateAvailable
                        ? el("span", { class: "badge badge-warn", text: "UPDATE" })
                        : null,
                    ]),
                    el("div", {
                      class: "mod-meta",
                      text: `v${m.version} • key: ${m.modKey}${m.dependencies.length ? ` • deps: ${m.dependencies.map((d) => d.modName).join(", ")}` : ""}`,
                    }),
                  ]),
                  el("div", { class: "row" }, [
                    el("button", { class: "btn btn-sm", text: "▲", title: "Move up", onclick: () => void moveMod(m.modKey, -1) }),
                    el("button", { class: "btn btn-sm", text: "▼", title: "Move down", onclick: () => void moveMod(m.modKey, 1) }),
                    el("button", { class: "btn btn-sm", text: "Top", onclick: () => void moveMod(m.modKey, "top") }),
                    el("button", {
                      class: `btn btn-sm ${m.enabled ? "btn-primary" : ""}`,
                      text: m.enabled ? "Enabled" : "Disabled",
                      onclick: () => void toggleMod(m.modKey),
                    }),
                  ]),
                ]);
              })
            ),
      ]),
    ]);
  }

  function renderTeamsTab() {
    if (!state.session.loggedIn) {
      return el("div", { class: "content" }, [
        el("div", { class: "panel" }, [
          el("h2", { text: "Teams & Sync (Recommended)" }),
          el("p", { class: "muted", text: "Sign in with Google to create teams and sync your exact mods & load order with friends." }),
        ]),
      ]);
    }

    const nameInput = el("input", { class: "input", placeholder: "New team name (e.g. Core Squad)" });

    return el("div", { class: "content" }, [
      el("div", { class: "panel" }, [
        el("div", { class: "panel-header" }, [
          el("h2", { text: "Teams & Sync (Recommended)" }),
          el("button", { class: "btn btn-sm", text: "Refresh", onclick: () => void refreshSocial() }),
        ]),
        el("div", { class: "row" }, [
          nameInput,
          el("button", {
            class: "btn btn-primary",
            text: "Create Team",
            onclick: async () => {
              try {
                await api.groups.create(nameInput.value.trim(), state.scan?.gameId || "core-keeper");
                nameInput.value = "";
                setBanner("Team created!", "ok");
                await refreshSocial();
              } catch (err) {
                setBanner(err.message, "error");
              }
            },
          }),
        ]),
      ]),

      state.groups.length === 0
        ? el("div", { class: "panel muted", text: "No teams yet. Create one above or wait for a friend to invite you." })
        : el(
            "div",
            { class: "mod-list" },
            state.groups.map((g) => {
              const inviteInput = el("input", { class: "input", placeholder: "@username to invite" });
              return el("div", { class: "panel" }, [
                el("div", { class: "panel-header" }, [
                  el("h3", { text: `${g.name} (rev ${g.syncRevision})` }),
                  el("span", {
                    class: `badge ${g.myStatus === "active" ? "badge-ok" : "badge-warn"}`,
                    text: g.myStatus.toUpperCase(),
                  }),
                ]),
                el("div", {
                  class: "muted",
                  text: `Members: ${(g.members || []).map((m) => `@${m.username}${m.status === "invited" ? " (invited)" : ""}`).join(", ")}`,
                }),
                g.myStatus === "invited"
                  ? el("div", { class: "row" }, [
                      el("button", {
                        class: "btn btn-primary",
                        text: "Join Team",
                        onclick: async () => {
                          await api.groups.join(g.id);
                          setBanner(`Joined ${g.name}!`, "ok");
                          await refreshSocial();
                        },
                      }),
                    ])
                  : el("div", { class: "row" }, [
                      el("button", {
                        class: "btn btn-primary",
                        text: "Push My Mods & Load Order",
                        onclick: async () => {
                          try {
                            const res = await api.groups.pushSync(g.id);
                            setBanner(`Pushed ${res.mods.length} mods (rev ${res.revision}) to ${g.name}.`, "ok");
                            await refreshSocial();
                          } catch (err) {
                            setBanner(err.message, "error");
                          }
                        },
                      }),
                      el("button", {
                        class: "btn",
                        text: "Synchronize From Team",
                        onclick: async () => {
                          try {
                            const res = await api.groups.pullAndApplySync(g.id);
                            state.scan = res.scan;
                            setBanner(
                              `Synced ${g.name} (rev ${res.revision}). Queued ${res.applied.queuedSteamIds.length} Steam mod(s) for pre-launch download & installed ${res.applied.installedBundled.length} bundle(s).`,
                              "ok"
                            );
                          } catch (err) {
                            setBanner(err.message, "error");
                          }
                        },
                      }),
                      inviteInput,
                      el("button", {
                        class: "btn btn-sm",
                        text: "Invite",
                        onclick: async () => {
                          try {
                            await api.groups.invite(g.id, inviteInput.value.trim().replace(/^@/, ""));
                            setBanner(`Invited @${inviteInput.value.trim()} to ${g.name}.`, "ok");
                            await refreshSocial();
                          } catch (err) {
                            setBanner(err.message, "error");
                          }
                        },
                      }),
                      el("button", {
                        class: "btn btn-sm btn-danger",
                        text: "Leave",
                        onclick: async () => {
                          await api.groups.leave(g.id);
                          setBanner(`Left ${g.name}.`, "ok");
                          await refreshSocial();
                        },
                      }),
                    ]),
              ]);
            })
          ),
    ]);
  }

  function renderFriendsTab() {
    if (!state.session.loggedIn) {
      return el("div", { class: "content" }, [
        el("div", { class: "panel" }, [
          el("h2", { text: "Friends" }),
          el("p", { class: "muted", text: "Sign in with Google to view your friends and invite them by username." }),
        ]),
      ]);
    }

    const inviteInput = el("input", { class: "input", placeholder: "Friend username (e.g. maya)" });
    return el("div", { class: "content" }, [
      el("div", { class: "panel" }, [
        el("div", { class: "panel-header" }, [
          el("h2", { text: "Add Friend by Username" }),
          el("button", { class: "btn btn-sm", text: "Refresh", onclick: () => void refreshSocial() }),
        ]),
        el("div", { class: "row" }, [
          inviteInput,
          el("button", {
            class: "btn btn-primary",
            text: "Send Invite",
            onclick: async () => {
              try {
                const res = await api.friends.invite(inviteInput.value.trim().replace(/^@/, ""));
                setBanner(`Friend request ${res.status} for @${res.username}.`, "ok");
                await refreshSocial();
              } catch (err) {
                setBanner(err.message, "error");
              }
            },
          }),
        ]),
      ]),

      state.friends.incomingRequests?.length
        ? el("div", { class: "panel" }, [
            el("h3", { text: "Incoming Requests" }),
            ...state.friends.incomingRequests.map((r) =>
              el("div", { class: "row" }, [
                el("span", { text: `@${r.username} (${r.displayName})` }),
                el("button", {
                  class: "btn btn-sm btn-primary",
                  text: "Accept",
                  onclick: async () => {
                    await api.friends.respond(r.id, "accept");
                    await refreshSocial();
                  },
                }),
                el("button", {
                  class: "btn btn-sm btn-danger",
                  text: "Decline",
                  onclick: async () => {
                    await api.friends.respond(r.id, "decline");
                    await refreshSocial();
                  },
                }),
              ])
            ),
          ])
        : null,

      el("div", { class: "panel" }, [
        el("h3", { text: `Friends (${state.friends.friends?.length || 0})` }),
        !(state.friends.friends?.length)
          ? el("div", { class: "muted", text: "No friends added yet." })
          : el(
              "div",
              { class: "mod-list" },
              state.friends.friends.map((f) =>
                el("div", { class: "row", style: "justify-content:space-between" }, [
                  el("span", { text: `@${f.username} — ${f.displayName}` }),
                  el("button", {
                    class: "btn btn-sm btn-danger",
                    text: "Remove",
                    onclick: async () => {
                      await api.friends.remove(f.username);
                      await refreshSocial();
                    },
                  }),
                ])
              )
            ),
      ]),
    ]);
  }

  function renderModpacksTab() {
    const webBase = state.session.apiBaseUrl || "https://mod.daisy-logs.zip";
    const nameInput = el("input", { class: "input", placeholder: "Modpack name (e.g. Daisy Co-op Pack)" });
    const descInput = el("input", { class: "input", placeholder: "Short description (optional)" });
    const visSelect = el("select", { class: "input" }, [
      el("option", { value: "public", text: "Public (visible to everyone)" }),
      el("option", { value: "private", text: "Private (code string only)" }),
    ]);
    const searchInput = el("input", {
      class: "input",
      placeholder: "Search public modpacks...",
      value: state.modpackQuery,
      oninput: (e) => {
        state.modpackQuery = e.target.value;
      },
    });
    const atLimit = state.myModpackCount >= state.myModpackLimit;

    return el("div", { class: "content" }, [
      state.session.loggedIn
        ? el("div", { class: "panel" }, [
            el("div", { class: "panel-header" }, [
              el("h2", { text: "Save Current Load Order to Profile" }),
              el("span", {
                class: `badge ${atLimit ? "badge-warn" : "badge-ok"}`,
                text: `${state.myModpackCount} / ${state.myModpackLimit} SAVED`,
              }),
            ]),
            el("p", {
              class: "muted",
              text: "Saves your enabled mods and exact load order as a DMM1: string on mod.daisy-logs.zip. Private packs stay hidden from everyone without the code string.",
            }),
            el("div", { class: "row" }, [
              nameInput,
              descInput,
              visSelect,
              el("button", {
                class: "btn btn-primary",
                disabled: atLimit,
                text: atLimit ? "Limit Reached (4/4)" : "Save Modpack",
                onclick: async () => {
                  try {
                    const res = await api.modpacks.saveCurrent({
                      name: nameInput.value.trim(),
                      description: descInput.value.trim(),
                      visibility: visSelect.value === "private" ? "private" : "public",
                    });
                    await api.util.copyText(res.modpack.modlistCode);
                    setBanner(
                      `Saved "${res.modpack.name}" (${res.modpack.visibility.toUpperCase()}) & copied its DMM1: code!`,
                      "ok"
                    );
                    await refreshSocial();
                    await refreshPublicModpacks();
                  } catch (err) {
                    setBanner(err.message, "error");
                  }
                },
              }),
            ]),
          ])
        : el("div", { class: "panel" }, [
            el("h2", { text: "My Saved Modpacks" }),
            el("p", { class: "muted", text: "Sign in with Google to save up to 4 public or private modpacks to your profile." }),
          ]),

      state.session.loggedIn
        ? el("div", { class: "panel" }, [
            el("div", { class: "panel-header" }, [
              el("h3", { text: `My Saved Modpacks (${state.myModpackCount}/${state.myModpackLimit})` }),
              el("button", { class: "btn btn-sm", text: "Refresh", onclick: () => void refreshSocial() }),
            ]),
            state.myModpacks.length === 0
              ? el("div", { class: "muted", text: "No saved modpacks yet." })
              : el(
                  "div",
                  { class: "mod-list" },
                  state.myModpacks.map((mp) =>
                    el("div", { class: "mod-row" }, [
                      el("div", { class: "muted", text: mp.visibility === "private" ? "PRIV" : "PUB" }),
                      el("div", {}, [
                        el("div", { class: "mod-title" }, [
                          el("span", { text: mp.name }),
                          el("span", {
                            class: `badge ${mp.visibility === "private" ? "badge-warn" : "badge-ok"}`,
                            text: mp.visibility.toUpperCase(),
                          }),
                        ]),
                        el("div", {
                          class: "mod-meta",
                          text: `${mp.modCount} mod(s)${mp.description ? ` • ${mp.description}` : ""}`,
                        }),
                      ]),
                      el("div", { class: "row" }, [
                        el("button", {
                          class: "btn btn-sm btn-primary",
                          text: "Apply",
                          onclick: async () => {
                            const res = await api.modpacks.apply(mp);
                            if (res.ok) {
                              state.scan = res.scan;
                              setBanner(
                                `Applied "${mp.name}"! Queued ${res.applied.queuedSteamIds.length} Steam mod(s).`,
                                "ok"
                              );
                            } else setBanner(res.error || "Failed to apply modpack.", "error");
                          },
                        }),
                        el("button", {
                          class: "btn btn-sm",
                          text: "Copy Code",
                          onclick: async () => {
                            await api.util.copyText(mp.modlistCode);
                            setBanner(`Copied "${mp.name}" DMM1: string!`, "ok");
                          },
                        }),
                        el("button", {
                          class: "btn btn-sm",
                          text: mp.visibility === "public" ? "Make Private" : "Make Public",
                          onclick: async () => {
                            try {
                              await api.modpacks.update(mp.id, {
                                visibility: mp.visibility === "public" ? "private" : "public",
                              });
                              setBanner(`Updated "${mp.name}" visibility.`, "ok");
                              await refreshSocial();
                              await refreshPublicModpacks();
                            } catch (err) {
                              setBanner(err.message, "error");
                            }
                          },
                        }),
                        el("button", {
                          class: "btn btn-sm",
                          text: "Open Web",
                          onclick: () => void api.util.openExternal(`${webBase}/modpack/${encodeURIComponent(mp.slug)}`),
                        }),
                        el("button", {
                          class: "btn btn-sm btn-danger",
                          text: "Delete",
                          onclick: async () => {
                            try {
                              await api.modpacks.delete(mp.id);
                              setBanner(`Deleted "${mp.name}".`, "ok");
                              await refreshSocial();
                              await refreshPublicModpacks();
                            } catch (err) {
                              setBanner(err.message, "error");
                            }
                          },
                        }),
                      ]),
                    ])
                  )
                ),
          ])
        : null,

      el("div", { class: "panel" }, [
        el("div", { class: "panel-header" }, [
          el("h2", { text: "Browse Public Modpacks" }),
          el("div", { class: "row" }, [
            searchInput,
            el("button", { class: "btn btn-sm", text: "Search", onclick: () => void refreshPublicModpacks() }),
          ]),
        ]),
        state.publicModpacks.length === 0
          ? el("div", { class: "muted", text: "No public modpacks found yet." })
          : el(
              "div",
              { class: "mod-list" },
              state.publicModpacks.map((mp) =>
                el("div", { class: "mod-row" }, [
                  el("div", { class: "muted", text: `${mp.modCount}` }),
                  el("div", {}, [
                    el("div", { class: "mod-title" }, [
                      el("span", { text: mp.name }),
                      el("span", { class: "badge badge-blue", text: `@${mp.authorUsername || "user"}` }),
                    ]),
                    el("div", {
                      class: "mod-meta",
                      text: `${mp.modCount} mod(s)${mp.description ? ` • ${mp.description}` : ""}`,
                    }),
                  ]),
                  el("div", { class: "row" }, [
                    el("button", {
                      class: "btn btn-sm btn-primary",
                      text: "Apply",
                      onclick: async () => {
                        const res = await api.modpacks.apply(mp);
                        if (res.ok) {
                          state.scan = res.scan;
                          setBanner(
                            `Applied "${mp.name}"! Queued ${res.applied.queuedSteamIds.length} Steam mod(s).`,
                            "ok"
                          );
                        } else setBanner(res.error || "Failed to apply modpack.", "error");
                      },
                    }),
                    el("button", {
                      class: "btn btn-sm",
                      text: "Copy Code",
                      onclick: async () => {
                        await api.util.copyText(mp.modlistCode);
                        setBanner(`Copied "${mp.name}" DMM1: string!`, "ok");
                      },
                    }),
                    el("button", {
                      class: "btn btn-sm",
                      text: "Open Web",
                      onclick: () => void api.util.openExternal(`${webBase}/modpack/${encodeURIComponent(mp.slug)}`),
                    }),
                  ]),
                ])
              )
            ),
      ]),
    ]);
  }

  function renderShareTab() {
    const outBox = el("textarea", {
      readonly: true,
      placeholder: "Click 'Generate Share Code' to create a DMM1:... code for all enabled mods + load order.",
    });
    outBox.value = state.shareCodeOutput;

    const inBox = el("textarea", {
      placeholder: "Paste a DMM1:... or legacy CKMODS1:... code here...",
    });
    inBox.value = state.shareCodeInput;
    inBox.addEventListener("input", (e) => {
      state.shareCodeInput = e.target.value;
    });

    return el("div", { class: "content" }, [
      el("div", { class: "grid-2" }, [
        el("div", { class: "panel" }, [
          el("h2", { text: "Export Modpack Code (No Team Needed)" }),
          el("button", {
            class: "btn btn-primary",
            text: "Generate & Copy Share Code",
            onclick: async () => {
              const res = await api.share.exportCode();
              state.shareCodeOutput = res.code;
              setBanner(`Copied DMM1 code with ${res.modCount} mod(s) to clipboard!`, "ok");
            },
          }),
          outBox,
        ]),
        el("div", { class: "panel" }, [
          el("h2", { text: "Export / Import .zip Bundle" }),
          el("p", { class: "muted", text: "Bundles modpack.json plus your enabled local/bundled mod folders into a standard .zip." }),
          el("div", { class: "row" }, [
            el("button", {
              class: "btn btn-primary",
              text: "Export .zip",
              onclick: async () => {
                try {
                  const res = await api.share.exportZip(true);
                  if (!res.canceled) setBanner(`Exported ${res.outputZipPath} (${res.entryCount} files).`, "ok");
                } catch (err) {
                  setBanner(err.message, "error");
                }
              },
            }),
            el("button", {
              class: "btn",
              text: "Import .zip",
              onclick: async () => {
                try {
                  const res = await api.share.importZip();
                  if (!res.canceled && res.ok) {
                    state.scan = res.scan;
                    setBanner(
                      `Imported .zip! Extracted ${res.imported.extractedFiles.length} file(s), queued ${res.applied.queuedSteamIds.length} Steam mod(s).`,
                      "ok"
                    );
                  }
                } catch (err) {
                  setBanner(err.message, "error");
                }
              },
            }),
          ]),
        ]),
      ]),

      el("div", { class: "panel" }, [
        el("h2", { text: "Import From Code (DMM1: or CKMODS1:)" }),
        inBox,
        el("div", { class: "row" }, [
          el("button", {
            class: "btn",
            text: "Preview Code",
            onclick: async () => {
              const decoded = await api.share.decodeCode(state.shareCodeInput);
              if (!decoded.ok) setBanner(decoded.error, "error");
              else {
                state.decodedPreview = decoded;
                setBanner(`Valid ${decoded.format} code: ${decoded.mods.length} mod(s).`, "ok");
              }
            },
          }),
          el("button", {
            class: "btn btn-primary",
            text: "Apply & Queue Missing Mods",
            onclick: async () => {
              const res = await api.share.applyCode(state.shareCodeInput);
              if (!res.ok) setBanner(res.error, "error");
              else {
                state.scan = res.scan;
                setBanner(
                  `Applied code! Queued ${res.applied.queuedSteamIds.length} Steam mod(s) for pre-launch download & installed ${res.applied.installedBundled.length} bundle(s).`,
                  "ok"
                );
              }
            },
          }),
        ]),
        state.decodedPreview
          ? el("div", {
              class: "banner",
              text: `Preview: ${state.decodedPreview.mods.map((m) => `${m.name} (${m.source})`).join(", ")}`,
            })
          : null,
      ]),
    ]);
  }

  function render() {
    const root = document.getElementById("app");
    root.innerHTML = "";

    if (!state.session.loggedIn && !state.offlineMode) {
      root.appendChild(renderLoginGate());
      return;
    }

    const tabs = [
      { id: "mods", label: "Mods & Load Order" },
      { id: "modpacks", label: "Modpacks" },
      { id: "teams", label: "Teams & Sync" },
      { id: "friends", label: "Friends" },
      { id: "share", label: "Share (Code / .zip)" },
    ];

    const issueCount = state.scan
      ? state.scan.diagnostics.missingDependencies.length +
        state.scan.diagnostics.loadOrderViolations.length +
        state.scan.diagnostics.incompatibilities.length
      : 0;

    root.appendChild(
      el("div", { class: "shell" }, [
        el("header", { class: "topbar" }, [
          el("div", { class: "brand" }, [
            el("span", { text: "Daisy Mod Manager" }),
            el("span", { class: "badge badge-blue", text: "Core Keeper" }),
          ]),
          el("div", { class: "topbar-actions" }, [
            state.session.loggedIn
              ? el("span", { class: "badge badge-ok", text: `@${state.session.user?.username || state.session.user?.name}` })
              : el("span", { class: "badge badge-warn", text: "OFFLINE" }),
            el("button", {
              class: "btn btn-sm",
              text: state.session.loggedIn ? "Sign out" : "Sign in",
              onclick: async () => {
                if (state.session.loggedIn) {
                  await api.auth.logout();
                  state.session = { loggedIn: false, user: null };
                  state.offlineMode = false;
                  render();
                } else {
                  state.offlineMode = false;
                  render();
                }
              },
            }),
            el("button", {
              class: "btn btn-primary",
              text: issueCount > 0 ? `Launch Game (${issueCount} warning)` : "Launch Game",
              onclick: async () => {
                await api.mods.launchGame();
                setBanner("Launching Core Keeper via Steam...", "ok");
              },
            }),
          ]),
        ]),
        el(
          "nav",
          { class: "tabs" },
          tabs.map((t) =>
            el("button", {
              class: `tab ${state.activeTab === t.id ? "active" : ""}`,
              text: t.label,
              onclick: () => {
                state.activeTab = t.id;
                if (t.id === "modpacks") {
                  void refreshPublicModpacks();
                  if (state.session.loggedIn) void refreshSocial();
                } else {
                  render();
                }
              },
            })
          )
        ),
        state.banner
          ? el("div", { class: "content", style: "padding-bottom:0" }, [
              el("div", { class: `banner ${state.banner.tone}`, text: state.banner.text }),
            ])
          : null,
        state.activeTab === "mods"
          ? renderModsTab()
          : state.activeTab === "modpacks"
            ? renderModpacksTab()
            : state.activeTab === "teams"
              ? renderTeamsTab()
              : state.activeTab === "friends"
                ? renderFriendsTab()
                : renderShareTab(),
      ])
    );
  }

  async function boot() {
    state.session = await api.auth.getSession();
    render();
    if (state.session.loggedIn) {
      await Promise.all([refreshMods(), refreshSocial()]);
    }
  }

  void boot();
})();

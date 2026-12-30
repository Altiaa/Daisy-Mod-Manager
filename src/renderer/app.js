(function () {
  const api = window.daisyModApi;

  const THEMES = [
    { id: "trans", label: "Trans", dot: "linear-gradient(135deg, #7CE7FF 0%, #FFA3E5 100%)" },
    { id: "forest", label: "Forest", dot: "#18B85C" },
    { id: "boring", label: "Boring", dot: "#D4D4D8" },
  ];

  const ICONS = {
    cube: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>',
    layers: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M4 12h16M4 17h10"/></svg>',
    users: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/></svg>',
    user: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg>',
    share: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>',
    play: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
    up: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
    down: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  };

  function iconEl(key) {
    const span = document.createElement("span");
    span.style.display = "inline-flex";
    span.style.alignItems = "center";
    span.innerHTML = ICONS[key] || "";
    return span;
  }

  const state = {
    theme: "trans",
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

  function applyTheme(next) {
    const safe = next === "forest" || next === "boring" || next === "trans" ? next : "trans";
    state.theme = safe;
    document.documentElement.dataset.theme = safe;
  }

  async function selectTheme(next) {
    applyTheme(next);
    if (api.settings?.setTheme) {
      await api.settings.setTheme(state.theme).catch(() => {});
    }
    render();
  }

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

  function renderThemeSwitcher() {
    return el(
      "div",
      { class: "theme-switcher", role: "group", "aria-label": "Theme selector" },
      THEMES.map((t) =>
        el(
          "button",
          {
            class: `theme-pill ${state.theme === t.id ? "active" : ""}`,
            "aria-pressed": state.theme === t.id ? "true" : "false",
            onclick: () => void selectTheme(t.id),
          },
          [
            el("span", { class: "theme-dot", style: `background:${t.dot}` }),
            el("span", { text: t.label }),
          ]
        )
      )
    );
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
        el("img", { src: "./icon.png", alt: "Daisy Mod Manager", class: "login-logo-img" }),
        el("h1", { text: "Daisy Mod Manager" }),
        el("p", {
          class: "muted",
          text: "Sign in with Google to sync mods & load order with friends and teams, save Modpacks, and unlock exclusive WorkshopAutoSync downloads.",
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
              setBanner(`Welcome @${res.user.username || res.user.name}!`, "ok");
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
      el("div", { style: "width:236px" }, [renderThemeSwitcher()]),
    ]);
  }

  function renderDiagnostics(diag) {
    if (!diag) return null;
    const items = [];
    for (const d of diag.missingDependencies) {
      items.push(
        el("div", { class: "banner error row", style: "justify-content:space-between" }, [
          el("span", { text: d.message }),
          d.status === "disabled" && d.dependencyKey
            ? el("button", {
                class: "btn btn-sm",
                text: "Enable Dependency",
                onclick: () => void toggleMod(d.dependencyKey),
              })
            : null,
        ])
      );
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
      return el("div", {
        class: "banner ok",
        text: "All enabled mods are healthy — no missing dependencies, order violations, or conflicts.",
      });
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
      el("div", { class: "page-header" }, [
        el("div", {}, [
          el("h1", { class: "page-title", text: "Mods & Load Order" }),
          el("p", {
            class: "page-subtitle",
            text: `${scan.gameName} • ${scan.mods.length} mod(s) • Recommended dependency ordering`,
          }),
        ]),
        el("div", { class: "row" }, [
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
          el("button", {
            class: "btn btn-secondary",
            text: "Auto-Sort",
            onclick: async () => {
              state.scan = await api.mods.autoSort();
              setBanner("Applied recommended dependency-aware load order.", "ok");
            },
          }),
        ]),
      ]),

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
            text: "Auto-downloads missing Steam Workshop mods on launch & when joining friends.",
          }),
          el("button", {
            class: "btn",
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
            el("span", { class: "badge badge-secondary", text: "BUNDLED" }),
          ]),
          el("p", {
            class: "muted",
            text: "Bundled into one mod for now. Open wiki.daisy-logs.zip for recipes & Blocks ↔ Lua guides.",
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
              class: "btn btn-ghost",
              text: "Open Wiki ↗",
              onclick: () => void api.util.openExternal("https://wiki.daisy-logs.zip"),
            }),
          ]),
        ]),
      ]),

      renderDiagnostics(scan.diagnostics),

      el("div", { class: "panel" }, [
        el("div", { class: "panel-header" }, [
          el("h2", { text: `Installed Mods (${filtered.length})` }),
          el("input", {
            class: "input",
            placeholder: "Filter mods...",
            value: state.filter,
            oninput: (e) => {
              state.filter = e.target.value;
              render();
            },
          }),
        ]),
        el("div", {
          class: "muted",
          text: `Game: ${scan.paths.gameDir || "Not detected"}  •  Workshop: ${scan.paths.workshopDir || "Not detected"}`,
        }),
        filtered.length === 0
          ? el("div", { class: "banner", text: "No mods found. Use 'Pick Folder' or install WorkshopAutoSync above." })
          : el(
              "div",
              { class: "mod-list" },
              filtered.map((m, idx) => {
                const upd = state.updates[m.modKey];
                return el("div", { class: `mod-row ${m.enabled ? "" : "disabled"}` }, [
                  el("div", { class: "mod-idx", text: `#${idx + 1}` }),
                  el("div", {}, [
                    el("div", { class: "mod-title" }, [
                      el("span", { text: m.displayName || m.name }),
                      el("span", {
                        class: `badge ${idx < 2 ? "badge-primary" : "badge-secondary"}`,
                        text: m.category.label.toUpperCase(),
                      }),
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
                    el("button", { class: "btn btn-sm btn-icon", title: "Move up", "aria-label": "Move up", onclick: () => void moveMod(m.modKey, -1) }, [iconEl("up")]),
                    el("button", { class: "btn btn-sm btn-icon", title: "Move down", "aria-label": "Move down", onclick: () => void moveMod(m.modKey, 1) }, [iconEl("down")]),
                    el("button", { class: "btn btn-sm", text: "Top", onclick: () => void moveMod(m.modKey, "top") }),
                    el("button", {
                      class: `toggle ${m.enabled ? "on" : ""}`,
                      role: "switch",
                      "aria-checked": m.enabled ? "true" : "false",
                      "aria-label": `Toggle ${m.displayName || m.name}`,
                      title: m.enabled ? "Disable mod" : "Enable mod",
                      onclick: () => void toggleMod(m.modKey),
                    }),
                  ]),
                ]);
              })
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
      el("div", { class: "page-header" }, [
        el("div", {}, [
          el("h1", { class: "page-title", text: "Modpacks" }),
          el("p", {
            class: "page-subtitle",
            text: "Save up to 4 public or private modpacks with exact load order, or browse public packs.",
          }),
        ]),
        state.session.loggedIn
          ? el("span", {
              class: `badge ${atLimit ? "badge-warn" : "badge-ok"}`,
              text: `${state.myModpackCount} / ${state.myModpackLimit} SAVED`,
            })
          : null,
      ]),

      state.session.loggedIn
        ? el("div", { class: "panel" }, [
            el("h3", { text: "Save Current Load Order to Profile" }),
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
            el("h3", { text: "My Saved Modpacks" }),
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
                      el("div", { class: "mod-idx", text: mp.visibility === "private" ? "PRV" : "PUB" }),
                      el("div", {}, [
                        el("div", { class: "mod-title" }, [
                          el("span", { text: mp.name }),
                          el("span", {
                            class: `badge ${mp.visibility === "private" ? "badge-secondary" : "badge-ok"}`,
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
                          class: "btn btn-sm btn-ghost",
                          text: "Web ↗",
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
                  el("div", { class: "mod-idx", text: `${mp.modCount}` }),
                  el("div", {}, [
                    el("div", { class: "mod-title" }, [
                      el("span", { text: mp.name }),
                      el("span", { class: "badge badge-primary", text: `@${mp.authorUsername || "user"}` }),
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
                      class: "btn btn-sm btn-ghost",
                      text: "Web ↗",
                      onclick: () => void api.util.openExternal(`${webBase}/modpack/${encodeURIComponent(mp.slug)}`),
                    }),
                  ]),
                ])
              )
            ),
      ]),
    ]);
  }

  function renderTeamsTab() {
    if (!state.session.loggedIn) {
      return el("div", { class: "content" }, [
        el("h1", { class: "page-title", text: "Teams & Sync" }),
        el("div", { class: "panel" }, [
          el("p", { class: "muted", text: "Sign in with Google to create teams and sync your exact mods & load order with friends." }),
        ]),
      ]);
    }

    const nameInput = el("input", { class: "input", placeholder: "New team name (e.g. Core Squad)" });
    const pendingTeams = state.groups.filter((g) => g.myStatus === "invited");
    const activeTeams = state.groups.filter((g) => g.myStatus !== "invited");

    return el("div", { class: "content" }, [
      el("div", { class: "page-header" }, [
        el("div", {}, [
          el("h1", { class: "page-title", text: "Teams & Sync" }),
          el("p", { class: "page-subtitle", text: "Recommended way to keep every friend on the exact same mod list & load order." }),
        ]),
        el("button", { class: "btn btn-sm", text: "Refresh", onclick: () => void refreshSocial() }),
      ]),

      el("div", { class: "panel" }, [
        el("div", { class: "panel-header" }, [
          el("h3", { text: `Pending Team Invites (${pendingTeams.length})` }),
          pendingTeams.length > 0
            ? el("span", { class: "badge badge-secondary", text: `${pendingTeams.length} ACTION NEEDED` })
            : null,
        ]),
        pendingTeams.length === 0
          ? el("div", { class: "muted", text: "No pending team invites right now." })
          : el(
              "div",
              { class: "mod-list" },
              pendingTeams.map((g) =>
                el("div", { class: "mod-row", style: "grid-template-columns:1fr auto" }, [
                  el("div", {}, [
                    el("div", { class: "mod-title" }, [
                      el("span", { text: g.name }),
                      el("span", { class: "badge badge-secondary", text: "INVITED" }),
                    ]),
                    el("div", {
                      class: "mod-meta",
                      text: `${g.gameId} • Members: ${(g.members || []).map((m) => `@${m.username}`).join(", ")}`,
                    }),
                  ]),
                  el("div", { class: "row" }, [
                    el("button", {
                      class: "btn btn-sm btn-primary",
                      text: "Accept & Join",
                      onclick: async () => {
                        try {
                          await api.groups.join(g.id);
                          setBanner(`Joined team "${g.name}"!`, "ok");
                          await refreshSocial();
                        } catch (err) {
                          setBanner(`Could not join team: ${err.message}`, "error");
                        }
                      },
                    }),
                    el("button", {
                      class: "btn btn-sm btn-danger",
                      text: "Decline",
                      onclick: async () => {
                        try {
                          await api.groups.decline(g.id);
                          setBanner(`Declined invite to "${g.name}".`, "ok");
                          await refreshSocial();
                        } catch (err) {
                          setBanner(`Could not decline invite: ${err.message}`, "error");
                        }
                      },
                    }),
                  ]),
                ])
              )
            ),
      ]),

      el("div", { class: "panel" }, [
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

      activeTeams.length === 0
        ? el("div", { class: "panel muted", text: "No active teams yet. Create one above or accept a pending invite." })
        : el(
            "div",
            { class: "mod-list" },
            activeTeams.map((g) => {
              const inviteInput = el("input", { class: "input", placeholder: "@username to invite" });
              const memberNames = new Set((g.members || []).map((m) => (m.username || "").toLowerCase()));
              const invitableFriends = (state.friends.friends || []).filter(
                (f) => !memberNames.has((f.username || "").toLowerCase())
              );
              return el("div", { class: "panel" }, [
                el("div", { class: "panel-header" }, [
                  el("h3", { text: `${g.name} (rev ${g.syncRevision})` }),
                  el("span", { class: "badge badge-ok", text: "ACTIVE" }),
                ]),
                el("div", {
                  class: "muted",
                  text: `Members: ${(g.members || []).map((m) => `@${m.username}${m.status === "invited" ? " (invited)" : ""}`).join(", ")}`,
                }),
                el("div", { class: "row" }, [
                  el("button", {
                    class: "btn btn-primary",
                    text: "Push My Mods & Order",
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
                          `Synced ${g.name} (rev ${res.revision}). Queued ${res.applied.queuedSteamIds.length} Steam mod(s) & installed ${res.applied.installedBundled.length} bundle(s).`,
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
                        setBanner(`Invited @${inviteInput.value.trim().replace(/^@/, "")} to ${g.name}.`, "ok");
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
                      try {
                        await api.groups.leave(g.id);
                        setBanner(`Left ${g.name}.`, "ok");
                        await refreshSocial();
                      } catch (err) {
                        setBanner(err.message, "error");
                      }
                    },
                  }),
                ]),
                invitableFriends.length > 0
                  ? el("div", { class: "row" }, [
                      el("span", { class: "muted", text: "Quick invite:" }),
                      ...invitableFriends.map((f) =>
                        el("button", {
                          class: "btn btn-sm",
                          text: `+ @${f.username}`,
                          onclick: async () => {
                            try {
                              await api.groups.invite(g.id, f.username);
                              setBanner(`Invited @${f.username} to ${g.name}.`, "ok");
                              await refreshSocial();
                            } catch (err) {
                              setBanner(err.message, "error");
                            }
                          },
                        })
                      ),
                    ])
                  : null,
              ]);
            })
          ),
    ]);
  }

  function renderFriendsTab() {
    if (!state.session.loggedIn) {
      return el("div", { class: "content" }, [
        el("h1", { class: "page-title", text: "Friends" }),
        el("div", { class: "panel" }, [
          el("p", { class: "muted", text: "Sign in with Google to view your friends and invite them by username." }),
        ]),
      ]);
    }

    const inviteInput = el("input", { class: "input", placeholder: "Friend username (e.g. maya)" });
    const incoming = state.friends.incomingRequests || [];
    const outgoing = state.friends.outgoingRequests || [];
    return el("div", { class: "content" }, [
      el("div", { class: "page-header" }, [
        el("h1", { class: "page-title", text: "Friends" }),
        el("button", { class: "btn btn-sm", text: "Refresh", onclick: () => void refreshSocial() }),
      ]),

      el("div", { class: "panel" }, [
        el("div", { class: "panel-header" }, [
          el("h3", { text: `Incoming Friend Invites (${incoming.length})` }),
          incoming.length > 0
            ? el("span", { class: "badge badge-secondary", text: `${incoming.length} ACTION NEEDED` })
            : null,
        ]),
        incoming.length === 0
          ? el("div", { class: "muted", text: "No pending friend invites right now." })
          : el(
              "div",
              { class: "mod-list" },
              incoming.map((r) =>
                el("div", { class: "mod-row", style: "grid-template-columns:1fr auto" }, [
                  el("div", {}, [
                    el("div", { class: "mod-title" }, [
                      el("span", { text: `@${r.username}` }),
                      el("span", { class: "badge badge-secondary", text: "PENDING" }),
                    ]),
                    el("div", { class: "mod-meta", text: r.displayName || "Friend request" }),
                  ]),
                  el("div", { class: "row" }, [
                    el("button", {
                      class: "btn btn-sm btn-primary",
                      text: "Accept",
                      onclick: async () => {
                        try {
                          await api.friends.respond(r.id, "accept");
                          setBanner(`Accepted friend request from @${r.username}!`, "ok");
                          await refreshSocial();
                        } catch (err) {
                          setBanner(`Could not accept request: ${err.message}`, "error");
                        }
                      },
                    }),
                    el("button", {
                      class: "btn btn-sm btn-danger",
                      text: "Decline",
                      onclick: async () => {
                        try {
                          await api.friends.respond(r.id, "decline");
                          setBanner(`Declined friend request from @${r.username}.`, "ok");
                          await refreshSocial();
                        } catch (err) {
                          setBanner(`Could not decline request: ${err.message}`, "error");
                        }
                      },
                    }),
                  ]),
                ])
              )
            ),
      ]),

      el("div", { class: "panel" }, [
        el("h3", { text: "Add Friend by Username" }),
        el("div", { class: "row" }, [
          inviteInput,
          el("button", {
            class: "btn btn-primary",
            text: "Send Invite",
            onclick: async () => {
              try {
                const res = await api.friends.invite(inviteInput.value.trim().replace(/^@/, ""));
                inviteInput.value = "";
                setBanner(`Friend request ${res.status} for @${res.username}.`, "ok");
                await refreshSocial();
              } catch (err) {
                setBanner(err.message, "error");
              }
            },
          }),
        ]),
      ]),

      outgoing.length > 0
        ? el("div", { class: "panel" }, [
            el("h3", { text: `Sent (Pending Acceptance) (${outgoing.length})` }),
            el(
              "div",
              { class: "row" },
              outgoing.map((r) => el("span", { class: "badge", text: `@${r.username} • Pending` }))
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
                el("div", { class: "mod-row", style: "grid-template-columns:1fr auto" }, [
                  el("span", { text: `@${f.username} — ${f.displayName}` }),
                  el("button", {
                    class: "btn btn-sm btn-danger",
                    text: "Remove",
                    onclick: async () => {
                      try {
                        await api.friends.remove(f.username);
                        setBanner(`Removed @${f.username}.`, "ok");
                        await refreshSocial();
                      } catch (err) {
                        setBanner(err.message, "error");
                      }
                    },
                  }),
                ])
              )
            ),
      ]),
    ]);
  }

  function renderShareTab() {
    const outBox = el("textarea", {
      readonly: true,
      placeholder: "Click 'Generate & Copy Share Code' to create a DMM1:... code for all enabled mods + load order.",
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
      el("div", { class: "page-header" }, [
        el("div", {}, [
          el("h1", { class: "page-title", text: "Share (Code & .zip)" }),
          el("p", { class: "page-subtitle", text: "Share exact mod lists & load order without needing a team." }),
        ]),
      ]),

      el("div", { class: "grid-2" }, [
        el("div", { class: "panel" }, [
          el("h3", { text: "Export Modpack Code" }),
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
          el("h3", { text: "Export / Import .zip Bundle" }),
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
        el("h3", { text: "Import From Code (DMM1: or CKMODS1:)" }),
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
                  `Applied code! Queued ${res.applied.queuedSteamIds.length} Steam mod(s) & installed ${res.applied.installedBundled.length} bundle(s).`,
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

    const pendingFriendCount = state.friends.incomingRequests?.length || 0;
    const pendingTeamCount = state.groups.filter((g) => g.myStatus === "invited").length;

    const tabs = [
      { id: "mods", label: "Mods & Order", icon: "cube" },
      {
        id: "modpacks",
        label: "Modpacks",
        icon: "layers",
        pill: state.session.loggedIn ? `${state.myPackCount}/${state.myModpackLimit}` : null,
      },
      {
        id: "teams",
        label: "Teams & Sync",
        icon: "users",
        pill: pendingTeamCount > 0 ? `${pendingTeamCount}` : null,
        pillTone: "badge-secondary",
      },
      {
        id: "friends",
        label: "Friends",
        icon: "user",
        pill: pendingFriendCount > 0 ? `${pendingFriendCount}` : null,
        pillTone: "badge-secondary",
      },
      { id: "share", label: "Share / .zip", icon: "share" },
    ];

    const issueCount = state.scan
      ? state.scan.diagnostics.missingDependencies.length +
        state.scan.diagnostics.loadOrderViolations.length +
        state.scan.diagnostics.incompatibilities.length
      : 0;

    const userName = state.session.user?.username
      ? `@${state.session.user.username}`
      : state.session.user?.name || "Offline";

    root.appendChild(
      el("div", { class: "shell" }, [
        el("aside", { class: "sidebar" }, [
          el("div", { class: "brand" }, [
            el("img", { src: "./icon.png", alt: "Daisy Mod Manager", class: "brand-mark-img" }),
            el("div", { class: "brand-meta" }, [
              el("span", { class: "brand-title", text: "Daisy Mod Mgr" }),
              el("span", { class: "brand-sub", text: "v0.2.0 • Core Keeper" }),
            ]),
          ]),

          el(
            "nav",
            { class: "nav-list", "aria-label": "Main navigation" },
            tabs.map((t) =>
              el(
                "button",
                {
                  class: `nav-item ${state.activeTab === t.id ? "active" : ""}`,
                  onclick: () => {
                    state.activeTab = t.id;
                    if (t.id === "modpacks") {
                      void refreshPublicModpacks();
                      if (state.session.loggedIn) void refreshSocial();
                    } else if (t.id === "teams" || t.id === "friends") {
                      if (state.session.loggedIn) void refreshSocial();
                      render();
                    } else {
                      render();
                    }
                  },
                },
                [
                  el("span", { class: "nav-item-left" }, [iconEl(t.icon), el("span", { text: t.label })]),
                  t.pill ? el("span", { class: `badge ${t.pillTone || ""}`, text: t.pill }) : null,
                ]
              )
            )
          ),

          el("div", { class: "sidebar-spacer" }),

          el("div", { class: "sidebar-footer" }, [
            el("span", { class: "sidebar-label", text: "Theme" }),
            renderThemeSwitcher(),

            el("div", { class: "profile-chip" }, [
              el("div", { class: "profile-info" }, [
                el("div", { class: "profile-avatar", text: userName.replace(/^@/, "").charAt(0).toUpperCase() || "D" }),
                el("div", { style: "min-width:0" }, [
                  el("div", { class: "profile-name", text: userName }),
                  el("div", { class: "profile-sub", text: state.session.loggedIn ? "Google connected" : "Local mode" }),
                ]),
              ]),
              el("button", {
                class: "btn btn-sm btn-ghost",
                text: state.session.loggedIn ? "Out" : "In",
                title: state.session.loggedIn ? "Sign out" : "Sign in",
                onclick: async () => {
                  if (state.session.loggedIn) {
                    await api.auth.logout();
                    state.session = { loggedIn: false, user: null };
                  }
                  state.offlineMode = false;
                  render();
                },
              }),
            ]),

            el(
              "button",
              {
                class: "btn btn-primary btn-launch",
                onclick: async () => {
                  await api.mods.launchGame();
                  setBanner("Launching Core Keeper via Steam...", "ok");
                },
              },
              [
                iconEl("play"),
                el("span", {
                  text: issueCount > 0 ? `Launch (${issueCount} warn)` : "Launch Core Keeper",
                }),
              ]
            ),
          ]),
        ]),

        el("main", { class: "workspace" }, [
          state.session.loggedIn && (pendingFriendCount > 0 || pendingTeamCount > 0)
            ? el("div", { class: "content", style: "padding-bottom:0;margin-bottom:10px" }, [
                el("div", { class: "banner warn row", style: "justify-content:space-between" }, [
                  el("span", {
                    text: `Pending invites: ${pendingFriendCount} friend request(s), ${pendingTeamCount} team invite(s).`,
                  }),
                  el("div", { class: "row" }, [
                    pendingFriendCount > 0
                      ? el("button", {
                          class: "btn btn-sm btn-primary",
                          text: "View Friend Invites",
                          onclick: () => {
                            state.activeTab = "friends";
                            void refreshSocial();
                          },
                        })
                      : null,
                    pendingTeamCount > 0
                      ? el("button", {
                          class: "btn btn-sm btn-primary",
                          text: "View Team Invites",
                          onclick: () => {
                            state.activeTab = "teams";
                            void refreshSocial();
                          },
                        })
                      : null,
                  ]),
                ]),
              ])
            : null,
          state.banner
            ? el("div", { class: "content", style: "padding-bottom:0;margin-bottom:10px" }, [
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
        ]),
      ])
    );
  }

  async function boot() {
    if (api.settings?.getTheme) {
      const savedTheme = await api.settings.getTheme().catch(() => "trans");
      applyTheme(savedTheme);
    } else {
      applyTheme("trans");
    }
    state.session = await api.auth.getSession();
    render();
    if (state.session.loggedIn) {
      await Promise.all([refreshMods(), refreshSocial()]);
    }
    window.addEventListener("focus", () => {
      if (state.session.loggedIn) void refreshSocial();
    });
    setInterval(() => {
      if (state.session.loggedIn) void refreshSocial();
    }, 20000);
  }

  void boot();
})();

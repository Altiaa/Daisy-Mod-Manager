const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("daisyModApi", {
  auth: {
    getSession: () => ipcRenderer.invoke("auth:getSession"),
    loginWithGoogle: () => ipcRenderer.invoke("auth:loginWithGoogle"),
    claimUsername: (username) => ipcRenderer.invoke("auth:claimUsername", username),
    logout: () => ipcRenderer.invoke("auth:logout"),
  },
  mods: {
    scan: () => ipcRenderer.invoke("mods:scan"),
    saveConfig: (payload) => ipcRenderer.invoke("mods:saveConfig", payload),
    autoSort: () => ipcRenderer.invoke("mods:autoSort"),
    checkUpdates: () => ipcRenderer.invoke("mods:checkUpdates"),
    installWorkshopAutoSync: () => ipcRenderer.invoke("mods:installWorkshopAutoSync"),
    installEngineerBundle: () => ipcRenderer.invoke("mods:installEngineerBundle"),
    pickGameFolder: () => ipcRenderer.invoke("mods:pickGameFolder"),
    launchGame: () => ipcRenderer.invoke("mods:launchGame"),
  },
  friends: {
    list: () => ipcRenderer.invoke("friends:list"),
    invite: (username) => ipcRenderer.invoke("friends:invite", username),
    respond: (requestId, action) => ipcRenderer.invoke("friends:respond", { requestId, action }),
    remove: (username) => ipcRenderer.invoke("friends:remove", username),
  },
  groups: {
    list: () => ipcRenderer.invoke("groups:list"),
    create: (name, gameId) => ipcRenderer.invoke("groups:create", { name, gameId }),
    invite: (groupId, username) => ipcRenderer.invoke("groups:invite", { groupId, username }),
    join: (groupId) => ipcRenderer.invoke("groups:join", groupId),
    decline: (groupId) => ipcRenderer.invoke("groups:decline", groupId),
    leave: (groupId) => ipcRenderer.invoke("groups:leave", groupId),
    pushSync: (groupId) => ipcRenderer.invoke("groups:pushSync", groupId),
    pullAndApplySync: (groupId) => ipcRenderer.invoke("groups:pullAndApplySync", groupId),
  },
  share: {
    exportCode: (packName) => ipcRenderer.invoke("share:exportCode", packName),
    decodeCode: (rawCode) => ipcRenderer.invoke("share:decodeCode", rawCode),
    applyCode: (rawCode) => ipcRenderer.invoke("share:applyCode", rawCode),
    exportZip: (includeLocalFolders) => ipcRenderer.invoke("share:exportZip", includeLocalFolders),
    importZip: () => ipcRenderer.invoke("share:importZip"),
  },
  modpacks: {
    listPublic: (q, gameId) => ipcRenderer.invoke("modpacks:listPublic", { q, gameId }),
    listMine: () => ipcRenderer.invoke("modpacks:listMine"),
    saveCurrent: (payload) => ipcRenderer.invoke("modpacks:saveCurrent", payload),
    update: (id, payload) => ipcRenderer.invoke("modpacks:update", { id, payload }),
    delete: (id) => ipcRenderer.invoke("modpacks:delete", id),
    apply: (modpack) => ipcRenderer.invoke("modpacks:apply", modpack),
  },
  settings: {
    getTheme: () => ipcRenderer.invoke("settings:getTheme"),
    setTheme: (theme) => ipcRenderer.invoke("settings:setTheme", theme),
  },
  util: {
    openExternal: (url) => ipcRenderer.invoke("util:openExternal", url),
    copyText: (text) => ipcRenderer.invoke("util:copyText", text),
  },
});

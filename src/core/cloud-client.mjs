export function createCloudClient({
  baseUrl = "https://mod.daisy-logs.zip",
  token = "",
  fetchImpl = globalThis.fetch,
} = {}) {
  const origin = String(baseUrl || "https://mod.daisy-logs.zip").replace(/\/+$/, "");

  async function request(pathname, options = {}) {
    const headers = {
      "X-Daisy-Client": "mod-manager",
      ...(options.headers || {}),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (options.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }

    const res = await fetchImpl(`${origin}${pathname}`, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = data?.code || null;
      throw err;
    }
    return data;
  }

  return {
    getMe: () => request("/api/auth/me"),
    claimUsername: (username) =>
      request("/api/auth/username", { method: "POST", body: { username } }),
    getCatalog: () => request("/api/downloads/catalog"),
    downloadWorkshopAutoSync: () => request("/api/downloads/workshop-autosync"),
    downloadEngineerPack: () => request("/api/downloads/engineer-pack"),
    getFriends: () => request("/api/friends"),
    inviteFriend: (username) =>
      request("/api/friends/invite", { method: "POST", body: { username } }),
    respondFriendRequest: (requestId, action) =>
      request("/api/friends/respond", { method: "POST", body: { requestId, action } }),
    removeFriend: (username) =>
      request(`/api/friends/${encodeURIComponent(username)}`, { method: "DELETE" }),
    getGroups: () => request("/api/groups"),
    createGroup: (name, gameId = "core-keeper") =>
      request("/api/groups", { method: "POST", body: { name, gameId } }),
    inviteToGroup: (groupId, username) =>
      request(`/api/groups/${encodeURIComponent(groupId)}/invite`, {
        method: "POST",
        body: { username },
      }),
    joinGroup: (groupId) =>
      request(`/api/groups/${encodeURIComponent(groupId)}/join`, { method: "POST" }),
    declineGroupInvite: (groupId) =>
      request(`/api/groups/${encodeURIComponent(groupId)}/decline`, { method: "POST" }),
    leaveGroup: (groupId) =>
      request(`/api/groups/${encodeURIComponent(groupId)}/leave`, { method: "DELETE" }),
    getGroupSync: (groupId) =>
      request(`/api/groups/${encodeURIComponent(groupId)}/sync`),
    pushGroupSync: (groupId, { mods, loadOrder, syncCode = "" }) =>
      request(`/api/groups/${encodeURIComponent(groupId)}/sync`, {
        method: "PUT",
        body: { mods, loadOrder, syncCode },
      }),
    listPublicModpacks: (q = "", gameId = "") => {
      const params = new URLSearchParams();
      if (q && q.trim()) params.set("q", q.trim());
      if (gameId && gameId.trim()) params.set("gameId", gameId.trim());
      const qs = params.toString();
      return request(`/api/modpacks/public${qs ? `?${qs}` : ""}`);
    },
    listMyModpacks: () => request("/api/modpacks/mine"),
    getModpack: (slugOrId) => request(`/api/modpacks/${encodeURIComponent(slugOrId)}`),
    createModpack: ({ name, description = "", visibility = "public", gameId = "core-keeper", modlistCode = "", mods = [], loadOrder = [] }) =>
      request("/api/modpacks", {
        method: "POST",
        body: { name, description, visibility, gameId, modlistCode, mods, loadOrder },
      }),
    updateModpack: (id, payload) =>
      request(`/api/modpacks/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: payload,
      }),
    deleteModpack: (id) =>
      request(`/api/modpacks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  };
}

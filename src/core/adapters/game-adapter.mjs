/**
 * Base game-adapter registry so Daisy Mod Manager supports Core Keeper first
 * and can cleanly plug in additional games later.
 */
export function validateGameAdapter(adapter) {
  const requiredMethods = [
    "detectPaths",
    "discoverMods",
    "readModConfig",
    "writeModConfig",
    "writePrelaunchWorkshopQueue",
    "installBundledMod",
    "getLaunchUri",
  ];
  if (!adapter || typeof adapter.id !== "string" || typeof adapter.name !== "string") {
    throw new Error("Game adapter must define string id and name.");
  }
  for (const method of requiredMethods) {
    if (typeof adapter[method] !== "function") {
      throw new Error(`Game adapter '${adapter.id}' is missing required method '${method}'.`);
    }
  }
  return adapter;
}

export function createAdapterRegistry(initialAdapters = []) {
  const map = new Map();
  for (const adapter of initialAdapters) {
    validateGameAdapter(adapter);
    map.set(adapter.id, adapter);
  }
  return {
    register(adapter) {
      validateGameAdapter(adapter);
      map.set(adapter.id, adapter);
      return adapter;
    },
    get(gameId) {
      return map.get(gameId) || null;
    },
    list() {
      return [...map.values()].map((a) => ({
        id: a.id,
        name: a.name,
        steamAppId: a.steamAppId || null,
      }));
    },
  };
}

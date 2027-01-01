// Store only explicit UI choices. Separate keys prevent unrelated updates overwriting one another.
export function createViewerPreferences({ app, getUserId = () => null, storage }) {
  const memory = new Map();
  const keyFor = (section, name) =>
    'viewer.preferences.v1:' + JSON.stringify([app, getUserId() || null, section, name]);
  return {
    get(section, name, fallback) {
      const key = keyFor(section, name);
      if (memory.has(key)) return memory.get(key);
      try {
        const raw = (storage ?? globalThis.localStorage)?.getItem(key);
        if (raw == null) return fallback;
        const value = JSON.parse(raw);
        return typeof value === typeof fallback ? value : fallback;
      } catch {
        return fallback;
      }
    },
    set(section, name, value) {
      const key = keyFor(section, name);
      try {
        (storage ?? globalThis.localStorage).setItem(key, JSON.stringify(value));
        memory.delete(key);
      } catch {
        memory.set(key, value);
      }
    },
  };
}

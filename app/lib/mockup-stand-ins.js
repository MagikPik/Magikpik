/**
 * Which temporary mockups stand in for which real one.
 *
 * A customer sees their design drawn onto the product within seconds, while
 * Gelato's own render takes a minute or two. They may add to cart in between,
 * and then the saved design points at the temporary picture. This remembers
 * the pairing so the real mockup can take its place: in designs already saved
 * when it arrives, and in designs saved afterwards by a page that has not yet
 * heard that it has.
 *
 * In memory, like the render jobs it follows. A restart loses the pairing and
 * the design simply keeps its temporary mockup, which is still a picture of
 * what was ordered.
 */
export function createStandInRegistry() {
  // Temporary key -> the record of the render it belongs to.
  const records = new Map();

  return {
    /** One per render. */
    open() {
      return { keys: new Set(), realKey: "" };
    },

    /** These temporary mockups belong to this render. */
    track(record, keys) {
      for (const key of keys) {
        if (!key) continue;

        record.keys.add(key);
        records.set(key, record);
      }
    },

    /** The real mockup has arrived. Returns the temporary keys it replaces. */
    complete(record, realKey) {
      record.realKey = realKey || "";

      return [...record.keys];
    },

    /** The real mockup for a temporary key, once there is one; else the key. */
    resolve(key) {
      const record = records.get(key);

      return record?.realKey || key;
    },

    forget(record) {
      for (const key of record.keys) {
        if (records.get(key) === record) records.delete(key);
      }
    },
  };
}

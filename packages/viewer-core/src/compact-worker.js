import { decodeCompact } from "./compact-fragment.js";

self.onmessage = async ({ data }) => {
  try {
    const raw = await decodeCompact(data.bytes, data.expected, data.encoding);
    self.postMessage({ raw }, [raw.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};

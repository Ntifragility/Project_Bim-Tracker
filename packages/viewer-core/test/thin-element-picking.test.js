import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OrthographicCamera, Vector2, Vector3, Plane } from "three";
import { pickDetail } from "../src/thin-element-picking.js";

const vectors = JSON.parse(readFileSync(new URL(
  "../../../spec/vectors/viewer/thin-element-picking.json", import.meta.url)));
const camera = new OrthographicCamera(-50, 50, 50, -50, 0.1, 100);
const dom = { getBoundingClientRect: () => ({ left: 20, top: 10, width: 100, height: 100 }) };

for (const v of vectors) test(v.name, async () => {
  const models = new Map(v.offsets.map((x, i) => [i, {
    modelId: i, object: { visible: true },
    async raycastWithSnapping({ mouse }) {
      assert.deepEqual(mouse.toArray(), [70, 60]);
      return [{ itemId: 7, point: new Vector3(x, 0, -v.depths[i]) }];
    },
    async getLocalIdsFromItemIds() { return [100 + i]; },
    async getVisible() { return [i !== v.hidden]; },
  }]));
  const pick = (planes = []) => pickDetail(models, camera, dom, new Vector2(), planes);
  const hit = await pick();
  assert.equal(hit?.fragments.modelId ?? null, v.winner);
  if (hit) assert.equal(hit.localId, 100 + v.winner);
  assert.equal(await pick([new Plane(new Vector3(0, 0, 1), 0)]), null);
  const pending = pick();
  models.clear();
  assert.equal(await pending, null);
});

test("two mesh items can resolve to the same occurrence", async () => {
  const model = {
    modelId: "a", object: { visible: true },
    async raycastWithSnapping() {
      return [2, 1].map(itemId => ({ itemId, point: new Vector3(itemId, 0, -3) }));
    },
    async getLocalIdsFromItemIds() { return [42]; },
    async getVisible() { return [true]; },
  };
  const hit = await pickDetail(new Map([["a", model]]), camera, dom, new Vector2(), []);
  assert.equal(hit?.localId, 42);
  assert.equal(hit?.itemId, 1);
});

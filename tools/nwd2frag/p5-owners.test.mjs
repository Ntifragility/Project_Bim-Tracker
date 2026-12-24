import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareOwners, owners } from "./p5-owners.mjs";

const v = JSON.parse(readFileSync(new URL("../../spec/vectors/nwd2frag/p5-semantic.json", import.meta.url)));
test("independent of order and batching, sensitive to ownership and multiplicity", async () => {
  assert.equal(await compareOwners(v.control, v.split), 2);
  for (const bad of [v.swapped, v.duplicate, [], [...v.split, [[11,"c"]]]])
    await assert.rejects(compareOwners(v.control, bad));
  await assert.rejects(compareOwners(v.duplicate, v.split));
});

test("mesh and GUID indexes resolve to owner IDs, relations resolve by ID", () => {
  const point = {x: () => 0, y: () => 1, z: () => 0};
  const pose = {position: () => point, xDirection: () => point, yDirection: () => point};
  const row = value => ({dataLength: () => 1, data: () => value});
  const chunk = {elements: 1, samples: 0, shells: 0};
  function read(propertyId, property, target = propertyId, guid = "owner") {
    return owners({
      meshes: () => ({
        meshesItemsLength: () => 1, meshesItems: () => 1, coordinates: () => pose,
        globalTransformsLength: () => 1, globalTransforms: () => pose,
        samplesLength: () => 0, shellsLength: () => 0,
        representationsLength: () => 0, circleExtrusionsLength: () => 0,
      }),
      localIdsArray: () => [propertyId, 71],
      guidsLength: () => 1, guidsItemsLength: () => 1,
      guidsItems: () => 1, guids: () => guid,
      categoriesLength: () => 2, attributesLength: () => 2,
      categories: i => i ? "PIPE" : "IFCPROPERTYSET",
      attributes: i => row(i ? "pipe" : property),
      relationsLength: () => 1, relationsItemsLength: () => 1,
      relationsItems: () => 71, relations: () => row(JSON.stringify(["IsDefinedBy", target])),
    }, chunk);
  }
  const original = read(20, "length=3");
  assert.equal(original[0][0], 71);
  assert.deepEqual(original, read(21, "length=3"));
  assert.notDeepEqual(original, read(20, "length=4"));
  assert.notDeepEqual(original, read(20, "length=3", 20, "other"));
  assert.throws(() => read(20, "length=3", 300));
});

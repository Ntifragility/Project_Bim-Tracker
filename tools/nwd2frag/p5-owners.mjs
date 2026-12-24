import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export async function compareOwners(control, candidate) {
  const remaining = new Map();
  for await (const batch of control) {
    for (const [id, digest] of batch) {
      assert.ok(!remaining.has(id), "Duplicate control owner " + id);
      remaining.set(id, digest);
    }
  }
  const count = remaining.size;
  for await (const batch of candidate) {
    for (const [id, digest] of batch) {
      assert.ok(remaining.has(id), "Extra or repeated candidate owner " + id);
      assert.equal(digest, remaining.get(id), "Owner mismatch " + id);
      remaining.delete(id);
    }
  }
  assert.equal(remaining.size, 0, "Missing candidate owners");
  return count;
}

function hashShell(shell) {
  const hash = createHash("sha256");
  const word = Buffer.alloc(4);
  function integer(n) {
    word.writeUInt32LE(n);
    hash.update(word);
  }
  integer(shell.type());
  integer(shell.pointsLength());
  // FlatBuffers DoubleVector/FloatVector structs are contiguous. Shell points are float triples.
  if (shell.pointsLength()) {
    const p = shell.points(0);
    hash.update(p.bb.bytes().subarray(p.bb_pos, p.bb_pos + 12 * shell.pointsLength()));
  }
  for (const key of ["profiles", "holes", "bigProfiles", "bigHoles"]) {
    const count = shell[key + "Length"]();
    integer(count);
    let face;
    for (let i = 0; i < count; i++) {
      face = shell[key](i, face);
      if (face.profileId) integer(face.profileId());
      integer(face.indicesLength());
      if (face.indicesLength()) hash.update(face.indicesArray());
    }
  }
  integer(shell.profilesFaceIdsLength());
  if (shell.profilesFaceIdsLength()) hash.update(shell.profilesFaceIdsArray());
  return hash.digest("hex");
}

function xyz(p) {
  const values = [p.x(), p.y(), p.z()];
  assert.ok(values.every(Number.isFinite));
  return values;
}
const transform = t => [xyz(t.position()), xyz(t.xDirection()), xyz(t.yDirection())];
const items = (n, fn) => Array.from({length:n}, (_, i) => fn(i));
const fields = row => items(row.dataLength(), i => row.data(i));

export function owners(model, chunk) {
  const mesh = model.meshes();
  assert.equal(mesh.meshesItemsLength(), chunk.elements);
  assert.equal(mesh.globalTransformsLength(), chunk.elements);
  assert.equal(mesh.samplesLength(), chunk.samples);
  assert.equal(mesh.shellsLength(), chunk.shells);
  assert.equal(mesh.representationsLength(), chunk.shells);
  assert.equal(mesh.circleExtrusionsLength(), 0);
  const ids = model.localIdsArray();
  const index = new Map();
  ids.forEach((id, i) => index.set(id, i));
  assert.equal(index.size, ids.length);
  assert.equal(model.attributesLength(), ids.length);
  assert.equal(model.categoriesLength(), ids.length);
  const guids = new Map();
  assert.equal(model.guidsLength(), model.guidsItemsLength());
  for (let i = 0; i < model.guidsLength(); i++) {
    const item = model.guidsItems(i);
    assert.ok(item < ids.length && !guids.has(item));
    guids.set(item, model.guids(i));
  }
  const relations = new Map();
  assert.equal(model.relationsLength(), model.relationsItemsLength());
  for (let i = 0; i < model.relationsLength(); i++) {
    const id = model.relationsItems(i);
    assert.ok(index.has(id) && !relations.has(id));
    relations.set(id, i);
  }
  // Property IDs may be local to a batch. Compare their resolved values and structure.
  const visited = new Map();
  function record(id, depth = 0) {
    assert.ok(depth <= 2 && index.has(id), "Dangling or cyclic property relation");
    if (visited.has(id)) {
      const entry = visited.get(id);
      assert.equal(entry.depth, depth);
      return entry.value;
    }
    const i = index.get(id);
    const links = relations.has(id) ? fields(model.relations(relations.get(id))).map(row => {
      const [name, ...targets] = JSON.parse(row);
      assert.equal(name, ["IsDefinedBy", "HasProperties"][depth]);
      return [name, targets.map(target => record(target, depth + 1))];
    }) : [];
    const value = [model.categories(i), guids.get(i), fields(model.attributes(i)), links];
    visited.set(id, {depth, value});
    return value;
  }
  const shells = items(chunk.shells, i => hashShell(mesh.shells(i)));
  const samples = items(chunk.elements, () => []);
  for (let i = 0; i < chunk.samples; i++) {
    const s = mesh.samples(i);
    assert.ok(s.item() < chunk.elements && s.material() < mesh.materialsLength() &&
      s.representation() < chunk.shells && s.localTransform() < mesh.localTransformsLength());
    const r = mesh.representations(s.representation());
    const m = mesh.materials(s.material());
    assert.ok(r.id() < shells.length);
    samples[s.item()].push(JSON.stringify([shells[r.id()], r.representationClass(),
      xyz(r.bbox().min()), xyz(r.bbox().max()), transform(mesh.localTransforms(s.localTransform())),
      m.r(), m.g(), m.b(), m.a(), m.renderedFaces(), m.stroke()]));
  }
  const coords = transform(mesh.coordinates());
  const result = items(chunk.elements, i => {
    const id = ids[mesh.meshesItems(i)];
    const value = [coords, record(id), transform(mesh.globalTransforms(i)), samples[i].sort()];
    return [id, createHash("sha256").update(JSON.stringify(value)).digest("hex")];
  });
  assert.equal(visited.size, ids.length, "Unreachable property records");
  return result;
}

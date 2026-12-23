import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Color, Scene } from "three";
import { setCanvasTheme } from "../src/canvas-theme.js";

const vectors = JSON.parse(readFileSync(
  new URL("../../../spec/vectors/viewer/gpu-picking-background.json", import.meta.url),
  "utf8",
));

test("theme switches keep the scene clear for the picker's own render target", () => {
  const scene = new Scene();
  scene.background = new Color("white"); // initial SimpleScene setup
  const display = new Color();
  let opacity;
  const renderer = {
    setClearColor(color, alpha) {
      display.set(color);
      opacity = alpha;
    },
  };
  const world = { scene: { three: scene }, renderer: { three: renderer } };
  for (const { dark, display: hex } of vectors) {
    setCanvasTheme(world, dark);
    assert.equal(scene.background, null);
    assert.equal(display.getHexString(), hex);
    assert.equal(opacity, 1);
  }
});

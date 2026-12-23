export function setCanvasTheme(world, dark) {
  // A scene color forces Three.js to clear even when the picker disables
  // autoClear to preserve the ID and depth buffers across model passes.
  world.scene.three.background = null;
  world.renderer.three.setClearColor(dark ? 0x0a0b0e : 0xf3f4f6, 1);
}

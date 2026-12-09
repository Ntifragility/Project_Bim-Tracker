import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computePerfHudTopOffset } from "../src/perf-hud.js";

describe("Perf & Resources HUD dynamic Ribbon-aware positioning", () => {
  it("positions 12px below expanded Ribbon when container is full-bleed (top=0, ribbonBottom=148)", () => {
    assert.equal(
      computePerfHudTopOffset({ containerTop: 0, ribbonBottom: 148, ribbonHeight: 148, gapPx: 12 }),
      160,
    );
  });

  it("slides up to 12px below collapsed Ribbon (top=0, ribbonBottom=52)", () => {
    assert.equal(
      computePerfHudTopOffset({ containerTop: 0, ribbonBottom: 52, ribbonHeight: 52, gapPx: 12 }),
      64,
    );
  });

  it("positions 12px below Ribbon when container already starts below Ribbon (containerTop=148, ribbonBottom=148)", () => {
    assert.equal(
      computePerfHudTopOffset({ containerTop: 148, ribbonBottom: 148, ribbonHeight: 148, gapPx: 12 }),
      12,
    );
  });

  it("moves straight up to top=12px when no Ribbon exists or Ribbon is hidden (height=0)", () => {
    assert.equal(
      computePerfHudTopOffset({ containerTop: 0, ribbonBottom: null, ribbonHeight: null, gapPx: 12 }),
      12,
    );
    assert.equal(
      computePerfHudTopOffset({ containerTop: 0, ribbonBottom: 0, ribbonHeight: 0, gapPx: 12 }),
      12,
    );
  });
});

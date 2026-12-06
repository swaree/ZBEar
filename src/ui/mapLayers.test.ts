import { describe, expect, it } from "vitest";
import { overlaySlot } from "./mapLayers";

const layer = (id: string, type: string) => ({ id, type });

describe("where the overlays go in the base map's layers", () => {
  it("goes above the bridges and buildings, beneath the labels, past symbols drawn among the roads", () => {
    // The order of OpenFreeMap Liberty: one-way arrows are symbols that sit among the roads,
    // beneath the bridges, so the first symbol layer is not where the labels begin.
    const layers = [
      layer("background", "background"),
      layer("tunnel_motorway", "line"),
      layer("road_motorway", "line"),
      layer("road_one_way_arrow", "symbol"),
      layer("bridge_motorway", "line"),
      layer("building", "fill"),
      layer("building-3d", "fill-extrusion"),
      layer("waterway_line_label", "symbol"),
      layer("label_city", "symbol"),
    ];

    expect(overlaySlot(layers)).toBe("waterway_line_label");
  });

  it("goes on top of everything when the base map has no labels on top", () => {
    expect(overlaySlot([layer("background", "background"), layer("road", "line")])).toBeUndefined();
    expect(overlaySlot([])).toBeUndefined();
  });

  it("goes beneath every layer when the base map is all labels", () => {
    expect(overlaySlot([layer("a", "symbol"), layer("b", "symbol")])).toBe("a");
  });
});

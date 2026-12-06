import { describe, expect, it } from "vitest";
import { buildMetropolitanFareArea } from "./buildMetropolitanFareArea";
import type { OverpassResponse } from "./osm";
import { isInsideArea } from "../domain/zbe";

const builtAt = new Date("2026-12-06T12:00:00Z");

/** A municipality's boundary relation: one closed outer way around a square, `side` degrees a side. */
function municipality(id: number, ine: string, name: string, lat: number, lon: number, side: number) {
  const corners = [
    { lat, lon },
    { lat, lon: lon + side },
    { lat: lat + side, lon: lon + side },
    { lat: lat + side, lon },
    { lat, lon },
  ];
  return {
    type: "relation",
    id,
    tags: { boundary: "administrative", admin_level: "8", name, "ine:municipio": ine },
    members: [{ type: "way", ref: id * 10, role: "outer", geometry: corners }],
  };
}

const listed = [
  { ine: "08019", name: "Barcelona" },
  { ine: "08101", name: "l'Hospitalet de Llobregat" },
];

describe("Metropolitan Fare Area build", () => {
  it("joins the listed municipalities' boundaries into one area, leaving out the others", () => {
    // Barcelona and l'Hospitalet side by side; Terrassa, not listed, further north.
    const osm: OverpassResponse = {
      elements: [
        municipality(1, "08019", "Barcelona", 41.35, 2.1, 0.1),
        municipality(2, "08101", "l'Hospitalet de Llobregat", 41.35, 2.0, 0.1),
        municipality(3, "08279", "Terrassa", 41.55, 2.0, 0.1),
      ],
    };

    const { dataset } = buildMetropolitanFareArea({ osm, municipalities: listed, builtAt });

    expect(dataset.builtAt).toBe("2026-12-06T12:00:00.000Z");
    expect(dataset.municipalities).toEqual(["Barcelona", "l'Hospitalet de Llobregat"]);
    // The two neighbours merge into one polygon.
    expect(dataset.area.coordinates).toHaveLength(1);
    expect(isInsideArea({ lat: 41.4, lng: 2.15 }, dataset.area)).toBe(true);
    expect(isInsideArea({ lat: 41.4, lng: 2.05 }, dataset.area)).toBe(true);
    expect(isInsideArea({ lat: 41.6, lng: 2.05 }, dataset.area)).toBe(false);
  });

  it("fails, naming them, when listed municipalities are missing from the extract", () => {
    const osm: OverpassResponse = { elements: [municipality(1, "08019", "Barcelona", 41.35, 2.1, 0.1)] };

    expect(() => buildMetropolitanFareArea({ osm, municipalities: listed, builtAt })).toThrow(
      "l'Hospitalet de Llobregat (08101)",
    );
  });
});

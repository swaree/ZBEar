import type { MetropolitanFareAreaDataset } from "../domain/types";
import { toMultiPolygon, union } from "./geometry";
import { parseOsmAreas, type OverpassResponse } from "./osm";

/** A municipality by its INE code (OSM `ine:municipio`), with its name for people. */
export interface Municipality {
  ine: string;
  name: string;
}

/**
 * The Metropolitan Fare Area part of the dataset build: the listed municipalities' OSM boundaries,
 * joined into one area. Fails when any listed municipality is missing from the extract, so the
 * published area never silently shrinks.
 */
export function buildMetropolitanFareArea(input: {
  /** OSM municipality boundaries (`admin_level=8`), in one Overpass `out geom` response. */
  osm: OverpassResponse;
  municipalities: Municipality[];
  builtAt: Date;
}): { dataset: MetropolitanFareAreaDataset } {
  const byIne = new Map(parseOsmAreas(input.osm).areas.map((area) => [area.tags["ine:municipio"], area]));
  const missing = input.municipalities.filter((m) => !byIne.has(m.ine));
  if (missing.length > 0) {
    throw new Error(`No OSM boundary for ${missing.map((m) => `${m.name} (${m.ine})`).join(", ")}`);
  }
  const area = union(...input.municipalities.map((m) => byIne.get(m.ine)!.polygons));
  return {
    dataset: {
      builtAt: input.builtAt.toISOString(),
      municipalities: input.municipalities.map((m) => m.name),
      area: toMultiPolygon(area),
    },
  };
}

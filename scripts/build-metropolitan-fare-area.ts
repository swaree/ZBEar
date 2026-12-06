/**
 * Dataset build, Metropolitan Fare Area part: fetches the OSM boundaries of the municipalities where
 * a transit journey costs a single zone (src/dataset/metropolitanFareMunicipalities.ts), joins them
 * into one area, and writes the published dataset.
 *
 *   npm run data:fare-area
 *
 * Any fetch failure, or a municipality missing from OSM, aborts the build, so the previously
 * published area stays in place.
 */
import { writeFile } from "node:fs/promises";
import { buildMetropolitanFareArea } from "../src/dataset/buildMetropolitanFareArea";
import { metropolitanFareMunicipalities } from "../src/dataset/metropolitanFareMunicipalities";
import type { OverpassResponse } from "../src/dataset/osm";
import { queryOverpass } from "./overpass";

const OUTPUT = new URL("../public/data/metropolitan-fare-area.json", import.meta.url);
const OSM_QUERY = `[out:json][timeout:120];
area["ISO3166-2"="ES-CT"]["admin_level"="4"]->.catalonia;
relation["boundary"="administrative"]["admin_level"="8"]["ine:municipio"~"^(${metropolitanFareMunicipalities
  .map((m) => m.ine)
  .join("|")})$"](area.catalonia);
out geom;`;

async function main() {
  const osm: OverpassResponse = {
    elements: await queryOverpass<OverpassResponse["elements"][number]>(OSM_QUERY, "Metropolitan Fare Area municipalities"),
  };
  const { dataset } = buildMetropolitanFareArea({ osm, municipalities: metropolitanFareMunicipalities, builtAt: new Date() });
  await writeFile(OUTPUT, JSON.stringify(dataset));
  const points = dataset.area.coordinates.flat(2).length;
  console.log(
    `Metropolitan Fare Area: ${dataset.municipalities.length} municipalities, ` +
      `${dataset.area.coordinates.length} polygon(s), ${points} points → ${OUTPUT.pathname}`,
  );
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

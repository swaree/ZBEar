import type { MetropolitanFareAreaDataset } from "../domain/types";

/** The Metropolitan Fare Area, built by `npm run data:fare-area` and served next to the app. */
export async function loadMetropolitanFareArea(): Promise<MetropolitanFareAreaDataset> {
  const res = await fetch(`${import.meta.env.BASE_URL}data/metropolitan-fare-area.json`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as MetropolitanFareAreaDataset;
}

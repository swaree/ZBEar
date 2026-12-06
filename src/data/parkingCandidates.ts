import type { ParkingCandidate, ParkingCandidateDataset, SearchArea } from "../domain/types";

/**
 * The Discovered Parking Candidates and the Search Areas, built by `npm run data:candidates` and served
 * next to the app. A dataset built before Search Areas existed has none.
 */
export async function loadDiscoveredParkingCandidates(): Promise<{ candidates: ParkingCandidate[]; searchAreas: SearchArea[] }> {
  const res = await fetch(`${import.meta.env.BASE_URL}data/parking-candidates.json`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const dataset = (await res.json()) as Partial<ParkingCandidateDataset> & Pick<ParkingCandidateDataset, "candidates">;
  return { candidates: dataset.candidates, searchAreas: dataset.searchAreas ?? [] };
}

import type { RoutingEngine, TransitItinerary } from "../routing/RoutingEngine";
import { earliestArriving, latestLeaving } from "./itineraries";
import { returnStartsAt } from "./recommend";
import type { Option, TripRequest } from "./types";

/** What an Option shown to the traveller adds to its times: the transit steps, each null when none was found. */
export interface OptionDetails {
  /** From the parking to the Destination, arriving by the arrive-by time. */
  transitThere: TransitItinerary | null;
  /** Null when the Trip has no return. */
  transitBack: TransitItinerary | null;
}

/**
 * An Option's details: the itineraries it was checked with, when it has them, or else fetched now. Each
 * fetch takes full itineraries, far heavier than the durations it was ranked by, so this is only for the
 * Options shown.
 */
export async function detailOption(
  trip: TripRequest,
  option: Pick<Option, "candidate" | "itineraries">,
  engine: RoutingEngine,
): Promise<OptionDetails> {
  if (option.itineraries) return { transitThere: option.itineraries.there, transitBack: option.itineraries.back };
  const parking = option.candidate.location;
  const leaveDestinationAt = returnStartsAt(trip);
  const [there, back] = await Promise.all([
    engine.transitItinerariesArrivingBy(parking, trip.destination, trip.arriveBy),
    leaveDestinationAt && engine.transitItinerariesLeavingAt(trip.destination, parking, leaveDestinationAt),
  ]);
  return { transitThere: latestLeaving(there), transitBack: back ? earliestArriving(back) : null };
}

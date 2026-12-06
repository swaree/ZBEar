import type { TransitItinerary } from "../routing/RoutingEngine";
import { isInsideArea, type MultiPolygon } from "./zbe";

/** Which itineraries may be taken. */
export type ItineraryFilter = (itinerary: TransitItinerary) => boolean;

const any: ItineraryFilter = () => true;

/**
 * Arriving by a time: the itinerary that leaves latest, the way `transitManyToOne` measures transit, or
 * as late with fewer transfers; only among those `accept` allows. Null when there is none.
 */
export function latestLeaving(itineraries: TransitItinerary[], accept: ItineraryFilter = any): TransitItinerary | null {
  return best(itineraries.filter(accept), (a, b) => b.departAt.getTime() - a.departAt.getTime());
}

/**
 * Leaving at a time: the itinerary that arrives first, the way `transitOneToMany` measures transit, or
 * as soon with fewer transfers; only among those `accept` allows. Null when there is none.
 */
export function earliestArriving(itineraries: TransitItinerary[], accept: ItineraryFilter = any): TransitItinerary | null {
  return best(itineraries.filter(accept), (a, b) => a.arriveAt.getTime() - b.arriveAt.getTime());
}

/**
 * Whether an itinerary boards and alights every line inside the area, so that it changes lines only
 * there. What the lines pass through, and where the walks go, don't matter.
 */
export function changesOnlyInside(area: MultiPolygon): ItineraryFilter {
  return (itinerary) =>
    itinerary.legs.every((leg) => leg.mode === "walk" || (isInsideArea(leg.from, area) && isInsideArea(leg.to, area)));
}

/** The first itinerary by `order`, then by fewer transfers. */
function best(
  itineraries: TransitItinerary[],
  order: (a: TransitItinerary, b: TransitItinerary) => number,
): TransitItinerary | null {
  return [...itineraries].sort((a, b) => order(a, b) || a.transfers - b.transfers)[0] ?? null;
}

import type {
  DiscoveredParkingCandidate,
  LatLng,
  ParkingCandidateDataset,
  ParkingConditions,
  ParkingKind,
  SearchArea,
} from "../domain/types";
import { isInsideAnyZbe, type Zbe } from "../domain/zbe";
import { NearbyIndex } from "./nearbyIndex";

/** One element of an Overpass `out center` response: a node has a position, a way or relation a center. */
export interface OverpassPlace {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** A car park must be within this straight-line distance of a transit stop, in m. */
const MAX_STOP_DISTANCE_M = 500;
/** Car parks within this distance of each other merge into one Parking Candidate, in m. */
const MERGE_DISTANCE_M = 150;
/** Unserved transit stops within this distance of each other make one Search Area, in m. */
const SEARCH_AREA_MERGE_DISTANCE_M = 500;

/**
 * OSM `access` values that bar a member of the public. Resident-only (`residents`) is not
 * among them: it's a Parking Condition, and such a car park is still worth listing.
 */
const PRIVATE_ACCESS = new Set(["private", "customers", "permit", "no", "delivery", "employees"]);

/**
 * Where a bus, tram, metro or train picks passengers up, however OSM tags it: any of these
 * values of any of these keys. The build script's Overpass query asks for exactly these.
 */
export const TRANSIT_STOP_TAGS: Record<string, string[]> = {
  highway: ["bus_stop"],
  amenity: ["bus_station"],
  public_transport: ["platform", "stop_position", "station"],
  railway: ["station", "halt", "tram_stop", "platform", "subway_entrance"],
};

/**
 * The Discovered Parking Candidates part of the dataset build, from OSM car parks
 * (`amenity=parking`) and transit stops of any mode. Distance to a ZBE edge doesn't matter: a
 * car park at a fast rail station far out can beat one at the edge, and each query picks the
 * ones worth routing.
 */
export function buildParkingCandidates(input: {
  /** OSM car parks and transit stops, in one Overpass `out center` response. */
  osm: { elements: OverpassPlace[] };
  /** The published ZBEs: no candidate may lie inside one, or in its disputed areas. */
  zbes: Zbe[];
  /** A car park must be within this straight-line distance of a transit stop, in m (default ~500). */
  maxStopDistanceM?: number;
  /** Car parks within this distance of each other merge into one Parking Candidate, in m (default ~150). */
  mergeDistanceM?: number;
  builtAt: Date;
}): { dataset: ParkingCandidateDataset } {
  const places = input.osm.elements.flatMap((element) => {
    const location = locationOf(element);
    return location ? [{ element, tags: element.tags ?? {}, location }] : [];
  });
  const stops = new NearbyIndex(
    places.filter((p) => isTransitStop(p.tags)),
    input.maxStopDistanceM ?? MAX_STOP_DISTANCE_M,
  );
  const carParks = places.filter(
    ({ tags, location }) =>
      isCarPark(tags) &&
      !PRIVATE_ACCESS.has(tags.access ?? "") &&
      !isInsideAnyZbe(location, input.zbes) &&
      stops.within(location).length > 0,
  );
  const candidates = mergeNeighbours(carParks, input.mergeDistanceM ?? MERGE_DISTANCE_M, carParkPriority).map(
    ({ element, tags, location }): DiscoveredParkingCandidate => ({
      id: idOf(element),
      name: tags.name ?? carParkNameNear(stops.within(location)),
      location,
      kind: kindOf(tags),
      conditions: conditionsOf(tags),
    }),
  );
  const nearCandidates = new NearbyIndex(candidates, input.maxStopDistanceM ?? MAX_STOP_DISTANCE_M);
  const unservedStops = places.filter(
    ({ tags, location }) =>
      isTransitStop(tags) && !isInsideAnyZbe(location, input.zbes) && nearCandidates.within(location).length === 0,
  );
  const searchAreas = mergeNeighbours(unservedStops, SEARCH_AREA_MERGE_DISTANCE_M, stopPriority).map(
    ({ element, location }): SearchArea => {
      // Its own stop first, at no distance.
      const stop = stopNameNear(stops.within(location));
      return { id: `area:${idOf(element)}`, name: `Streets near ${stop ?? "a transit stop"}`, location };
    },
  );
  return { dataset: { builtAt: input.builtAt.toISOString(), candidates, searchAreas } };
}

/** A name for an unnamed car park, from the nearest transit stop that has one. */
function carParkNameNear(stopsNearestFirst: Place[]): string {
  const stop = stopNameNear(stopsNearestFirst);
  return stop ? `Car park near ${stop}` : "Car park";
}

/**
 * The name of the nearest transit stop that says where it is. A rail platform's name is usually its
 * track number ("Via 1"), which says nothing about the place.
 */
function stopNameNear(stopsNearestFirst: Place[]): string | null {
  return stopsNearestFirst.find((s) => s.tags.name && s.tags.railway !== "platform")?.tags.name ?? null;
}

interface Place {
  element: OverpassPlace;
  tags: Record<string, string>;
  location: LatLng;
}

/**
 * Merges places within `distanceM` of each other into one, which takes the place of the first of them
 * by `priority`, else the lowest OSM ID. New OSM elements get higher IDs, so mapping another place
 * nearby, or editing one, leaves the merged one's ID alone unless the newcomer has a higher priority.
 * Each place joins the first one near it rather than chaining through neighbours, so a row of car parks
 * (or stops) along a street doesn't become one a kilometre long. The result is in OSM ID order,
 * whatever the input order.
 */
function mergeNeighbours(places: Place[], distanceM: number, priority: (place: Place) => number): Place[] {
  const byPriority = [...places].sort((a, b) => priority(b) - priority(a) || compareIds(a.element, b.element));
  const index = new NearbyIndex(byPriority, distanceM);
  const merged = new Set<Place>();
  const kept: Place[] = [];
  for (const place of byPriority) {
    if (merged.has(place)) continue;
    kept.push(place);
    for (const neighbour of index.within(place.location)) merged.add(neighbour);
  }
  return kept.sort((a, b) => compareIds(a.element, b.element));
}

/**
 * Which car park a merged Parking Candidate is made from: a P+R, else a car park mapped as such rather
 * than by its entrance.
 */
const carParkPriority = (p: Place) =>
  2 * Number(kindOf(p.tags) === "park-and-ride") + Number(p.tags.amenity === "parking");

/** Which stop a Search Area is built around: a station (rail, metro or bus) before any other stop. */
const stopPriority = ({ tags }: Place) =>
  Number(
    ["station", "halt"].includes(tags.railway ?? "") ||
      tags.public_transport === "station" ||
      tags.amenity === "bus_station",
  );

const idOf = (element: OverpassPlace) => `osm:${element.type}/${element.id}`;

function compareIds(a: OverpassPlace, b: OverpassPlace): number {
  return a.type < b.type ? -1 : a.type > b.type ? 1 : a.id - b.id;
}

function locationOf(element: OverpassPlace): LatLng | null {
  if (element.center) return { lat: element.center.lat, lng: element.center.lon };
  if (element.lat != null && element.lon != null) return { lat: element.lat, lng: element.lon };
  return null;
}

/**
 * OSM `amenity` values for a car park: the car park itself, or, for an underground or multi-storey one
 * that is mapped only by it, its entrance. The build script's Overpass query asks for exactly these.
 */
export const CAR_PARK_AMENITIES = ["parking", "parking_entrance"];

const isCarPark = (tags: Record<string, string>) => CAR_PARK_AMENITIES.includes(tags.amenity ?? "");

function isTransitStop(tags: Record<string, string>): boolean {
  return Object.entries(TRANSIT_STOP_TAGS).some(([key, values]) => values.includes(tags[key] ?? ""));
}

/** OSM `parking` values for parking on or beside the carriageway rather than in a car park. */
const STREET_PARKING = new Set(["street_side", "lane", "on_kerb", "half_on_kerb", "shoulder"]);

function kindOf(tags: Record<string, string>): ParkingKind {
  if (tags.park_ride && tags.park_ride !== "no") return "park-and-ride";
  if (STREET_PARKING.has(tags.parking ?? "")) return "street";
  return "car-park";
}

function conditionsOf(tags: Record<string, string>): ParkingConditions {
  const conditions: ParkingConditions = {};
  if (tags.fee) conditions.fee = tags.fee;
  if (tags.charge) conditions.charge = tags.charge;
  if (tags.maxstay) conditions.maxStay = tags.maxstay;
  if (tags["maxstay:conditional"]) conditions.maxStayConditional = tags["maxstay:conditional"];
  if (tags.opening_hours) conditions.openingHours = tags.opening_hours;
  // Kept even when anyone may park: a missing access is unknown, not open.
  if (tags.access) conditions.access = tags.access;
  return conditions;
}

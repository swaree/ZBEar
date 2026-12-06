import { describe, expect, it } from "vitest";
import { changesOnlyInside, earliestArriving, latestLeaving } from "./itineraries";
import type { LatLng } from "./types";
import type { MultiPolygon } from "./zbe";
import type { TransitItinerary, TransitLeg } from "../routing/RoutingEngine";

const at = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00+01:00`);

/** A ride between two stops, by their positions. */
function ride(from: LatLng, to: LatLng, departAt = "08:10", arriveAt = "08:40"): TransitLeg {
  return {
    mode: "rail",
    line: "R4",
    headsign: null,
    color: null,
    agency: null,
    stopsBetween: 3,
    fromName: "A stop",
    toName: "Another stop",
    from,
    to,
    departAt: at(departAt),
    arriveAt: at(arriveAt),
    path: [from, to],
  };
}

function walk(from: LatLng, to: LatLng): TransitLeg {
  return { mode: "walk", distanceM: 300, fromName: null, toName: null, from, to, departAt: at("08:00"), arriveAt: at("08:05"), path: [from, to] };
}

function itinerary(departAt: string, arriveAt: string, transfers: number, legs: TransitLeg[] = []): TransitItinerary {
  return { departAt: at(departAt), arriveAt: at(arriveAt), transfers, legs };
}

describe("picking an itinerary", () => {
  it("arriving by a time, takes the one that leaves latest, then the one with fewer transfers", () => {
    const early = itinerary("08:00", "08:40", 0);
    const lateWithTwoChanges = itinerary("08:15", "08:55", 2);
    const lateWithOneChange = itinerary("08:15", "08:58", 1);

    expect(latestLeaving([early, lateWithTwoChanges, lateWithOneChange])).toBe(lateWithOneChange);
  });

  it("leaving at a time, takes the one that arrives first, then the one with fewer transfers", () => {
    const late = itinerary("18:00", "18:50", 0);
    const soonWithTwoChanges = itinerary("18:05", "18:40", 2);
    const soonWithNoChange = itinerary("18:10", "18:40", 0);

    expect(earliestArriving([late, soonWithTwoChanges, soonWithNoChange])).toBe(soonWithNoChange);
  });

  it("gives nothing when there is no itinerary, or none it may take", () => {
    const one = itinerary("08:00", "08:40", 0);

    expect(latestLeaving([])).toBeNull();
    expect(earliestArriving([one], () => false)).toBeNull();
  });

  it("takes the best of the itineraries it may take", () => {
    const best = itinerary("08:20", "08:55", 0);
    const next = itinerary("08:10", "08:50", 0);

    expect(latestLeaving([best, next], (it) => it !== best)).toBe(next);
  });
});

describe("changes only inside an area", () => {
  // A square area of 0.1° a side.
  const area: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [2.0, 41.3],
          [2.1, 41.3],
          [2.1, 41.4],
          [2.0, 41.4],
          [2.0, 41.3],
        ],
      ],
    ],
  };
  const inside = (n: number): LatLng => ({ lat: 41.31 + n * 0.01, lng: 2.05 });
  const outside = { lat: 41.5, lng: 2.05 };

  it("accepts an itinerary that boards and alights every line inside the area, whatever the lines pass through", () => {
    const it = itinerary("08:00", "08:40", 1, [walk(outside, inside(1)), ride(inside(1), inside(2)), ride(inside(3), inside(4))]);

    expect(changesOnlyInside(area)(it)).toBe(true);
  });

  it("refuses an itinerary that changes lines outside the area", () => {
    const it = itinerary("08:00", "08:40", 1, [ride(inside(1), outside), ride(outside, inside(2))]);

    expect(changesOnlyInside(area)(it)).toBe(false);
  });

  it("refuses an itinerary that boards its first line outside the area", () => {
    const it = itinerary("08:00", "08:40", 0, [walk(inside(1), outside), ride(outside, inside(2))]);

    expect(changesOnlyInside(area)(it)).toBe(false);
  });

  it("accepts walking all the way, which boards nothing", () => {
    expect(changesOnlyInside(area)(itinerary("08:00", "08:40", 0, [walk(outside, inside(1))]))).toBe(true);
  });
});

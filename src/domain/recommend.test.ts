import { describe, expect, it } from "vitest";
import { recommend, returnStartsAt } from "./recommend";
import type { LatLng, ParkingCandidate, SearchArea, TripRequest } from "./types";
import type { EnvironmentalLabel, Zbe } from "./zbe";
import { fakeRoutingEngine } from "../routing/fakeRoutingEngine";
import type { TrafficDrive, TransitDuration, TransitItinerary } from "../routing/RoutingEngine";

const origin: LatLng = { lat: 41.6, lng: 1.9 };
const destination: LatLng = { lat: 41.387, lng: 2.17 };
const arriveBy = new Date("2026-12-01T09:00:00+01:00");
/** The Trip most tests plan, with no Return Leg; the fake routing engine refuses to route any other. */
const trip = { origin, destination, arriveBy };

const min = (m: number) => m * 60;

const noZbes = { zbes: [] };

/** A synthetic ZBE made of axis-aligned squares, each given by its south-west corner and side in degrees. */
function squareZbe(id: string, ...squares: { lat: number; lng: number; side: number }[]): Zbe {
  return {
    id,
    name: `ZBE ${id}`,
    perimeter: {
      type: "MultiPolygon",
      coordinates: squares.map(({ lat, lng, side }) => [
        [
          [lng, lat],
          [lng + side, lat],
          [lng + side, lat + side],
          [lng, lat + side],
          [lng, lat],
        ],
      ]),
    },
    restrictionWindow: { weekdays: [1, 2, 3, 4, 5], start: "07:00", end: "20:00" },
    barredLabels: ["none"],
  };
}

function candidate(id: string, lat: number, timeToFindSpaceMin: number, lng = 2.0): ParkingCandidate {
  return {
    id,
    name: `Candidate ${id}`,
    location: { lat, lng },
    kind: "car-park",
    conditions: {},
    timeToFindSpaceS: min(timeToFindSpaceMin),
  };
}

/** A Parking Candidate on the straight line from the Origin to the Destination, a fraction `t` of the way. */
function candidateOnTheWay(id: string, t: number, timeToFindSpaceMin = 3): ParkingCandidate {
  return candidate(
    id,
    origin.lat + t * (destination.lat - origin.lat),
    timeToFindSpaceMin,
    origin.lng + t * (destination.lng - origin.lng),
  );
}

/**
 * A hand-made drive with traffic from the Origin, through `via` (each a point and the minute the car
 * passes it), to `to`, which it reaches at `totalMin`.
 */
function trafficDrive(to: LatLng, totalMin: number, ...via: [lat: number, lng: number, atMin: number][]): TrafficDrive {
  return {
    durationS: min(totalMin),
    distanceM: 30_000,
    path: [
      { ...origin, atS: 0 },
      ...via.map(([lat, lng, atMin]) => ({ lat, lng, atS: min(atMin) })),
      { ...to, atS: min(totalMin) },
    ],
  };
}

describe("recommend", () => {
  it("ranks Options by door-to-door time: drive + finding a space + transit", async () => {
    const a = candidate("a", 41.41, 3);
    const b = candidate("b", 41.42, 3);
    const c = candidate("c", 41.43, 10);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [a.location, min(20)],
        [b.location, min(10)],
        [c.location, min(30)],
      ],
      transitToDestination: [
        [a.location, { durationS: min(30), transfers: 1 }],
        [b.location, { durationS: min(50), transfers: 0 }],
        [c.location, { durationS: min(15), transfers: 0 }],
      ],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, [a, b, c], noZbes, engine);

    expect(recommendation.options.map((o) => [o.candidate.id, o.doorToDoorS / 60])).toEqual([
      ["a", 53],
      ["c", 55],
      ["b", 63],
    ]);
  });

  it("leaves out Parking Candidates that transit or driving cannot reach", async () => {
    const reachable = candidate("reachable", 41.41, 3);
    const noTransit = candidate("no-transit", 41.42, 3);
    const noDrive = candidate("no-drive", 41.43, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [reachable.location, min(20)],
        [noTransit.location, min(10)],
      ],
      transitToDestination: [
        [reachable.location, { durationS: min(30), transfers: 0 }],
        [noDrive.location, { durationS: min(10), transfers: 0 }],
      ],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, [reachable, noTransit, noDrive], noZbes, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["reachable"]);
  });

  it("returns at most the five fastest Options", async () => {
    const candidates = [1, 2, 3, 4, 5, 6, 7].map((n) => candidate(`c${n}`, 41.4 + n / 100, 3));
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: candidates.map((c, i) => [c.location, min(10 + i)]),
      transitToDestination: candidates.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, candidates.reverse(), noZbes, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
  });

  it("works back from the arrive-by time to when to leave the Origin and the parking", async () => {
    const a = candidate("a", 41.41, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[a.location, min(20)]],
      transitToDestination: [[a.location, { durationS: min(30), transfers: 0 }]],
    });

    const [option] = (await recommend({ origin, destination, arriveBy }, [a], noZbes, engine)).options;

    expect(option?.leaveOriginAt).toEqual(new Date("2026-12-01T08:07:00+01:00"));
    expect(option?.leaveParkingAt).toEqual(new Date("2026-12-01T08:30:00+01:00"));
  });

  it("never offers a Parking Candidate inside any ZBE", async () => {
    const zbes = [
      squareZbe("one", { lat: 41.4, lng: 2.0, side: 0.02 }),
      squareZbe("two", { lat: 41.5, lng: 2.0, side: 0.02 }, { lat: 41.6, lng: 2.0, side: 0.02 }),
    ];
    const insideOne = candidate("inside-one", 41.41, 3);
    const insideTwosSecondPolygon = candidate("inside-two-second-polygon", 41.61, 3);
    const outside = candidate("outside", 41.45, 3);
    const all = [insideOne, insideTwosSecondPolygon, outside];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(10)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(20), transfers: 0 }]),
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, { zbes }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["outside"]);
  });

  it("offers only Parking Candidates inside the Metropolitan Fare Area when the Trip asks for it", async () => {
    // The area: a square around the first two candidates.
    const metropolitanFareArea = squareZbe("fare", { lat: 41.4, lng: 1.99, side: 0.03 }).perimeter;
    const inside = candidate("inside", 41.41, 3);
    const alsoInside = candidate("also-inside", 41.42, 3);
    const outside = candidate("outside", 41.45, 3);
    const all = [inside, alsoInside, outside];
    // Walking all the way from each: no line boarded anywhere, so nothing to check but the parking.
    const walkThere: TransitItinerary = {
      departAt: new Date(arriveBy.getTime() - min(20) * 1000),
      arriveAt: arriveBy,
      transfers: 0,
      legs: [],
    };
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(10)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(20), transfers: 0 }]),
      itinerariesToDestination: all.map((c) => [c.location, [walkThere]]),
    });

    const limited = await recommend({ ...trip, metropolitanFareOnly: true }, all, { zbes: [], metropolitanFareArea }, engine);
    const unlimited = await recommend(trip, all, { zbes: [], metropolitanFareArea }, engine);

    expect(limited.options.map((o) => o.candidate.id).sort()).toEqual(["also-inside", "inside"]);
    expect(unlimited.options).toHaveLength(3);
  });

  it("treats a ZBE's disputed areas as inside it", async () => {
    const zbe: Zbe = {
      ...squareZbe("one", { lat: 41.4, lng: 2.0, side: 0.02 }),
      // Where OSM draws the ZBE ~1 km further north than DGT does.
      disputedAreas: squareZbe("disputed", { lat: 41.42, lng: 2.0, side: 0.01 }).perimeter,
    };
    const inDisputedArea = candidate("in-disputed-area", 41.425, 3);
    const outside = candidate("outside", 41.45, 3);
    const all = [inDisputedArea, outside];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(10)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(20), transfers: 0 }]),
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, { zbes: [zbe] }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["outside"]);
  });

  it("compares each Option with the Baseline: the whole Trip by transit from the Origin", async () => {
    const fast = candidate("fast", 41.41, 3);
    const slow = candidate("slow", 41.42, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [fast.location, min(20)],
        [slow.location, min(40)],
      ],
      transitToDestination: [
        [fast.location, { durationS: min(30), transfers: 0 }],
        [slow.location, { durationS: min(60), transfers: 1 }],
        [origin, { durationS: min(90), transfers: 2 }],
      ],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, [fast, slow], noZbes, engine);

    expect(recommendation.baseline).toEqual({
      transitS: min(90),
      transfers: 2,
      leaveOriginAt: new Date("2026-12-01T07:30:00+01:00"),
      returnLeg: null,
    });
    // fast: 20 + 3 + 30 = 53 min, 37 min saved; slow: 40 + 3 + 60 = 103 min, 13 min lost.
    expect(recommendation.options.map((o) => [o.candidate.id, o.timeSavedS])).toEqual([
      ["fast", min(37)],
      ["slow", -min(13)],
    ]);
  });

  it("gives the Baseline even when no Parking Candidate works", async () => {
    const unreachable = candidate("unreachable", 41.41, 3);
    const engine = fakeRoutingEngine({ ...trip, transitToDestination: [[origin, { durationS: min(90), transfers: 2 }]] });

    const recommendation = await recommend({ origin, destination, arriveBy }, [unreachable], noZbes, engine);

    expect(recommendation.options).toEqual([]);
    expect(recommendation.baseline?.transitS).toBe(min(90));
  });

  it("has no Baseline, and no time saved, when transit can't reach the Destination from the Origin", async () => {
    const a = candidate("a", 41.41, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[a.location, min(20)]],
      transitToDestination: [[a.location, { durationS: min(30), transfers: 0 }]],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, [a], noZbes, engine);

    expect(recommendation.baseline).toBeNull();
    expect(recommendation.options[0]?.timeSavedS).toBeNull();
  });

  it("leaves out a Parking Candidate far off the way from the Origin to the Destination, however fast", async () => {
    const onTheWay = candidateOnTheWay("on-the-way", 0.6);
    // Up the coast past Mataró: ~35 km out of the way of a 33 km Trip.
    const offTheWay = candidate("off-the-way", 41.55, 3, 2.45);
    const all = [onTheWay, offTheWay];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [onTheWay.location, min(25)],
        [offTheWay.location, min(5)],
      ],
      transitToDestination: all.map((c) => [c.location, { durationS: min(20), transfers: 0 }]),
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, noZbes, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["on-the-way"]);
  });

  it("takes the detour bound as a setting", async () => {
    const offTheWay = candidate("off-the-way", 41.55, 3, 2.45);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[offTheWay.location, min(5)]],
      transitToDestination: [[offTheWay.location, { durationS: min(20), transfers: 0 }]],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, [offTheWay], noZbes, engine, {
      maxDetourRatio: 3,
    });

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["off-the-way"]);
  });

  it("stays within Transitous fair use by routing only the Parking Candidates with the smallest detours", async () => {
    // 127 on the straight line, plus 13 a few km beside it (still within the detour bound) that would be faster.
    const onTheWay = Array.from({ length: 127 }, (_, i) => candidateOnTheWay(`on-${i}`, 0.1 + (0.8 * i) / 127));
    const besideTheWay = Array.from({ length: 13 }, (_, i) => {
      const c = candidateOnTheWay(`beside-${i}`, 0.45 + i / 120);
      return { ...c, location: { lat: c.location.lat + 0.062, lng: c.location.lng + 0.0868 } };
    });
    const all = [...besideTheWay, ...onTheWay];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, c.id.startsWith("beside") ? min(5) : min(30)]),
      transitToDestination: [
        ...all.map((c): [LatLng, { durationS: number; transfers: number }] => [c.location, { durationS: min(20), transfers: 0 }]),
        [origin, { durationS: min(90), transfers: 1 }],
      ],
      maxPointsPerCall: 128,
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, noZbes, engine);

    expect(recommendation.options).toHaveLength(5);
    expect(recommendation.options.every((o) => o.candidate.id.startsWith("on-"))).toBe(true);
    expect(recommendation.baseline?.transitS).toBe(min(90));
  });

  it("lets a Parking Candidate far from every ZBE edge beat one at the edge on door-to-door time", async () => {
    // A ZBE around the Destination; the Origin is ~33 km away.
    const zbe = squareZbe("barcelona", { lat: 41.36, lng: 2.12, side: 0.06 });
    const atTheEdge = candidate("at-the-edge", 41.355, 3, 2.15);
    // A Rodalies station a third of the way from the Origin, ~20 km from the ZBE's edge.
    const farOut = candidateOnTheWay("far-out", 0.33);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        // The last kilometres into the city are slow.
        [atTheEdge.location, min(45)],
        [farOut.location, min(12)],
      ],
      transitToDestination: [
        [atTheEdge.location, { durationS: min(15), transfers: 0 }],
        [farOut.location, { durationS: min(28), transfers: 0 }],
      ],
      // Down the coast road, south of the ZBE, to the parking at its edge.
      trafficDriveFromOrigin: [[atTheEdge.location, trafficDrive(atTheEdge.location, 45, [41.35, 1.95, 30])]],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, [atTheEdge, farOut], { zbes: [zbe] }, engine);

    // far-out: 12 + 3 + 28 = 43 min; at-the-edge: 45 + 3 + 15 = 63 min.
    expect(recommendation.options.map((o) => [o.candidate.id, o.doorToDoorS / 60])).toEqual([
      ["far-out", 43],
      ["at-the-edge", 63],
    ]);
  });
});

describe("recommend: traffic pass", () => {
  it("ranks Options by their drive time with traffic, not free-flow", async () => {
    const jammed = candidate("jammed", 41.41, 3);
    const clear = candidate("clear", 41.42, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [jammed.location, min(15)],
        [clear.location, min(20)],
      ],
      transitToDestination: [
        [jammed.location, { durationS: min(30), transfers: 0 }],
        [clear.location, { durationS: min(30), transfers: 0 }],
      ],
      trafficDriveFromOrigin: [
        [jammed.location, trafficDrive(jammed.location, 40)],
        [clear.location, trafficDrive(clear.location, 22)],
      ],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, [jammed, clear], noZbes, engine);

    // clear: 22 + 3 + 30 = 55 min; jammed: 40 + 3 + 30 = 73 min.
    expect(recommendation.options.map((o) => [o.candidate.id, o.driveS / 60, o.doorToDoorS / 60])).toEqual([
      ["clear", 22, 55],
      ["jammed", 40, 73],
    ]);
    expect(recommendation.options[0]?.leaveOriginAt).toEqual(new Date("2026-12-01T08:05:00+01:00"));
  });

  it("gives each Option the road path of its drive with traffic: the drive that was checked against the ZBEs", async () => {
    const c = candidate("c", 41.45, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[c.location, min(20)]],
      transitToDestination: [[c.location, { durationS: min(30), transfers: 0 }]],
      trafficDriveFromOrigin: [[c.location, trafficDrive(c.location, 22, [41.55, 1.95, 8], [41.5, 1.98, 15])]],
    });

    const recommendation = await recommend(trip, [c], noZbes, engine);

    expect(recommendation.options[0]?.drivePath).toEqual([origin, { lat: 41.55, lng: 1.95 }, { lat: 41.5, lng: 1.98 }, c.location]);
  });

  it("checks traffic only for the best Parking Candidates by free-flow time, as many as the traffic pass size", async () => {
    const first = candidate("first", 41.41, 3);
    const second = candidate("second", 41.42, 3);
    // Third on free-flow time, though traffic would make it the fastest: it never gets a traffic check.
    const third = candidate("third", 41.43, 3);
    const all = [first, second, third];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [first.location, min(10)],
        [second.location, min(12)],
        [third.location, min(14)],
      ],
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      trafficDriveFromOrigin: [
        [first.location, trafficDrive(first.location, 25)],
        [second.location, trafficDrive(second.location, 25)],
        [third.location, trafficDrive(third.location, 5)],
      ],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, noZbes, engine, { trafficPassSize: 2 });

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["first", "second"]);
  });

  it("checks traffic for the best 20 Parking Candidates unless told otherwise", async () => {
    const all = Array.from({ length: 22 }, (_, i) => candidate(`c${i + 1}`, 41.4 + i / 200, 3));
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c, i) => [c.location, min(10 + i)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      // The two slowest on free-flow time would be the fastest with traffic.
      trafficDriveFromOrigin: all.map((c, i) => [c.location, trafficDrive(c.location, i >= 20 ? 5 : 40 + i)]),
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, noZbes, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
  });

  it("asks for the traffic when the driver would leave: the arrive-by time less transit, finding a space and the free-flow drive", async () => {
    const a = candidate("a", 41.41, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[a.location, min(20)]],
      transitToDestination: [[a.location, { durationS: min(30), transfers: 0 }]],
      // Rush hour builds up after 08:07: leaving then is a 26 min drive, any later is far slower.
      trafficDriveFromOrigin: [
        [
          a.location,
          (departAt) =>
            trafficDrive(a.location, departAt.getTime() === new Date("2026-12-01T08:07:00+01:00").getTime() ? 26 : 60),
        ],
      ],
    });

    const [option] = (await recommend({ origin, destination, arriveBy }, [a], noZbes, engine)).options;

    expect(option?.driveS).toBe(min(26));
    expect(option?.leaveOriginAt).toEqual(new Date("2026-12-01T08:01:00+01:00"));
  });

  it("leaves out a Parking Candidate the drive with traffic cannot reach", async () => {
    const reachable = candidate("reachable", 41.41, 3);
    const closedRoad = candidate("closed-road", 41.42, 3);
    const all = [reachable, closedRoad];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(10)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      trafficDriveFromOrigin: [[closedRoad.location, null]],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, noZbes, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["reachable"]);
  });
});

describe("recommend: drives through ZBEs", () => {
  /** West of the Origin, away from every straight drive to the candidates (which all lie east of it). */
  const westZbe = squareZbe("west", { lat: 41.5, lng: 1.8, side: 0.02 });

  it("discards an Option whose drive cuts through a ZBE during its Restriction Window", async () => {
    const around = candidate("around", 41.45, 3);
    const through = candidate("through", 41.46, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [around.location, min(25)],
        [through.location, min(20)],
      ],
      transitToDestination: [
        [around.location, { durationS: min(30), transfers: 0 }],
        [through.location, { durationS: min(30), transfers: 0 }],
      ],
      trafficDriveFromOrigin: [
        // Leaves at 08:07 and crosses the ZBE from north to south around 08:13, on a Tuesday.
        [through.location, trafficDrive(through.location, 20, [41.53, 1.81, 4], [41.49, 1.81, 8])],
      ],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, [around, through], { zbes: [westZbe] }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["around"]);
  });

  it("judges the Restriction Window on the time the car is inside the ZBE, not when it leaves the Origin", async () => {
    // Both drives take 27 min and spend about 16 min inside the ZBE (07:00–20:00 on weekdays).
    const throughWest = (to: LatLng) => trafficDrive(to, 27, [41.521, 1.81, 4], [41.519, 1.81, 5], [41.505, 1.81, 20], [41.49, 1.81, 22]);
    const late = candidate("late", 41.45, 3);
    const early = candidate("early", 41.46, 3);
    const beforeEight = { ...trip, arriveBy: new Date("2026-12-01T07:50:00+01:00") };
    const engine = fakeRoutingEngine({
      ...beforeEight,
      driveFromOrigin: [
        [late.location, min(27)],
        [early.location, min(27)],
      ],
      transitToDestination: [
        [late.location, { durationS: min(30), transfers: 0 }],
        [early.location, { durationS: min(50), transfers: 0 }],
      ],
      trafficDriveFromOrigin: [
        // Leaves at 06:50, enters the ZBE at 06:55 and is still inside at 07:10.
        [late.location, throughWest(late.location)],
        // Leaves at 06:30 and is out of the ZBE again by 06:51.
        [early.location, throughWest(early.location)],
      ],
    });

    const recommendation = await recommend(beforeEight, [late, early], { zbes: [westZbe] }, engine);

    expect(recommendation.options.map((o) => [o.candidate.id, o.leaveOriginAt])).toEqual([
      ["early", new Date("2026-12-01T06:30:00+01:00")],
    ]);
  });

  /** A Parking Candidate whose 20 min drive crosses the west ZBE in its first 10 min. */
  function throughWestEngine(c: ParkingCandidate, plannedTrip = trip) {
    return fakeRoutingEngine({
      ...plannedTrip,
      driveFromOrigin: [[c.location, min(20)]],
      transitToDestination: [[c.location, { durationS: min(30), transfers: 0 }]],
      trafficDriveFromOrigin: [[c.location, trafficDrive(c.location, 20, [41.53, 1.81, 2], [41.49, 1.81, 10])]],
    });
  }

  it("judges the Restriction Window in local Catalan time (Europe/Madrid), not UTC", async () => {
    const through = candidate("through", 41.46, 3);

    // In the ZBE from about 06:10 to 06:20 UTC, which is 07:10 to 07:20 in Barcelona in winter.
    const atSevenUtc = { ...trip, arriveBy: new Date("2026-12-01T07:00:00Z") };
    const recommendation = await recommend(atSevenUtc, [through], { zbes: [westZbe] }, throughWestEngine(through, atSevenUtc));

    expect(recommendation.options).toEqual([]);
  });

  it("lets a drive through a ZBE on a day outside its Restriction Window", async () => {
    const through = candidate("through", 41.46, 3);

    // Saturday morning; the window is Monday to Friday.
    const saturday = { ...trip, arriveBy: new Date("2026-12-05T09:00:00+01:00") };
    const recommendation = await recommend(saturday, [through], { zbes: [westZbe] }, throughWestEngine(through, saturday));

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["through"]);
  });

  it("counts driving through a ZBE's Disputed Areas as driving inside it", async () => {
    const through = candidate("through", 41.46, 3);
    // OSM draws a ZBE much further west than DGT does, across the drive.
    const zbe: Zbe = { ...squareZbe("one", { lat: 41.5, lng: 1.7, side: 0.02 }), disputedAreas: westZbe.perimeter };

    const recommendation = await recommend({ origin, destination, arriveBy }, [through], { zbes: [zbe] }, throughWestEngine(through));

    expect(recommendation.options).toEqual([]);
  });

  it("bars the vehicle only from the ZBEs that bar its Environmental Label", async () => {
    // Bars vehicles with no label, as the west ZBE does, but also B, C and ECO.
    const strictZbe: Zbe = { ...squareZbe("strict", { lat: 41.55, lng: 1.8, side: 0.02 }), barredLabels: ["none", "B", "C", "ECO"] };
    const throughWest = candidate("through-west", 41.45, 3);
    const throughStrict = candidate("through-strict", 41.46, 3);
    const all = [throughWest, throughStrict];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(20)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      trafficDriveFromOrigin: [
        [throughWest.location, trafficDrive(throughWest.location, 20, [41.53, 1.81, 2], [41.49, 1.81, 10])],
        [throughStrict.location, trafficDrive(throughStrict.location, 20, [41.58, 1.81, 2], [41.54, 1.81, 10])],
      ],
    });
    const plan = (vehicleLabel?: EnvironmentalLabel) =>
      recommend({ origin, destination, arriveBy, vehicleLabel }, all, { zbes: [westZbe, strictZbe] }, engine).then((r) =>
        r.options.map((o) => o.candidate.id).sort(),
      );

    expect(await plan()).toEqual([]);
    expect(await plan("none")).toEqual([]);
    expect(await plan("B")).toEqual(["through-west"]);
    expect(await plan("0")).toEqual(["through-strict", "through-west"]);
  });
});

describe("recommend: Exempt Corridors", () => {
  /** West of the Origin, away from every straight drive to the candidates (which all lie east of it). */
  const westZbe = squareZbe("west", { lat: 41.5, lng: 1.8, side: 0.02 });
  /** A road like the Rondes, running north to south right through the west ZBE along longitude 1.81. */
  const corridor: [number, number][] = [
    [1.81, 41.53],
    [1.81, 41.49],
  ];
  const withCorridor: Zbe = { ...westZbe, exemptCorridors: { type: "MultiLineString", coordinates: [corridor] } };

  /** A Parking Candidate whose 20 min drive runs through the west ZBE in its first 10 min, by way of `via`. */
  function engineThrough(c: ParkingCandidate, ...via: [lat: number, lng: number, atMin: number][]) {
    return fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[c.location, min(20)]],
      transitToDestination: [[c.location, { durationS: min(30), transfers: 0 }]],
      trafficDriveFromOrigin: [[c.location, trafficDrive(c.location, 20, ...via)]],
    });
  }

  it("lets a drive along an Exempt Corridor through a ZBE during its Restriction Window", async () => {
    const along = candidate("along", 41.46, 3);
    const engine = engineThrough(along, [41.53, 1.81, 2], [41.49, 1.81, 10]);

    const recommendation = await recommend({ origin, destination, arriveBy }, [along], { zbes: [withCorridor] }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["along"]);
  });

  it("discards a drive that takes an exit off the Exempt Corridor into the ZBE", async () => {
    const along = candidate("along", 41.45, 3);
    const offTheCorridor = candidate("off-the-corridor", 41.46, 3);
    const all = [along, offTheCorridor];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(20)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      trafficDriveFromOrigin: [
        [along.location, trafficDrive(along.location, 20, [41.53, 1.81, 2], [41.49, 1.81, 10])],
        // Leaves the corridor halfway through the ZBE, ~650 m east through its streets, and south out of it.
        [offTheCorridor.location, trafficDrive(offTheCorridor.location, 20, [41.53, 1.81, 2], [41.51, 1.81, 5], [41.51, 1.818, 7], [41.49, 1.818, 10])],
      ],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, { zbes: [withCorridor] }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["along"]);
  });

  it("counts a drive a few metres off the corridor's centreline as on it, but not a road 25 m beside it", async () => {
    // Longitude degrees are ~83.4 km here: 0.0001° is ~8 m, 0.0003° is ~25 m.
    const fewMetresOff = candidate("few-metres-off", 41.45, 3);
    const beside = candidate("beside", 41.46, 3);
    const all = [fewMetresOff, beside];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(20)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      trafficDriveFromOrigin: [
        [fewMetresOff.location, trafficDrive(fewMetresOff.location, 20, [41.53, 1.8101, 2], [41.49, 1.8101, 10])],
        [beside.location, trafficDrive(beside.location, 20, [41.53, 1.8103, 2], [41.49, 1.8103, 10])],
      ],
    });

    const recommendation = await recommend({ origin, destination, arriveBy }, all, { zbes: [withCorridor] }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["few-metres-off"]);
  });

  it("exempts a drive only from the ZBE whose Exempt Corridor it is on", async () => {
    // Another ZBE overlapping the west one's southern half, without corridors of its own.
    const overlapping = squareZbe("overlapping", { lat: 41.495, lng: 1.805, side: 0.01 });
    const along = candidate("along", 41.46, 3);
    const engine = engineThrough(along, [41.53, 1.81, 2], [41.49, 1.81, 10]);

    const recommendation = await recommend({ origin, destination, arriveBy }, [along], { zbes: [withCorridor, overlapping] }, engine);

    expect(recommendation.options).toEqual([]);
  });
});

describe("recommend: Return Leg", () => {
  const sixPm = new Date("2026-12-01T18:00:00+01:00");
  /** The usual Trip, back from the Destination at 18:00. */
  const roundTrip = { ...trip, return: { getBackAt: sixPm } };
  const returnFake = { ...trip, leaveDestinationAt: sixPm };

  it("ranks Options by outbound plus return door-to-door time when the Trip has a return", async () => {
    // Quick in the morning but a slow bus back in the evening.
    const morning = candidate("morning", 41.41, 3);
    const evening = candidate("evening", 41.42, 3);
    const tables = {
      driveFromOrigin: [
        [morning.location, min(20)],
        [evening.location, min(25)],
      ] as [LatLng, number][],
      transitToDestination: [
        [morning.location, { durationS: min(30), transfers: 0 }],
        [evening.location, { durationS: min(30), transfers: 0 }],
      ] as [LatLng, TransitDuration][],
    };
    const engine = fakeRoutingEngine({
      ...returnFake,
      ...tables,
      transitFromDestination: [
        [morning.location, { durationS: min(50), transfers: 1 }],
        [evening.location, { durationS: min(25), transfers: 0 }],
      ],
      driveToOrigin: [
        [morning.location, min(20)],
        [evening.location, min(25)],
      ],
    });

    const oneWay = await recommend(trip, [morning, evening], noZbes, fakeRoutingEngine({ ...trip, ...tables }));
    const recommendation = await recommend(roundTrip, [morning, evening], noZbes, engine);

    // One way: morning 20 + 3 + 30 = 53 min, evening 25 + 3 + 30 = 58 min.
    expect(oneWay.options.map((o) => [o.candidate.id, o.doorToDoorS / 60])).toEqual([
      ["morning", 53],
      ["evening", 58],
    ]);
    // Round trip: morning 53 + 50 + 20 = 123 min, evening 58 + 25 + 25 = 108 min.
    expect(recommendation.options.map((o) => [o.candidate.id, o.doorToDoorS / 60])).toEqual([
      ["evening", 108],
      ["morning", 123],
    ]);
  });

  /** A Parking Candidate 20 min from the Origin, 30 min by transit from the Destination either way. */
  function simpleRoundTrip(c: ParkingCandidate) {
    return fakeRoutingEngine({
      ...returnFake,
      driveFromOrigin: [[c.location, min(20)]],
      transitToDestination: [[c.location, { durationS: min(30), transfers: 0 }]],
      transitFromDestination: [[c.location, { durationS: min(40), transfers: 2 }]],
      driveToOrigin: [[c.location, min(25)]],
    });
  }

  it("works forward from Get back at to when the drive back starts and the Origin is reached", async () => {
    const a = candidate("a", 41.41, 3);

    const [option] = (await recommend(roundTrip, [a], noZbes, simpleRoundTrip(a))).options;

    expect(option?.returnLeg).toMatchObject({
      transitS: min(40),
      transfers: 2,
      driveS: min(25),
      driveFromParkingAt: new Date("2026-12-01T18:40:00+01:00"),
      arriveOriginAt: new Date("2026-12-01T19:05:00+01:00"),
    });
  });

  it("takes Stay for as a stay at the Destination, counted from the arrive-by time", async () => {
    const a = candidate("a", 41.41, 3);

    // Due at 09:00 and staying 9 hours: back from the Destination at 18:00.
    const recommendation = await recommend({ ...trip, return: { stayForS: min(9 * 60) } }, [a], noZbes, simpleRoundTrip(a));

    expect(recommendation.options.map((o) => [o.candidate.id, o.doorToDoorS / 60, o.returnLeg?.arriveOriginAt])).toEqual([
      ["a", 118, new Date("2026-12-01T19:05:00+01:00")],
    ]);
  });

  it("has no Return Leg when the Trip has no return", async () => {
    const a = candidate("a", 41.41, 3);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[a.location, min(20)]],
      transitToDestination: [[a.location, { durationS: min(30), transfers: 0 }]],
    });

    const [option] = (await recommend(trip, [a], noZbes, engine)).options;

    expect(option?.returnLeg).toBeNull();
    expect(option?.doorToDoorS).toBe(min(53));
  });

  /** West of the Origin, away from every straight drive to the candidates (which all lie east of it). */
  const westZbe = squareZbe("west", { lat: 41.5, lng: 1.8, side: 0.02 });

  /**
   * A hand-made drive with traffic back to the Origin from `from`, through `via` (each a point and the
   * minute the car passes it), reaching the Origin at `totalMin`.
   */
  function driveBack(from: LatLng, totalMin: number, ...via: [lat: number, lng: number, atMin: number][]): TrafficDrive {
    return {
      durationS: min(totalMin),
      distanceM: 30_000,
      path: [
        { ...from, atS: 0 },
        ...via.map(([lat, lng, atMin]) => ({ lat, lng, atS: min(atMin) })),
        { ...origin, atS: min(totalMin) },
      ],
    };
  }

  /** Two Parking Candidates alike but for the drive back: one cuts through the west ZBE in its first 10 min. */
  function oneDrivesBackThroughTheZbe(leaveDestinationAt: Date) {
    const clean = candidate("clean", 41.45, 3);
    const through = candidate("through", 41.46, 3);
    const all = [clean, through];
    const engine = fakeRoutingEngine({
      ...trip,
      leaveDestinationAt,
      driveFromOrigin: all.map((c) => [c.location, min(20)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      transitFromDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      driveToOrigin: [
        [clean.location, min(25)],
        [through.location, min(20)],
      ],
      trafficDriveToOrigin: [[through.location, driveBack(through.location, 20, [41.49, 1.81, 2], [41.53, 1.81, 10])]],
    });
    return { all, engine };
  }

  it("discards an Option whose drive back cuts through a ZBE during its Restriction Window", async () => {
    // Back on the road at 18:30, through the ZBE until about 18:40, on a Tuesday.
    const { all, engine } = oneDrivesBackThroughTheZbe(sixPm);

    const recommendation = await recommend(roundTrip, all, { zbes: [westZbe] }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["clean"]);
  });

  it("judges the drive back by when it is driven, not by the outbound drive's time", async () => {
    // Back on the road at 21:00, after the Restriction Window (07:00–20:00) has ended.
    const halfEight = new Date("2026-12-01T20:30:00+01:00");
    const { all, engine } = oneDrivesBackThroughTheZbe(halfEight);

    const recommendation = await recommend({ ...trip, return: { getBackAt: halfEight } }, all, { zbes: [westZbe] }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["through", "clean"]);
  });

  it("asks for the traffic back when the return transit reaches the parking", async () => {
    const a = candidate("a", 41.41, 3);
    const engine = fakeRoutingEngine({
      ...returnFake,
      driveFromOrigin: [[a.location, min(20)]],
      transitToDestination: [[a.location, { durationS: min(30), transfers: 0 }]],
      transitFromDestination: [[a.location, { durationS: min(40), transfers: 0 }]],
      driveToOrigin: [[a.location, min(20)]],
      // The evening rush eases at 18:40: leaving then is a 22 min drive, any earlier is far slower.
      trafficDriveToOrigin: [
        [a.location, (departAt) => driveBack(a.location, departAt.getTime() === new Date("2026-12-01T18:40:00+01:00").getTime() ? 22 : 60)],
      ],
    });

    const [option] = (await recommend(roundTrip, [a], noZbes, engine)).options;

    expect(option?.returnLeg?.driveS).toBe(min(22));
  });

  it("gives the Return Leg the road path of its drive back with traffic, the one checked against the ZBEs", async () => {
    const a = candidate("a", 41.41, 3);
    const engine = fakeRoutingEngine({
      ...returnFake,
      driveFromOrigin: [[a.location, min(20)]],
      transitToDestination: [[a.location, { durationS: min(30), transfers: 0 }]],
      transitFromDestination: [[a.location, { durationS: min(40), transfers: 0 }]],
      driveToOrigin: [[a.location, min(20)]],
      trafficDriveToOrigin: [[a.location, driveBack(a.location, 22, [41.5, 1.95, 10])]],
    });

    const [option] = (await recommend(roundTrip, [a], noZbes, engine)).options;

    expect(option?.returnLeg?.drivePath).toEqual([a.location, { lat: 41.5, lng: 1.95 }, origin]);
  });

  it("leaves out Parking Candidates that transit or driving cannot reach on the way back", async () => {
    const reachable = candidate("reachable", 41.41, 3);
    const noTransitBack = candidate("no-transit-back", 41.42, 3);
    const noDriveBack = candidate("no-drive-back", 41.43, 3);
    const closedRoadBack = candidate("closed-road-back", 41.44, 3);
    const all = [reachable, noTransitBack, noDriveBack, closedRoadBack];
    const engine = fakeRoutingEngine({
      ...returnFake,
      driveFromOrigin: all.map((c) => [c.location, min(20)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      transitFromDestination: all.filter((c) => c !== noTransitBack).map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      driveToOrigin: all.filter((c) => c !== noDriveBack).map((c) => [c.location, min(20)]),
      trafficDriveToOrigin: [[closedRoadBack.location, null]],
    });

    const recommendation = await recommend(roundTrip, all, noZbes, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["reachable"]);
  });

  it("checks traffic for the best Parking Candidates by round-trip free-flow time", async () => {
    // Best one way, but a long way back: with a traffic pass of one, only the other gets checked.
    const outboundOnly = candidate("outbound-only", 41.41, 3);
    const roundTripBest = candidate("round-trip-best", 41.42, 3);
    const all = [outboundOnly, roundTripBest];
    const engine = fakeRoutingEngine({
      ...returnFake,
      driveFromOrigin: [
        [outboundOnly.location, min(10)],
        [roundTripBest.location, min(15)],
      ],
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      transitFromDestination: [
        [outboundOnly.location, { durationS: min(60), transfers: 0 }],
        [roundTripBest.location, { durationS: min(30), transfers: 0 }],
      ],
      driveToOrigin: all.map((c) => [c.location, min(15)]),
    });

    const recommendation = await recommend(roundTrip, all, noZbes, engine, { trafficPassSize: 1 });

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["round-trip-best"]);
  });

  it("compares each Option with the Baseline both ways: the whole Trip by transit from the Origin and back", async () => {
    const a = candidate("a", 41.41, 3);
    const engine = fakeRoutingEngine({
      ...returnFake,
      driveFromOrigin: [[a.location, min(20)]],
      transitToDestination: [
        [a.location, { durationS: min(30), transfers: 0 }],
        [origin, { durationS: min(90), transfers: 2 }],
      ],
      transitFromDestination: [
        [a.location, { durationS: min(40), transfers: 0 }],
        [origin, { durationS: min(110), transfers: 3 }],
      ],
      driveToOrigin: [[a.location, min(25)]],
    });

    const recommendation = await recommend(roundTrip, [a], noZbes, engine);

    expect(recommendation.baseline).toEqual({
      transitS: min(90),
      transfers: 2,
      leaveOriginAt: new Date("2026-12-01T07:30:00+01:00"),
      returnLeg: { transitS: min(110), transfers: 3, arriveOriginAt: new Date("2026-12-01T19:50:00+01:00") },
    });
    // Baseline 90 + 110 = 200 min; a: 20 + 3 + 30 + 40 + 25 = 118 min, 82 min saved.
    expect(recommendation.options[0]?.timeSavedS).toBe(min(82));
  });

  it("has no Baseline when transit can't bring the traveller back to the Origin", async () => {
    const a = candidate("a", 41.41, 3);
    const engine = fakeRoutingEngine({
      ...returnFake,
      driveFromOrigin: [[a.location, min(20)]],
      transitToDestination: [
        [a.location, { durationS: min(30), transfers: 0 }],
        [origin, { durationS: min(90), transfers: 2 }],
      ],
      transitFromDestination: [[a.location, { durationS: min(40), transfers: 0 }]],
      driveToOrigin: [[a.location, min(25)]],
    });

    const recommendation = await recommend(roundTrip, [a], noZbes, engine);

    expect(recommendation.baseline).toBeNull();
    expect(recommendation.options[0]?.timeSavedS).toBeNull();
  });
});

describe("recommend: Direct Drive", () => {
  it("offers Direct Drive to a Destination outside every ZBE, parking there like on the street", async () => {
    const engine = fakeRoutingEngine({ ...trip, driveFromOrigin: [[destination, min(30)]] });

    const recommendation = await recommend(trip, [], noZbes, engine);

    // 30 min drive + 10 min to find a space at the Destination: leave at 08:20.
    expect(recommendation.directDrive).toEqual({
      driveS: min(30),
      timeToFindSpaceS: min(10),
      doorToDoorS: min(40),
      timeSavedS: null,
      leaveOriginAt: new Date("2026-12-01T08:20:00+01:00"),
      returnLeg: null,
      remarks: [],
    });
  });

  it("asks for the traffic when the traveller would leave: the arrive-by time less finding a space and the free-flow drive", async () => {
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[destination, min(30)]],
      // Leaving at 08:20 is a 45 min drive; any other time would be far slower.
      trafficDriveFromOrigin: [
        [destination, (departAt) => trafficDrive(destination, departAt.getTime() === new Date("2026-12-01T08:20:00+01:00").getTime() ? 45 : 90)],
      ],
    });

    const recommendation = await recommend(trip, [], noZbes, engine);

    expect(recommendation.directDrive).toMatchObject({ driveS: min(45), leaveOriginAt: new Date("2026-12-01T08:05:00+01:00") });
  });

  it("compares Direct Drive with the Baseline over the round trip", async () => {
    const sixPm = new Date("2026-12-01T18:00:00+01:00");
    const engine = fakeRoutingEngine({
      ...trip,
      leaveDestinationAt: sixPm,
      driveFromOrigin: [[destination, min(30)]],
      driveToOrigin: [[destination, min(35)]],
      transitToDestination: [[origin, { durationS: min(90), transfers: 2 }]],
      transitFromDestination: [[origin, { durationS: min(110), transfers: 3 }]],
    });

    const recommendation = await recommend({ ...trip, return: { getBackAt: sixPm } }, [], noZbes, engine);

    // Baseline 90 + 110 = 200 min; Direct Drive 30 + 10 + 35 = 75 min, 125 min saved.
    expect(recommendation.directDrive?.timeSavedS).toBe(min(125));
  });

  it("offers no Direct Drive when the drive to the Destination can't be routed", async () => {
    const noFreeFlow = await recommend(trip, [], noZbes, fakeRoutingEngine(trip));
    const noTraffic = await recommend(
      trip,
      [],
      noZbes,
      fakeRoutingEngine({ ...trip, driveFromOrigin: [[destination, min(30)]], trafficDriveFromOrigin: [[destination, null]] }),
    );

    expect([noFreeFlow.directDrive, noTraffic.directDrive]).toEqual([null, null]);
  });

  /** West of the Origin, away from the straight drive to the Destination (which lies east of it). */
  const westZbe = squareZbe("west", { lat: 41.5, lng: 1.8, side: 0.02 });

  /** A Direct Drive of 30 min whose first 10 min cross the west ZBE. */
  function throughWest(plannedTrip: typeof trip) {
    return fakeRoutingEngine({
      ...plannedTrip,
      driveFromOrigin: [[destination, min(30)]],
      trafficDriveFromOrigin: [[destination, trafficDrive(destination, 30, [41.53, 1.81, 2], [41.49, 1.81, 10])]],
    });
  }

  it("offers no Direct Drive when the drive to the Destination is inside a ZBE during its Restriction Window", async () => {
    // Leaves at 08:20 on a Tuesday, through the west ZBE until about 08:30.
    const recommendation = await recommend(trip, [], { zbes: [westZbe] }, throughWest(trip));

    expect(recommendation.directDrive).toBeNull();
  });

  it("offers Direct Drive through a ZBE outside its Restriction Window", async () => {
    const saturday = { ...trip, arriveBy: new Date("2026-12-05T09:00:00+01:00") };

    const recommendation = await recommend(saturday, [], { zbes: [westZbe] }, throughWest(saturday));

    expect(recommendation.directDrive?.leaveOriginAt).toEqual(new Date("2026-12-05T08:20:00+01:00"));
  });

  describe("with a return", () => {
    const sixPm = new Date("2026-12-01T18:00:00+01:00");
    const roundTrip = { ...trip, return: { getBackAt: sixPm } };

    /** Direct Drive there in 30 min, and back in 35 min along `back` when given, else in a straight line. */
    function roundTripEngine(back?: TrafficDrive) {
      return fakeRoutingEngine({
        ...trip,
        leaveDestinationAt: sixPm,
        driveFromOrigin: [[destination, min(30)]],
        driveToOrigin: [[destination, min(35)]],
        trafficDriveToOrigin: back ? [[destination, back]] : [],
      });
    }

    /** A 35 min drive back to the Origin whose first 10 min cross the west ZBE. */
    const backThroughWest: TrafficDrive = {
      durationS: min(35),
      distanceM: 40_000,
      path: [
        { ...destination, atS: 0 },
        { lat: 41.49, lng: 1.81, atS: min(2) },
        { lat: 41.53, lng: 1.81, atS: min(10) },
        { ...origin, atS: min(35) },
      ],
    };

    it("offers Direct Drive both ways when the drive back is legal too, leaving the Destination at Get back at", async () => {
      const recommendation = await recommend(roundTrip, [], { zbes: [westZbe] }, roundTripEngine());

      expect(recommendation.directDrive).toMatchObject({
        doorToDoorS: min(30 + 10 + 35),
        returnLeg: {
          driveS: min(35),
          leaveDestinationAt: sixPm,
          arriveOriginAt: new Date("2026-12-01T18:35:00+01:00"),
        },
        remarks: [],
      });
    });

    it("offers no Direct Drive when the drive back is inside a ZBE during its Restriction Window", async () => {
      // Back on the road at 18:00, through the west ZBE until about 18:10.
      const recommendation = await recommend(roundTrip, [], { zbes: [westZbe] }, roundTripEngine(backThroughWest));

      expect(recommendation.directDrive).toBeNull();
    });

    it("judges the drive back by when it is driven", async () => {
      // Back on the road at 20:30, after the Restriction Window (07:00–20:00) has ended.
      const halfEight = new Date("2026-12-01T20:30:00+01:00");
      const engine = fakeRoutingEngine({
        ...trip,
        leaveDestinationAt: halfEight,
        driveFromOrigin: [[destination, min(30)]],
        trafficDriveToOrigin: [[destination, backThroughWest]],
      });

      const recommendation = await recommend({ ...trip, return: { getBackAt: halfEight } }, [], { zbes: [westZbe] }, engine);

      expect(recommendation.directDrive?.returnLeg?.arriveOriginAt).toEqual(new Date("2026-12-01T21:05:00+01:00"));
    });

    it("offers no Direct Drive when the Destination can't be driven back from", async () => {
      const engine = fakeRoutingEngine({ ...trip, leaveDestinationAt: sixPm, driveFromOrigin: [[destination, min(30)]] });

      const recommendation = await recommend(roundTrip, [], noZbes, engine);

      expect(recommendation.directDrive).toBeNull();
    });
  });

  describe("with no return", () => {
    /** A ZBE around the Destination; the straight drive from the Origin enters it in its last minutes. */
    const aroundDestination = squareZbe("barcelona", { lat: 41.36, lng: 2.12, side: 0.06 });
    const straightThere = (plannedTrip: typeof trip) =>
      fakeRoutingEngine({ ...plannedTrip, driveFromOrigin: [[destination, min(30)]] });

    it("says Direct Drive is valid only when leaving after the next Restriction Window, or out of the ZBE before it starts", async () => {
      // In before 07:00 on a Tuesday, so the car can't leave again until 20:00.
      const early = { ...trip, arriveBy: new Date("2026-12-01T06:45:00+01:00") };

      const recommendation = await recommend(early, [], { zbes: [aroundDestination] }, straightThere(early));

      expect(recommendation.directDrive?.remarks).toEqual([
        {
          kind: "leave-outside-restriction",
          zbeNames: ["ZBE barcelona"],
          restrictedFrom: new Date("2026-12-01T07:00:00+01:00"),
          restrictedUntil: new Date("2026-12-01T20:00:00+01:00"),
        },
      ]);
    });

    it("counts finding a space at a Destination inside a ZBE as driving inside it", async () => {
      // The drive ends at 06:55, but finding a space runs on to 07:05, into the Restriction Window.
      const justAfterSeven = { ...trip, arriveBy: new Date("2026-12-01T07:05:00+01:00") };

      const recommendation = await recommend(justAfterSeven, [], { zbes: [aroundDestination] }, straightThere(justAfterSeven));

      expect(recommendation.directDrive).toBeNull();
    });

    it("looks ahead to the next day the Restriction Window applies", async () => {
      // Friday evening, after the window: the next one is Monday's.
      const fridayNight = { ...trip, arriveBy: new Date("2026-12-04T21:00:00+01:00") };

      const recommendation = await recommend(fridayNight, [], { zbes: [aroundDestination] }, straightThere(fridayNight));

      expect(recommendation.directDrive?.remarks).toMatchObject([
        {
          restrictedFrom: new Date("2026-12-07T07:00:00+01:00"),
          restrictedUntil: new Date("2026-12-07T20:00:00+01:00"),
        },
      ]);
    });

    it("joins the Restriction Windows of every ZBE the drive passes through", async () => {
      // The west ZBE, restricted 08:00–21:00, on the way; the Destination's, 07:00–20:00.
      const lateWest: Zbe = { ...westZbe, restrictionWindow: { weekdays: [1, 2, 3, 4, 5], start: "08:00", end: "21:00" } };
      const early = { ...trip, arriveBy: new Date("2026-12-01T06:45:00+01:00") };
      const engine = fakeRoutingEngine({
        ...early,
        driveFromOrigin: [[destination, min(30)]],
        trafficDriveFromOrigin: [[destination, trafficDrive(destination, 30, [41.53, 1.81, 2], [41.49, 1.81, 10])]],
      });

      const recommendation = await recommend(early, [], { zbes: [lateWest, aroundDestination] }, engine);

      expect(recommendation.directDrive?.remarks).toEqual([
        {
          kind: "leave-outside-restriction",
          zbeNames: ["ZBE west", "ZBE barcelona"],
          restrictedFrom: new Date("2026-12-01T07:00:00+01:00"),
          restrictedUntil: new Date("2026-12-01T21:00:00+01:00"),
        },
      ]);
    });

    it("needs no Remark when the drive passes through no ZBE that bars the car", async () => {
      const early = { ...trip, arriveBy: new Date("2026-12-01T06:45:00+01:00"), vehicleLabel: "B" as const };

      const recommendation = await recommend(early, [], { zbes: [aroundDestination] }, straightThere(early));

      expect(recommendation.directDrive?.remarks).toEqual([]);
    });
  });
});

describe("recommend: Parking Conditions", () => {
  const sixPm = new Date("2026-12-01T18:00:00+01:00");
  /** The usual Trip (Tuesday, due at 09:00), back from the Destination at 18:00. */
  const roundTrip = { ...trip, return: { getBackAt: sixPm } };

  /** Conditions under which nothing about the parking is unknown, and nothing conflicts with any stay. */
  const allKnownAndFine = { maxStay: "no", access: "yes", openingHours: "24/7" };

  function withConditions(c: ParkingCandidate, conditions: ParkingCandidate["conditions"]): ParkingCandidate {
    return { ...c, conditions };
  }

  /**
   * Round-trip routing where `fast` beats `slow` by 20 min each way. With a 3 min time to find a space,
   * the car reaches `fast` at 08:27 and leaves it at 18:30: a stay of just over 10 hours.
   */
  function fastAndSlow(fast: ParkingCandidate, slow: ParkingCandidate, plannedTrip: TripRequest = roundTrip) {
    const leaveDestinationAt = returnStartsAt(plannedTrip) ?? undefined;
    return fakeRoutingEngine({
      ...plannedTrip,
      leaveDestinationAt,
      driveFromOrigin: [
        [fast.location, min(20)],
        [slow.location, min(30)],
      ],
      transitToDestination: [
        [fast.location, { durationS: min(30), transfers: 0 }],
        [slow.location, { durationS: min(40), transfers: 0 }],
      ],
      ...(leaveDestinationAt && {
        transitFromDestination: [
          [fast.location, { durationS: min(30), transfers: 0 }],
          [slow.location, { durationS: min(40), transfers: 0 }],
        ] as [LatLng, TransitDuration][],
        driveToOrigin: [
          [fast.location, min(20)],
          [slow.location, min(30)],
        ] as [LatLng, number][],
      }),
    });
  }

  it("ranks an Option whose maximum stay is shorter than the stay below every other, without hiding it", async () => {
    const fast = withConditions(candidate("fast", 41.41, 3), { ...allKnownAndFine, maxStay: "2 hours" });
    const slow = withConditions(candidate("slow", 41.42, 3), allKnownAndFine);

    const recommendation = await recommend(roundTrip, [fast, slow], noZbes, fastAndSlow(fast, slow));

    expect(recommendation.options.map((o) => [o.candidate.id, o.parkingConflicts])).toEqual([
      ["slow", []],
      ["fast", [{ kind: "max-stay-exceeded", maxStayS: min(120) }]],
    ]);
  });

  it("ranks a resident-only Parking Candidate below every other", async () => {
    const fast = withConditions(candidate("fast", 41.41, 3), { ...allKnownAndFine, access: "residents" });
    const slow = withConditions(candidate("slow", 41.42, 3), allKnownAndFine);

    const recommendation = await recommend(roundTrip, [fast, slow], noZbes, fastAndSlow(fast, slow));

    expect(recommendation.options.map((o) => [o.candidate.id, o.parkingConflicts])).toEqual([
      ["slow", []],
      ["fast", [{ kind: "resident-only" }]],
    ]);
  });

  it("ranks a car park that is closed during part of the stay below every other", async () => {
    // Weekdays until 17:00, while the car stays until 18:30; the slow one stays open until 20:00.
    const fast = withConditions(candidate("fast", 41.41, 3), { ...allKnownAndFine, openingHours: "Mo-Fr 07:00-17:00" });
    const slow = withConditions(candidate("slow", 41.42, 3), { ...allKnownAndFine, openingHours: "Mo-Fr 07:00-20:00" });

    const recommendation = await recommend(roundTrip, [fast, slow], noZbes, fastAndSlow(fast, slow));

    expect(recommendation.options.map((o) => [o.candidate.id, o.parkingConflicts])).toEqual([
      ["slow", []],
      ["fast", [{ kind: "closed-during-stay", closedFrom: new Date("2026-12-01T17:00:00+01:00") }]],
    ]);
  });

  it("ranks a Parking Candidate whose conditions are unknown as if nothing conflicts, flagged unverified", async () => {
    const unknown = withConditions(candidate("unknown", 41.41, 3), {});
    const known = withConditions(candidate("known", 41.42, 3), allKnownAndFine);

    const recommendation = await recommend(roundTrip, [unknown, known], noZbes, fastAndSlow(unknown, known));

    expect(recommendation.options.map((o) => [o.candidate.id, o.parkingConflicts, o.remarks])).toEqual([
      ["unknown", [], [{ kind: "parking-conditions-unverified", unknown: ["max-stay", "access", "opening-hours"] }]],
      ["known", [], []],
    ]);
  });

  /** How the one Option at `fast` (by default a stay on Tuesday from 08:27 to 18:30) reads its Parking Conditions. */
  async function verdictOn(
    conditions: ParkingCandidate["conditions"],
    kind: ParkingCandidate["kind"] = "car-park",
    plannedTrip: TripRequest = roundTrip,
  ) {
    const fast = { ...withConditions(candidate("fast", 41.41, 3), conditions), kind };
    const slow = candidate("slow", 41.42, 3);
    const [option] = (await recommend(plannedTrip, [fast], noZbes, fastAndSlow(fast, slow, plannedTrip))).options;
    if (option?.parkingConflicts.length) return "conflict";
    const unverified = option?.remarks.find((r) => r.kind === "parking-conditions-unverified");
    return unverified ? `unknown ${unverified.unknown.join(", ")}` : "fine";
  }

  it.each([
    ["2 hours", "conflict"],
    ["1 hour", "conflict"],
    ["90 minutes", "conflict"],
    ["1.5 hours", "conflict"],
    ["45 min", "conflict"],
    ["12 hours", "fine"],
    ["24 hours", "fine"],
    ["1 day", "fine"],
    ["no", "fine"],
    ["unlimited", "fine"],
    // A bare number has no unit, and "0" is as likely "no limit" as a mistake.
    ["60", "unknown max-stay"],
    ["0", "unknown max-stay"],
    ["No es controla", "unknown max-stay"],
    ["2 Hours", "conflict"],
  ])("reads a maximum stay of %j as %s", async (maxStay, verdict) => {
    expect(await verdictOn({ ...allKnownAndFine, maxStay })).toBe(verdict);
  });

  it.each([
    // Only the regulated hours count: 08:27–10:00 is 1 h 33 min.
    ["no", "2 hours @ (Mo-Fr 08:00-10:00)", "fine"],
    ["no", "1 hour @ (Mo-Fr 08:00-10:00)", "conflict"],
    ["no", "1 hour @ (Sa,Su 08:00-20:00)", "fine"],
    // A break in the regulated hours doesn't start the count again: 1 h 3 min + 2 h.
    ["no", "2 hours @ (Mo-Fr 08:00-09:30,16:00-18:00)", "conflict"],
    [undefined, "2 hours @ (Mo-Fr 08:00-10:00)", "fine"],
    [undefined, "1 hour @ (Mo-Fr 08:00-10:00)", "conflict"],
    // Both limits are judged, each in its own hours.
    ["4 hours", "2 hours @ (Mo-Fr 08:00-10:00)", "conflict"],
    ["12 hours", "1 hour @ (Mo-Fr 08:00-10:00)", "conflict"],
    ["no", "2 hours @ (Jun-Sep 08:00-20:00)", "unknown max-stay"],
  ])("reads a maximum stay of %j, and %j at some hours, as %s", async (maxStay, maxStayConditional, verdict) => {
    expect(await verdictOn({ ...allKnownAndFine, maxStay, maxStayConditional })).toBe(verdict);
  });

  it("counts a maximum stay at some hours afresh each day", async () => {
    // Back from the Destination on Wednesday at 10:00, so the car stays from Tuesday 08:27 to Wednesday 10:30:
    // 3 h 33 min regulated on Tuesday and 2 h on Wednesday, each within 4 hours.
    const nextMorning = { ...trip, return: { getBackAt: new Date("2026-12-02T10:00:00+01:00") } };
    const conditions = { ...allKnownAndFine, maxStayConditional: "4 hours @ (Mo-Fr 08:00-10:00,18:00-20:00)" };

    expect(await verdictOn(conditions, "car-park", nextMorning)).toBe("fine");
  });

  it.each([
    ["residents", "conflict"],
    ["yes", "fine"],
    ["public", "fine"],
    ["permissive", "fine"],
    ["destination", "fine"],
    ["psv", "unknown access"],
    ["Residents", "conflict"],
  ])("reads access %j as %s", async (access, verdict) => {
    expect(await verdictOn({ ...allKnownAndFine, access })).toBe(verdict);
  });

  it.each([
    ["24/7", "fine"],
    ["Mo-Su 08:00-20:00", "fine"],
    ["08:00-20:00", "fine"],
    ["Mo-Fr 07:00-01:00; Sa 08:00-01:00; Su 09:00-01:00", "fine"],
    // With no holiday calendar, hours that differ on public holidays can't be relied on (ADR-0003).
    ["Mo-Fr 05:00-23:00; PH off", "unknown opening-hours"],
    ["Mo-Fr 07:00-17:00; PH off", "conflict"],
    ["Mo-Su 08:30-20:00", "conflict"],
    ["Mo-Fr 09:00-13:00,16:00-20:00", "conflict"],
    ["Sa,Su 08:00-20:00", "conflict"],
    ["Mo-We off; Th-Su 00:00-24:00", "conflict"],
    // A later rule replaces an earlier one on the days it names.
    ["24/7; Tu 00:00-12:00", "conflict"],
    // Monday's hours run past midnight into Tuesday, covering the arrival at 08:27 or not.
    ["Mo 12:00-09:00; Tu 09:00-20:00", "fine"],
    ["Mo 12:00-08:00; Tu 09:00-20:00", "conflict"],
    ["Jun-Sep: Mo-Su 10:00-20:00", "unknown opening-hours"],
    ["Mo-Su 20:00 07:00", "unknown opening-hours"],
  ])("reads opening hours %j as %s", async (openingHours, verdict) => {
    expect(await verdictOn({ ...allKnownAndFine, openingHours })).toBe(verdict);
  });

  describe("with no return", () => {
    // The car reaches `fast` at 08:27 and stays at least until the traveller reaches the Destination at 09:00.
    async function fastOnly(conditions: ParkingCandidate["conditions"]) {
      const fast = withConditions(candidate("fast", 41.41, 3), conditions);
      const slow = candidate("slow", 41.42, 3);
      const [option] = (await recommend(trip, [fast], noZbes, fastAndSlow(fast, slow, trip))).options;
      return option;
    }

    it("gives a Remark to leave the parking before the maximum stay runs out, rather than a conflict", async () => {
      const option = await fastOnly({ ...allKnownAndFine, maxStay: "2 hours" });

      expect(option?.parkingConflicts).toEqual([]);
      expect(option?.remarks).toEqual([
        { kind: "leave-parking-by", leaveBy: new Date("2026-12-01T10:27:00+01:00"), because: "max-stay" },
      ]);
    });

    it("gives a Remark to leave the parking before it closes", async () => {
      const option = await fastOnly({ ...allKnownAndFine, openingHours: "Mo-Fr 07:00-17:00" });

      expect(option?.parkingConflicts).toEqual([]);
      expect(option?.remarks).toEqual([
        { kind: "leave-parking-by", leaveBy: new Date("2026-12-01T17:00:00+01:00"), because: "closing" },
      ]);
    });

    it("names whichever runs out first, the maximum stay or the opening hours", async () => {
      const option = await fastOnly({ ...allKnownAndFine, maxStay: "12 hours", openingHours: "Mo-Fr 07:00-17:00" });

      expect(option?.remarks).toEqual([
        { kind: "leave-parking-by", leaveBy: new Date("2026-12-01T17:00:00+01:00"), because: "closing" },
      ]);
    });

    it("still finds a conflict when the car must stay longer than allowed just for the traveller to reach the Destination", async () => {
      // Closed until 08:30, and 15 minutes at most: the car arrives at 08:27 and stays until 09:00 at least.
      expect((await fastOnly({ ...allKnownAndFine, openingHours: "Mo-Su 08:30-20:00" }))?.parkingConflicts).toEqual([
        { kind: "closed-during-stay", closedFrom: new Date("2026-12-01T08:27:00+01:00") },
      ]);
      expect((await fastOnly({ ...allKnownAndFine, maxStay: "15 minutes" }))?.parkingConflicts).toEqual([
        { kind: "max-stay-exceeded", maxStayS: min(15) },
      ]);
    });

    it("needs no Remark when neither the maximum stay nor the opening hours run out", async () => {
      expect((await fastOnly(allKnownAndFine))?.remarks).toEqual([]);
    });
  });

  it("takes as long to find a space as the candidate's kind suggests, unless one is set", async () => {
    const kinds = ["car-park", "park-and-ride", "street"] as const;
    const unset = kinds.map((kind, i) => {
      const { timeToFindSpaceS: _, ...rest } = candidate(kind, 41.41 + i / 100, 0);
      return { ...rest, kind };
    });
    const set = { ...candidate("set", 41.44, 7), kind: "street" as const };
    const all = [...unset, set];
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(20)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
    });

    const recommendation = await recommend(trip, all, noZbes, engine);

    expect(Object.fromEntries(recommendation.options.map((o) => [o.candidate.id, o.timeToFindSpaceS / 60]))).toEqual({
      "car-park": 3,
      "park-and-ride": 3,
      street: 10,
      set: 7,
    });
  });

  it("knows that street parking never closes, though no opening hours are given", async () => {
    expect(await verdictOn({ maxStay: "no", access: "yes" }, "street")).toBe("fine");
    expect(await verdictOn({ maxStay: "no", access: "yes" }, "car-park")).toBe("unknown opening-hours");
  });
});

describe("recommend: Metropolitan Fare Area", () => {
  // The area: a square holding the Parking Candidates (lng 2.0, lat 41.41 to 41.47) and the stops near them.
  const metropolitanFareArea = squareZbe("fare", { lat: 41.38, lng: 1.95, side: 0.12 }).perimeter;
  const datasets = { zbes: [], metropolitanFareArea };
  const fareTrip = { ...trip, metropolitanFareOnly: true };
  const insideStop = (n: number): LatLng => ({ lat: 41.39 + n * 0.01, lng: 2.02 });
  const outsideStop: LatLng = { lat: 41.6, lng: 2.3 };
  const hhmm = (time: string) => new Date(`2026-12-01T${time}:00+01:00`);

  /** An itinerary of rides, each from one stop to the next of `stops`, leaving and arriving at the given times. */
  function itinerary(departAt: string, arriveAt: string, ...stops: LatLng[]): TransitItinerary {
    const legs = stops.slice(1).map((to, i) => ({
      mode: "rail" as const,
      line: `R${i + 1}`,
      headsign: null,
      color: null,
      agency: null,
      stopsBetween: 2,
      fromName: `Stop ${i}`,
      toName: `Stop ${i + 1}`,
      from: stops[i]!,
      to,
      departAt: hhmm(departAt),
      arriveAt: hhmm(arriveAt),
      path: [stops[i]!, to],
    }));
    return { departAt: hhmm(departAt), arriveAt: hhmm(arriveAt), transfers: Math.max(legs.length - 1, 0), legs };
  }

  /** Candidates all 10 min from the Origin and 30 min by transit from the Destination, by the one-to-many durations. */
  function engineFor(all: ParkingCandidate[], itineraries: [ParkingCandidate, TransitItinerary[]][], extra = {}) {
    return fakeRoutingEngine({
      ...trip,
      driveFromOrigin: all.map((c) => [c.location, min(10)]),
      transitToDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
      itinerariesToDestination: itineraries.map(([c, its]) => [c.location, its]),
      ...extra,
    });
  }

  it("drops an Option whose every itinerary changes lines outside the area", async () => {
    const changesOutside = candidate("changes-outside", 41.41, 3);
    const changesInside = candidate("changes-inside", 41.42, 3);
    const engine = engineFor(
      [changesOutside, changesInside],
      [
        [changesOutside, [itinerary("08:30", "08:58", insideStop(1), outsideStop, insideStop(2))]],
        [changesInside, [itinerary("08:30", "08:58", insideStop(1), insideStop(3), insideStop(2))]],
      ],
    );

    const recommendation = await recommend(fareTrip, [changesOutside, changesInside], datasets, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["changes-inside"]);
  });

  it("times an Option by the itinerary that changes lines only inside the area, and keeps it", async () => {
    const c = candidate("c", 41.41, 3);
    // The quickest itinerary changes at a stop outside the area; the one to take leaves 10 min earlier.
    const quickest = itinerary("08:30", "08:58", insideStop(1), outsideStop, insideStop(2));
    const toTake = itinerary("08:20", "08:55", insideStop(1), insideStop(3), insideStop(2));
    const engine = engineFor([c], [[c, [quickest, toTake]]]);

    const [option] = (await recommend(fareTrip, [c], datasets, engine)).options;

    // Drive 10 + find a space 3 + transit 40 (08:20 to the 09:00 arrival).
    expect(option).toMatchObject({
      transitS: min(40),
      transfers: 1,
      doorToDoorS: min(53),
      leaveParkingAt: hhmm("08:20"),
      leaveOriginAt: hhmm("08:07"),
      itineraries: { there: toTake, back: null },
    });
  });

  it("with a return, needs a way back that changes lines only inside the area too, and times the Return Leg by it", async () => {
    const noWayBack = candidate("no-way-back", 41.41, 3);
    const both = candidate("both", 41.42, 3);
    const all = [noWayBack, both];
    const back = itinerary("18:05", "18:45", insideStop(2), insideStop(1));
    const engine = engineFor(
      all,
      all.map((c) => [c, [itinerary("08:30", "08:58", insideStop(1), insideStop(2))]]),
      {
        leaveDestinationAt: hhmm("18:00"),
        transitFromDestination: all.map((c) => [c.location, { durationS: min(30), transfers: 0 }]),
        driveToOrigin: all.map((c) => [c.location, min(10)]),
        itinerariesFromDestination: [
          [noWayBack.location, [itinerary("18:05", "18:30", insideStop(2), outsideStop, insideStop(1))]],
          [both.location, [back]],
        ],
      },
    );

    const recommendation = await recommend({ ...fareTrip, return: { getBackAt: hhmm("18:00") } }, all, datasets, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["both"]);
    // Back on transit from 18:00 to 18:45, then the 10 min drive.
    expect(recommendation.options[0]?.returnLeg).toMatchObject({
      transitS: min(45),
      driveFromParkingAt: hhmm("18:45"),
      arriveOriginAt: hhmm("18:55"),
    });
    expect(recommendation.options[0]?.itineraries).toEqual({ there: expect.anything(), back });
  });

  it("asks for itineraries only until it has the five best that pass", async () => {
    // Seven candidates in order of time; the second changes lines outside the area.
    const all = [1, 2, 3, 4, 5, 6, 7].map((n) => candidate(`c${n}`, 41.4 + n * 0.005, n));
    const engine = engineFor(
      all,
      all.map((c, i) => [
        c,
        [i === 1 ? itinerary("08:30", "08:58", insideStop(1), outsideStop) : itinerary("08:30", "08:58", insideStop(1), insideStop(2))],
      ]),
    );

    const recommendation = await recommend(fareTrip, all, datasets, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["c1", "c3", "c4", "c5", "c6"]);
    expect(all.map((c) => engine.itineraryCallsFor(c.location))).toEqual([1, 1, 1, 1, 1, 1, 0]);
  });

  it("checks the drive against the ZBEs again when the itinerary to take means leaving earlier", async () => {
    // A ZBE that bars the car until 08:00. The drive passes through it 5 min after leaving the Origin.
    const west = squareZbe("west", { lat: 41.52, lng: 1.8, side: 0.02 });
    const zbe: Zbe = { ...west, restrictionWindow: { ...west.restrictionWindow, end: "08:00" } };
    const c = candidate("c", 41.41, 3);
    const drive = trafficDrive(c.location, 10, [41.53, 1.81, 5]);
    // By the one-to-many time the car leaves at 08:17 and is in the ZBE at 08:22, after it ends; the
    // itinerary to take leaves the parking at 08:02, so the car would leave at 07:49 and be in it at 07:54.
    const engine = engineFor([c], [[c, [itinerary("08:02", "08:40", insideStop(1), insideStop(2))]]], {
      trafficDriveFromOrigin: [[c.location, drive]],
    });

    const recommendation = await recommend(fareTrip, [c], { ...datasets, zbes: [zbe] }, engine);

    expect(recommendation.options).toEqual([]);
  });
});

describe("recommend: Search Areas", () => {
  function searchArea(id: string, lat: number, lng = 2.0): SearchArea {
    return { id, name: `Streets near ${id}`, location: { lat, lng } };
  }

  it("suggests a Search Area that beats the best Option, with 5 min to find a space on its streets", async () => {
    const carPark = candidate("car-park", 41.41, 3);
    const area = searchArea("area", 41.45);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [carPark.location, min(20)],
        [area.location, min(15)],
      ],
      transitToDestination: [
        [carPark.location, { durationS: min(30), transfers: 0 }],
        [area.location, { durationS: min(20), transfers: 1 }],
      ],
    });

    const recommendation = await recommend(trip, [carPark], { zbes: [], searchAreas: [area] }, engine);

    expect(recommendation.options.map((o) => o.candidate.id)).toEqual(["car-park"]);
    expect(recommendation.searchAreas).toMatchObject([
      {
        candidate: { id: "area", name: "Streets near area", location: area.location },
        driveS: min(15),
        timeToFindSpaceS: min(5),
        transitS: min(20),
        transfers: 1,
        doorToDoorS: min(40),
        // Nothing is known of the streets, so there are no Parking Conditions to remark on.
        parkingConflicts: [],
        remarks: [],
      },
    ]);
  });

  it("leaves out a Search Area that doesn't beat the best Option", async () => {
    const carPark = candidate("car-park", 41.41, 3);
    const slower = searchArea("slower", 41.45);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [carPark.location, min(20)],
        [slower.location, min(20)],
      ],
      transitToDestination: [
        [carPark.location, { durationS: min(30), transfers: 0 }],
        // 20 + 5 + 29 = 54 min, against the car park's 20 + 3 + 30 = 53.
        [slower.location, { durationS: min(29), transfers: 0 }],
      ],
    });

    const recommendation = await recommend(trip, [carPark], { zbes: [], searchAreas: [slower] }, engine);

    expect(recommendation.searchAreas).toEqual([]);
  });

  it("suggests Search Areas when no Parking Candidate makes an Option, quickest first, at most three", async () => {
    const areas = [1, 2, 3, 4].map((n) => searchArea(`area-${n}`, 41.4 + n / 100));
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: areas.map((a, i) => [a.location, min(30 - i)]),
      transitToDestination: areas.map((a) => [a.location, { durationS: min(20), transfers: 0 }]),
    });

    const recommendation = await recommend(trip, [], { zbes: [], searchAreas: areas }, engine);

    expect(recommendation.options).toEqual([]);
    expect(recommendation.searchAreas.map((o) => o.candidate.id)).toEqual(["area-4", "area-3", "area-2"]);
  });

  it("with no Option, suggests only the Search Areas that beat the Baseline", async () => {
    const quicker = searchArea("quicker", 41.45);
    const slower = searchArea("slower", 41.46);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [quicker.location, min(15)],
        [slower.location, min(15)],
      ],
      transitToDestination: [
        // The Baseline: 60 min by transit from the Origin.
        [origin, { durationS: min(60), transfers: 1 }],
        // 15 + 5 + 30 = 50 min, and 15 + 5 + 45 = 65.
        [quicker.location, { durationS: min(30), transfers: 0 }],
        [slower.location, { durationS: min(45), transfers: 0 }],
      ],
    });

    const recommendation = await recommend(trip, [], { zbes: [], searchAreas: [quicker, slower] }, engine);

    expect(recommendation.searchAreas.map((o) => o.candidate.id)).toEqual(["quicker"]);
  });

  it("leaves out a Search Area whose drive would be inside a ZBE while it bars the car", async () => {
    // A ZBE across the drive's way, barring the car at 08:40, when it passes.
    const zbe = squareZbe("on-the-way", { lat: 41.5, lng: 1.95, side: 0.02 });
    const area = searchArea("through-the-zbe", 41.45);
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [[area.location, min(20)]],
      transitToDestination: [[area.location, { durationS: min(20), transfers: 0 }]],
      trafficDriveFromOrigin: [[area.location, trafficDrive(area.location, 20, [41.51, 1.96, 10])]],
    });

    const recommendation = await recommend(trip, [], { zbes: [zbe], searchAreas: [area] }, engine);

    expect(recommendation.searchAreas).toEqual([]);
  });

  it("with a return, compares a Search Area with the best Option on the round trip", async () => {
    const leaveDestinationAt = new Date("2026-12-01T13:00:00+01:00");
    const roundTrip = { ...trip, return: { getBackAt: leaveDestinationAt } };
    const carPark = candidate("car-park", 41.41, 3);
    const area = searchArea("area", 41.45);
    const engine = fakeRoutingEngine({
      ...trip,
      leaveDestinationAt,
      // There, the Search Area is quicker: 15 + 5 + 20 = 40 min against 20 + 3 + 30 = 53.
      driveFromOrigin: [
        [carPark.location, min(20)],
        [area.location, min(15)],
      ],
      transitToDestination: [
        [carPark.location, { durationS: min(30), transfers: 0 }],
        [area.location, { durationS: min(20), transfers: 0 }],
      ],
      // Back, it is far slower: 60 + 15 against 30 + 20, so 115 min in all against the car park's 103.
      transitFromDestination: [
        [carPark.location, { durationS: min(30), transfers: 0 }],
        [area.location, { durationS: min(60), transfers: 2 }],
      ],
      driveToOrigin: [
        [carPark.location, min(20)],
        [area.location, min(15)],
      ],
    });

    const recommendation = await recommend(roundTrip, [carPark], { zbes: [], searchAreas: [area] }, engine);

    expect(recommendation.options.map((o) => o.doorToDoorS / 60)).toEqual([103]);
    expect(recommendation.searchAreas).toEqual([]);
  });

  it("on a Trip limited to the Metropolitan Fare Area, leaves out a Search Area outside it", async () => {
    const metropolitanFareArea = squareZbe("fare", { lat: 41.38, lng: 1.95, side: 0.12 }).perimeter;
    const inside = searchArea("inside", 41.45);
    const outside = searchArea("outside", 41.55, 1.95);
    const stop: LatLng = { lat: 41.4, lng: 2.02 };
    const ride = (from: LatLng): TransitItinerary => ({
      departAt: new Date("2026-12-01T08:40:00+01:00"),
      arriveAt: arriveBy,
      transfers: 0,
      legs: [
        {
          mode: "rail",
          line: "R1",
          headsign: null,
          color: null,
          agency: null,
          stopsBetween: 2,
          fromName: "A",
          toName: "B",
          from,
          to: stop,
          departAt: new Date("2026-12-01T08:40:00+01:00"),
          arriveAt: arriveBy,
          path: [from, stop],
        },
      ],
    });
    const engine = fakeRoutingEngine({
      ...trip,
      driveFromOrigin: [
        [inside.location, min(15)],
        [outside.location, min(5)],
      ],
      transitToDestination: [
        [inside.location, { durationS: min(20), transfers: 0 }],
        [outside.location, { durationS: min(20), transfers: 0 }],
      ],
      itinerariesToDestination: [
        [inside.location, [ride(inside.location)]],
        [outside.location, [ride({ lat: 41.39, lng: 2.0 })]],
      ],
    });

    const recommendation = await recommend(
      { ...trip, metropolitanFareOnly: true },
      [],
      { zbes: [], metropolitanFareArea, searchAreas: [inside, outside] },
      engine,
    );

    expect(recommendation.searchAreas.map((o) => o.candidate.id)).toEqual(["inside"]);
  });
});

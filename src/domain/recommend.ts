import type { RoutingEngine, TrafficDrive, TransitDuration } from "../routing/RoutingEngine";
import { distanceM } from "./geo";
import { changesOnlyInside, earliestArriving, latestLeaving } from "./itineraries";
import { DEFAULT_TIME_TO_FIND_SPACE_S, judgeParking } from "./parking";
import type {
  Baseline,
  DirectDrive,
  LatLng,
  Option,
  OptionReturnLeg,
  ParkingCandidate,
  Recommendation,
  Remark,
  SearchArea,
  TripRequest,
} from "./types";
import {
  isDriveIllegal,
  isInsideAnyZbe,
  isInsideArea,
  nextRestriction,
  zbesDrivenThrough,
  type MultiPolygon,
  type Zbe,
} from "./zbe";

/** The published datasets the Recommendation reads. */
export interface Datasets {
  zbes: Zbe[];
  /** Needed only by a Trip limited to the Metropolitan Fare Area. */
  metropolitanFareArea?: MultiPolygon;
  /** None when absent: no Search Area is suggested. */
  searchAreas?: SearchArea[];
}

const MAX_OPTIONS = 5;

/** The Recommendation's tunable thresholds. */
export interface RecommendSettings {
  /**
   * The detour bound: a Parking Candidate (or Search Area) is routed only when Origin → candidate →
   * Destination is at most this many times Origin → Destination, all straight-line.
   */
  maxDetourRatio: number;
  /**
   * At most this many Parking Candidates are routed, those with the smallest detours, and as many Search
   * Areas. Transitous fair use allows 128 points per one-to-many call, and the Origin (in the transit
   * calls) or the Destination (in the free-flow drive from the Origin) rides along.
   */
  maxRoutedCandidates: number;
  /**
   * How many Parking Candidates, the best by free-flow door-to-door time, get a drive with traffic.
   * Only those can have their drive checked against the ZBEs, so the rest are never offered.
   */
  trafficPassSize: number;
  /** How long finding a space on a Search Area's unscouted streets is taken to last. */
  searchAreaTimeToFindSpaceS: number;
  /** How many Search Areas, the best by free-flow door-to-door time among those beating the best Option, get a drive with traffic. */
  searchAreaTrafficPassSize: number;
  /** At most this many Search Areas are suggested. */
  maxSearchAreas: number;
}

const DEFAULT_SETTINGS: RecommendSettings = {
  maxDetourRatio: 1.5,
  maxRoutedCandidates: 127,
  trafficPassSize: 20,
  searchAreaTimeToFindSpaceS: 5 * 60,
  searchAreaTrafficPassSize: 5,
  maxSearchAreas: 3,
};

export async function recommend(
  trip: TripRequest,
  allCandidates: ParkingCandidate[],
  datasets: Datasets,
  engine: RoutingEngine,
  settings: Partial<RecommendSettings> = {},
): Promise<Recommendation> {
  const {
    maxDetourRatio,
    maxRoutedCandidates,
    trafficPassSize,
    searchAreaTimeToFindSpaceS,
    searchAreaTrafficPassSize,
    maxSearchAreas,
  } = { ...DEFAULT_SETTINGS, ...settings };
  const directDistanceM = Math.max(distanceM(trip.origin, trip.destination), 1);
  const fareArea = trip.metropolitanFareOnly ? datasets.metropolitanFareArea : undefined;
  if (trip.metropolitanFareOnly && !fareArea) throw new Error("the Metropolitan Fare Area isn't loaded");
  /** The places worth routing: outside every ZBE (and inside the fare area when limited to it), smallest detours first. */
  const worthRouting = <T extends { location: LatLng }>(places: T[]): T[] =>
    places
      .map((place) => ({
        place,
        detour: (distanceM(trip.origin, place.location) + distanceM(place.location, trip.destination)) / directDistanceM,
      }))
      // Parking Candidates should already be outside every ZBE; this is the safety net for Curated ones.
      .filter(
        ({ place, detour }) =>
          detour <= maxDetourRatio &&
          !isInsideAnyZbe(place.location, datasets.zbes) &&
          (!fareArea || isInsideArea(place.location, fareArea)),
      )
      .sort((a, b) => a.detour - b.detour)
      .slice(0, maxRoutedCandidates)
      .map(({ place }) => place);
  const candidates = worthRouting(allCandidates).map(
    (candidate): RoutedCandidate => ({
      ...candidate,
      timeToFindSpaceS: candidate.timeToFindSpaceS ?? DEFAULT_TIME_TO_FIND_SPACE_S[candidate.kind],
    }),
  );
  const locations = candidates.map((c) => c.location);
  const leaveDestinationAt = returnStartsAt(trip);
  // The Origin rides along in the candidates' transit calls: that gives the Baseline for free.
  // And the Destination rides along in the free-flow drives, for Direct Drive.
  const [transitWithOrigin, driveWithDestination, returnTransitWithOrigin, returnDrive] = await Promise.all([
    engine.transitManyToOne([...locations, trip.origin], trip.destination, trip.arriveBy),
    engine.driveFreeFlowOneToMany(trip.origin, [...locations, trip.destination]),
    leaveDestinationAt && engine.transitOneToMany(trip.destination, [...locations, trip.origin], leaveDestinationAt),
    leaveDestinationAt && engine.driveFreeFlowManyToOne(locations, trip.origin),
  ]);
  const directDriveFreeFlowS = driveWithDestination[locations.length] ?? null;
  const baseline = baselineOf(
    trip,
    transitWithOrigin[locations.length] ?? null,
    leaveDestinationAt && { leaveDestinationAt, transit: returnTransitWithOrigin?.[locations.length] ?? null },
  );

  /**
   * First pass: free-flow drive times, for every routed candidate, best first. With a return, a candidate
   * must be reachable both ways.
   */
  const firstPassOf = (routed: RoutedCandidate[], durations: RoutedDurations): FirstPassEntry[] =>
    routed
      .flatMap((candidate, i): FirstPassEntry[] => {
        const transitThere = durations.transit[i];
        const driveThereS = durations.drive[i];
        if (transitThere == null || driveThereS == null) return [];
        const outboundS = driveThereS + candidate.timeToFindSpaceS + transitThere.durationS;
        if (!durations.returnTransit || !durations.returnDrive) {
          return [{ candidate, transitThere, outboundS, transitBack: null, scoreS: outboundS }];
        }
        const transitBack = durations.returnTransit[i];
        const driveBackS = durations.returnDrive[i];
        if (transitBack == null || driveBackS == null) return [];
        return [{ candidate, transitThere, outboundS, transitBack, scoreS: outboundS + transitBack.durationS + driveBackS }];
      })
      .sort((a, b) => a.scoreS - b.scoreS);

  const firstPass = firstPassOf(candidates, {
    transit: transitWithOrigin.slice(0, locations.length),
    drive: driveWithDestination.slice(0, locations.length),
    returnTransit: returnTransitWithOrigin && returnTransitWithOrigin.slice(0, locations.length),
    returnDrive,
  }).slice(0, trafficPassSize);

  const atArrival = trip.arriveBy.getTime();
  // Direct Drive's drives with traffic run alongside the traffic pass: there, departing when the free-flow
  // drive says to, and back, departing when the traveller leaves the Destination.
  const directDrives: Promise<[TrafficDrive | null, TrafficDrive | null]> =
    directDriveFreeFlowS == null
      ? Promise.resolve([null, null])
      : Promise.all([
          engine.driveWithTraffic(
            trip.origin,
            trip.destination,
            new Date(atArrival - (directDriveFreeFlowS + DIRECT_DRIVE_TIME_TO_FIND_SPACE_S) * 1000),
          ),
          leaveDestinationAt ? engine.driveWithTraffic(trip.destination, trip.origin, leaveDestinationAt) : null,
        ]);
  /**
   * Traffic pass: the drive from the Origin, departing when the free-flow drive says to, and the drive
   * back, departing when the return transit reaches the parking.
   */
  const trafficPassOf = (entries: FirstPassEntry[]) =>
    Promise.all(
      entries.map(async ({ candidate, transitThere, outboundS, transitBack }) => {
        const back =
          leaveDestinationAt && transitBack
            ? { transit: transitBack, departAt: new Date(leaveDestinationAt.getTime() + transitBack.durationS * 1000) }
            : null;
        const [driveThere, driveBack] = await Promise.all([
          engine.driveWithTraffic(trip.origin, candidate.location, new Date(atArrival - outboundS * 1000)),
          back && engine.driveWithTraffic(candidate.location, trip.origin, back.departAt),
        ]);
        return { candidate, transitThere, driveThere, back: back && { ...back, drive: driveBack } };
      }),
    );

  const label = trip.vehicleLabel ?? "none";
  const searchAreaIds = new Set((datasets.searchAreas ?? []).map((area) => area.id));
  /**
   * An Option from its drives with traffic and its transit there (and back, with a return), each timed
   * by the transit: null when a drive would then be inside a ZBE while it bars the car.
   */
  const optionOf = (
    candidate: RoutedCandidate,
    driveThere: TrafficDrive,
    transitThere: TransitDuration,
    back: { transit: TransitDuration; drive: TrafficDrive } | null,
    itineraries?: Option["itineraries"],
  ): Option | null => {
    const outboundS = driveThere.durationS + candidate.timeToFindSpaceS + transitThere.durationS;
    const leaveOriginAt = atArrival - outboundS * 1000;
    if (isDriveIllegal(timed(driveThere, leaveOriginAt), datasets.zbes, label)) return null;
    let returnLeg: OptionReturnLeg | null = null;
    if (back && leaveDestinationAt) {
      const driveFromParkingAt = leaveDestinationAt.getTime() + back.transit.durationS * 1000;
      if (isDriveIllegal(timed(back.drive, driveFromParkingAt), datasets.zbes, label)) return null;
      returnLeg = {
        transitS: back.transit.durationS,
        transfers: back.transit.transfers,
        driveS: back.drive.durationS,
        drivePath: pathOf(back.drive),
        driveFromParkingAt: new Date(driveFromParkingAt),
        arriveOriginAt: new Date(driveFromParkingAt + back.drive.durationS * 1000),
      };
    }
    const doorToDoorS = outboundS + (returnLeg ? returnLeg.transitS + returnLeg.driveS : 0);
    const arriveParkingAt = leaveOriginAt + driveThere.durationS * 1000;
    // With no return, the car stays at least until the traveller reaches the Destination.
    const driveAwayAt = returnLeg ? returnLeg.driveFromParkingAt.getTime() : atArrival;
    // Nothing is known of a Search Area's streets, so it has no Parking Conditions to judge.
    const parking = searchAreaIds.has(candidate.id)
      ? { conflicts: [], remarks: [] }
      : judgeParking(candidate, { from: arriveParkingAt, until: driveAwayAt, openEnded: !returnLeg });
    return {
      candidate,
      driveS: driveThere.durationS,
      drivePath: pathOf(driveThere),
      timeToFindSpaceS: candidate.timeToFindSpaceS,
      transitS: transitThere.durationS,
      transfers: transitThere.transfers,
      doorToDoorS,
      timeSavedS: timeSavedAgainst(baseline, doorToDoorS),
      leaveOriginAt: new Date(leaveOriginAt),
      leaveParkingAt: new Date(atArrival - transitThere.durationS * 1000),
      returnLeg,
      parkingConflicts: parking.conflicts,
      remarks: parking.remarks,
      ...(itineraries && { itineraries }),
    };
  };

  /** The legal Options of a traffic pass, ranked. */
  const rankedOf = (trafficPass: Awaited<ReturnType<typeof trafficPassOf>>): RankedOption[] => {
    const ranked: RankedOption[] = [];
    for (const { candidate, transitThere, driveThere, back } of trafficPass) {
      if (!driveThere || (back && !back.drive)) continue;
      const option = optionOf(candidate, driveThere, transitThere, back && { transit: back.transit, drive: back.drive! });
      if (option) ranked.push({ option, candidate, driveThere, driveBack: back?.drive ?? null });
    }
    return ranked.sort((x, y) => byRank(x.option, y.option));
  };

  /**
   * The best `count` of the ranked Options whose transit boards and alights every line inside the
   * Metropolitan Fare Area, there and back, each timed by the itineraries that do. Each check takes full
   * itineraries, so the Options are checked best first, only until no unchecked one could still make
   * the count.
   */
  async function changingOnlyInside(area: MultiPolygon, ranked: RankedOption[], count: number): Promise<Option[]> {
    const accept = changesOnlyInside(area);
    const check = async ({ option, candidate, driveThere, driveBack }: RankedOption): Promise<Option | null> => {
      const parking = candidate.location;
      const [allThere, allBack] = await Promise.all([
        engine.transitItinerariesArrivingBy(parking, trip.destination, trip.arriveBy),
        leaveDestinationAt && option.returnLeg
          ? engine.transitItinerariesLeavingAt(trip.destination, parking, leaveDestinationAt)
          : null,
      ]);
      const there = latestLeaving(allThere, accept);
      const back = allBack && earliestArriving(allBack, accept);
      if (!there || (allBack && !back)) return null;
      return optionOf(
        candidate,
        driveThere,
        { durationS: (atArrival - there.departAt.getTime()) / 1000, transfers: there.transfers },
        back && leaveDestinationAt && driveBack
          ? {
              transit: { durationS: (back.arriveAt.getTime() - leaveDestinationAt.getTime()) / 1000, transfers: back.transfers },
              drive: driveBack,
            }
          : null,
        { there, back },
      );
    };
    const kept: Option[] = [];
    // One Option at a time: Transitous turns away a burst of itinerary requests (HTTP 429).
    for (let i = 0; i < ranked.length; i++) {
      const option = await check(ranked[i]!);
      if (option) kept.push(option);
      kept.sort(byRank);
      // An itinerary that changes lines only inside the area is rarely quicker than the quickest of all,
      // so an unchecked Option ranked below the last one kept is taken not to beat it.
      const last = kept[count - 1];
      const firstUnchecked = ranked[i + 1]?.option;
      if (last && (!firstUnchecked || byRank(last, firstUnchecked) <= 0)) break;
    }
    return kept.slice(0, count);
  }

  const ranked = rankedOf(await trafficPassOf(firstPass));
  const options = fareArea
    ? await changingOnlyInside(fareArea, ranked, MAX_OPTIONS)
    : ranked.slice(0, MAX_OPTIONS).map((r) => r.option);

  /**
   * The Search Areas worth scouting: routed like Parking Candidates, with a space on their streets taking
   * a while to find, and suggested only when quicker door to door than `bestS`. Routed only once the
   * Options are known, so that the traffic pass skips any Search Area that can't beat them.
   */
  async function searchAreasBeating(bestS: number): Promise<Option[]> {
    const areas = worthRouting(datasets.searchAreas ?? []).map(
      (area): RoutedCandidate => ({
        ...area,
        kind: "street",
        conditions: {},
        timeToFindSpaceS: searchAreaTimeToFindSpaceS,
      }),
    );
    if (areas.length === 0) return [];
    const areaLocations = areas.map((a) => a.location);
    const [transit, drive, returnTransit, returnDrive] = await Promise.all([
      engine.transitManyToOne(areaLocations, trip.destination, trip.arriveBy),
      engine.driveFreeFlowOneToMany(trip.origin, areaLocations),
      leaveDestinationAt && engine.transitOneToMany(trip.destination, areaLocations, leaveDestinationAt),
      leaveDestinationAt && engine.driveFreeFlowManyToOne(areaLocations, trip.origin),
    ]);
    // A drive with traffic is rarely quicker than a free-flow one, so one that can't beat `bestS` free-flow won't with traffic.
    const firstPass = firstPassOf(areas, { transit, drive, returnTransit, returnDrive })
      .filter((entry) => entry.scoreS < bestS)
      .slice(0, searchAreaTrafficPassSize);
    const ranked = rankedOf(await trafficPassOf(firstPass));
    const checked = fareArea ? await changingOnlyInside(fareArea, ranked, maxSearchAreas) : ranked.map((r) => r.option);
    return checked.filter((option) => option.doorToDoorS < bestS).slice(0, maxSearchAreas);
  }

  const [searchAreas, [directDriveThere, directDriveBack]] = await Promise.all([
    // With no Option, a Search Area must at least beat the Baseline.
    searchAreasBeating(options[0]?.doorToDoorS ?? baselineDoorToDoorS(baseline)),
    directDrives,
  ]);
  const directDrive = directDriveOf(
    trip,
    directDriveThere,
    leaveDestinationAt && { departAt: leaveDestinationAt, drive: directDriveBack },
    datasets.zbes,
    baseline,
  );
  return { options, searchAreas, directDrive, baseline };
}

/** The one-to-many durations of the routed candidates, in their order; the return ones null when the Trip has no return. */
interface RoutedDurations {
  transit: (TransitDuration | null)[];
  drive: (number | null)[];
  returnTransit: (TransitDuration | null)[] | null;
  returnDrive: (number | null)[] | null;
}

const tierOf = (option: Option) => (option.parkingConflicts.length > 0 ? 1 : 0);

/** Two tiers: Options whose Parking Conditions conflict with the stay go below all the others. */
const byRank = (x: Option, y: Option) => tierOf(x) - tierOf(y) || x.doorToDoorS - y.doorToDoorS;

/** An Option ranked by its durations, with the drives it was timed by, for checking it against its itineraries. */
interface RankedOption {
  option: Option;
  candidate: RoutedCandidate;
  driveThere: TrafficDrive;
  driveBack: TrafficDrive | null;
}

/** Parking at the Destination is unknown, so Direct Drive takes as long to find a space as on the street. */
const DIRECT_DRIVE_TIME_TO_FIND_SPACE_S = DEFAULT_TIME_TO_FIND_SPACE_S.street;

/**
 * Direct Drive from its drives with traffic, there and (when the Trip has a return) back: null unless
 * every drive was routed and is legal.
 */
function directDriveOf(
  trip: TripRequest,
  driveThere: TrafficDrive | null,
  back: { departAt: Date; drive: TrafficDrive | null } | null,
  zbes: Zbe[],
  baseline: Baseline | null,
): DirectDrive | null {
  if (!driveThere) return null;
  const label = trip.vehicleLabel ?? "none";
  const outboundS = driveThere.durationS + DIRECT_DRIVE_TIME_TO_FIND_SPACE_S;
  const leaveOriginAt = trip.arriveBy.getTime() - outboundS * 1000;
  // Finding a space is driving too: around the Destination, until the arrive-by time.
  const there = [...timed(driveThere, leaveOriginAt), { ...trip.destination, at: trip.arriveBy.getTime() }];
  if (isDriveIllegal(there, zbes, label)) return null;
  if (back && (!back.drive || isDriveIllegal(timed(back.drive, back.departAt.getTime()), zbes, label))) return null;
  const returnLeg = back?.drive
    ? {
        driveS: back.drive.durationS,
        leaveDestinationAt: back.departAt,
        arriveOriginAt: new Date(back.departAt.getTime() + back.drive.durationS * 1000),
      }
    : null;
  const doorToDoorS = outboundS + (returnLeg?.driveS ?? 0);
  const remarks: Remark[] = [];
  if (!back) {
    // The way back is unknown, so it is taken to pass through the ZBEs the way there does.
    const drivenThrough = zbesDrivenThrough(there, zbes, label);
    const restriction = drivenThrough.length > 0 ? nextRestriction(drivenThrough, trip.arriveBy.getTime()) : null;
    if (restriction) {
      remarks.push({
        kind: "leave-outside-restriction",
        zbeNames: drivenThrough.map((zbe) => zbe.name),
        restrictedFrom: new Date(restriction.from),
        restrictedUntil: restriction.until == null ? null : new Date(restriction.until),
      });
    }
  }
  return {
    driveS: driveThere.durationS,
    timeToFindSpaceS: DIRECT_DRIVE_TIME_TO_FIND_SPACE_S,
    doorToDoorS,
    timeSavedS: timeSavedAgainst(baseline, doorToDoorS),
    leaveOriginAt: new Date(leaveOriginAt),
    returnLeg,
    remarks,
  };
}

/** Positive when faster than the Baseline, both ways when it has a return; null when there is no Baseline. */
function timeSavedAgainst(baseline: Baseline | null, doorToDoorS: number): number | null {
  return baseline ? baselineDoorToDoorS(baseline) - doorToDoorS : null;
}

/** The Baseline's door-to-door time, both ways when it has a return; anything beats no Baseline. */
function baselineDoorToDoorS(baseline: Baseline | null): number {
  return baseline ? baseline.transitS + (baseline.returnLeg?.transitS ?? 0) : Infinity;
}

/** A Parking Candidate being routed, with its time to find a space settled. */
type RoutedCandidate = ParkingCandidate & { timeToFindSpaceS: number };

/** A Parking Candidate's free-flow door-to-door time, both ways when the Trip has a Return Leg. */
interface FirstPassEntry {
  candidate: RoutedCandidate;
  transitThere: TransitDuration;
  outboundS: number;
  /** Null when the Trip has no Return Leg. */
  transitBack: TransitDuration | null;
  scoreS: number;
}

/** When the Return Leg leaves the Destination: null when the Trip has no return. */
export function returnStartsAt(trip: Pick<TripRequest, "arriveBy" | "return">): Date | null {
  const back = trip.return;
  if (!back) return null;
  return "getBackAt" in back ? back.getBackAt : new Date(trip.arriveBy.getTime() + back.stayForS * 1000);
}

/** A drive's road path, untimed. */
const pathOf = (drive: TrafficDrive) => drive.path.map(({ lat, lng }) => ({ lat, lng }));

/** A drive's path with the clock time the car passes each point, given when the drive departs. */
function timed(drive: TrafficDrive, departAtMs: number) {
  return drive.path.map(({ lat, lng, atS }) => ({ lat, lng, at: departAtMs + atS * 1000 }));
}

/** The whole Trip by transit: null when transit can't make the Outbound Leg, or the Return Leg when there is one. */
function baselineOf(
  trip: TripRequest,
  outbound: TransitDuration | null,
  back: { leaveDestinationAt: Date; transit: TransitDuration | null } | null,
): Baseline | null {
  if (!outbound || (back && !back.transit)) return null;
  return {
    transitS: outbound.durationS,
    transfers: outbound.transfers,
    leaveOriginAt: new Date(trip.arriveBy.getTime() - outbound.durationS * 1000),
    returnLeg: back?.transit
      ? {
          transitS: back.transit.durationS,
          transfers: back.transit.transfers,
          arriveOriginAt: new Date(back.leaveDestinationAt.getTime() + back.transit.durationS * 1000),
        }
      : null,
  };
}

import { describe, expect, it } from "vitest";
import { googleMapsDrivingUrl, googleMapsSatelliteUrl, googleStreetViewUrl, wazeNavigationUrl } from "./mapLinks";

const parking = { lat: 41.45, lng: 2.05 };

describe("navigation links to the parking", () => {
  it("opens Google Maps driving directions to the parking, from wherever the phone is", () => {
    const url = new URL(googleMapsDrivingUrl(parking));

    expect(`${url.origin}${url.pathname}`).toBe("https://www.google.com/maps/dir/");
    expect(url.searchParams.get("api")).toBe("1");
    expect(url.searchParams.get("destination")).toBe("41.45,2.05");
    expect(url.searchParams.get("travelmode")).toBe("driving");
    // No origin: Google starts from the current location, as a sat-nav should.
    expect(url.searchParams.has("origin")).toBe(false);
  });

  it("opens Waze navigating to the parking", () => {
    // The format of Waze's deep links: https://developers.google.com/waze/deeplinks
    expect(wazeNavigationUrl(parking)).toBe("https://waze.com/ul?ll=41.45,2.05&navigate=yes");
  });
});

describe("scout links to a Search Area", () => {
  const stop = { lat: 41.38, lng: 2.04 };

  it("opens Google Maps' satellite view close in on the area", () => {
    const url = new URL(googleMapsSatelliteUrl(stop));

    // The format of Maps URLs: https://developers.google.com/maps/documentation/urls/get-started#map-action
    expect(`${url.origin}${url.pathname}`).toBe("https://www.google.com/maps/@");
    expect(url.searchParams.get("api")).toBe("1");
    expect(url.searchParams.get("map_action")).toBe("map");
    expect(url.searchParams.get("center")).toBe("41.38,2.04");
    expect(url.searchParams.get("basemap")).toBe("satellite");
    expect(Number(url.searchParams.get("zoom"))).toBeGreaterThanOrEqual(16);
  });

  it("opens Street View at the area", () => {
    const url = new URL(googleStreetViewUrl(stop));

    expect(`${url.origin}${url.pathname}`).toBe("https://www.google.com/maps/@");
    expect(url.searchParams.get("api")).toBe("1");
    expect(url.searchParams.get("map_action")).toBe("pano");
    expect(url.searchParams.get("viewpoint")).toBe("41.38,2.04");
  });
});

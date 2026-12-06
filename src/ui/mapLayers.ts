/**
 * The id of the base map's layer that the overlays (ZBEs, Parking Candidates, the fare area, the drawn
 * Option) go beneath: the first of the labels on top of the style, so the overlays lie above every road,
 * bridge and building and beneath the names. Not simply the first symbol layer: a style may draw symbols
 * among its roads (OpenFreeMap Liberty's one-way arrows sit beneath its bridges), and an overlay beneath
 * those would be hidden wherever a bridge or a building crosses it. Undefined puts the overlays on top.
 */
export function overlaySlot(layers: readonly { id: string; type: string }[]): string | undefined {
  let slot: string | undefined;
  for (const layer of [...layers].reverse()) {
    if (layer.type !== "symbol") break;
    slot = layer.id;
  }
  return slot;
}

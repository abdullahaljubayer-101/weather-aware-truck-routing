/** A checkpoint or rest stop under the pointer (or keyboard focus), in the table or on the map. */
export interface HoverTarget {
  routeId: string
  kind: 'checkpoint' | 'stop'
  /** A checkpoint's index, or the position of a rest stop in `route.stops`. */
  index: number
  /** Where the hover started: the other side highlights (and the table scrolls to a map hover). */
  from: 'map' | 'table'
}

export function isHovered(
  hover: HoverTarget | null,
  routeId: string,
  kind: HoverTarget['kind'],
  index: number,
): boolean {
  return hover !== null && hover.routeId === routeId && hover.kind === kind && hover.index === index
}

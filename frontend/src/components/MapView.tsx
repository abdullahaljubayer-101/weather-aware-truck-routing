import {
  AttributionControl,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type CanvasSource,
  type GeoJSONSource,
  type MapLayerMouseEvent,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// MapLibre finds its worker next to its own module file, which breaks once Vite bundles it.
// The worker is self-contained, so serving the file as an asset works in dev and in builds.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useRef, useState } from 'react'
import type { Checkpoint, PlanResponse, PlannedRoute, Stop } from '../api/types'
import { riskSegments } from '../lib/geometry'
import { heatRaster, paintHeat, type Corners, type HeatRaster } from '../lib/heatmap'
import type { HoverTarget } from '../lib/hover'
import { checkpointPopup, stopPopup } from '../lib/popup'
import { stopName } from '../lib/stops'
import { prefersReducedMotion } from '../lib/motion'
import { levelColorExpression } from '../lib/risk'

setWorkerUrl(workerUrl)

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron'
const US_CENTER: [number, number] = [-96.5, 38.5]

export interface CheckpointFocus {
  routeId: string
  /** A checkpoint's index, or the position of a rest stop in `route.stops`. */
  index: number
  kind?: 'checkpoint' | 'stop'
  nonce: number
}

interface Props {
  plan: PlanResponse | null
  selectedId: string | null
  onSelectRoute: (routeId: string) => void
  focus: CheckpointFocus | null
  /** Forecast hour shown by the heatmap, 0–48 after departure. */
  hour: number
  heatVisible: boolean
  /** Where the selected route's truck is at `hour`, or null. */
  truck: [number, number] | null
  /** The checkpoint or stop highlighted on both the map and the table. */
  hover?: HoverTarget | null
  onHover?: (target: HoverTarget | null) => void
}

type FC = GeoJSON.FeatureCollection
const empty: FC = { type: 'FeatureCollection', features: [] }

function buildData(plan: PlanResponse) {
  const segments: GeoJSON.Feature[] = []
  const lines: GeoJSON.Feature[] = []
  const points: GeoJSON.Feature[] = []
  const labels: GeoJSON.Feature[] = []
  for (const route of plan.routes) {
    const coords = route.geometry.coordinates
    for (const seg of riskSegments(coords, route.checkpoints, route.distance_mi)) {
      segments.push({
        type: 'Feature',
        properties: { route_id: route.id, level: seg.level },
        geometry: { type: 'LineString', coordinates: seg.coordinates },
      })
    }
    lines.push({ type: 'Feature', properties: { route_id: route.id }, geometry: route.geometry })
    for (const cp of route.checkpoints) {
      points.push({
        type: 'Feature',
        properties: { route_id: route.id, index: cp.index, level: cp.level },
        geometry: { type: 'Point', coordinates: [cp.lon, cp.lat] },
      })
    }
    // Label each route where it is furthest from the others, so the three labels do not overlap.
    const mid = coords[Math.floor(coords.length * (0.35 + 0.15 * plan.routes.indexOf(route)))]
    if (mid) {
      labels.push({
        type: 'Feature',
        properties: { route_id: route.id, label: route.label.replace('Route ', '') },
        geometry: { type: 'Point', coordinates: mid },
      })
    }
  }
  const fc = (features: GeoJSON.Feature[]): FC => ({ type: 'FeatureCollection', features })
  return { segments: fc(segments), lines: fc(lines), points: fc(points), labels: fc(labels) }
}

// Placeholder corners until a plan arrives (the canvas is empty then).
const NOWHERE: Corners = [
  [-1, 1],
  [1, 1],
  [1, -1],
  [-1, -1],
]

const NO_HOVER = ['==', ['get', 'route_id'], ''] as never

function addLayers(map: MapLibreMap, heatCanvas: HTMLCanvasElement) {
  for (const id of ['route-lines', 'route-segments', 'checkpoints', 'route-labels']) {
    map.addSource(id, { type: 'geojson', data: empty })
  }
  // The heatmap is one smooth image drawn on a canvas (lib/heatmap.ts). It sits under the
  // basemap's place labels so town names stay readable.
  map.addSource('heatmap', { type: 'canvas', canvas: heatCanvas, coordinates: NOWHERE, animate: false })
  const firstLabel = map.getStyle().layers.find((l) => l.type === 'symbol')?.id
  map.addLayer(
    {
      id: 'heatmap',
      type: 'raster',
      source: 'heatmap',
      paint: { 'raster-resampling': 'linear', 'raster-fade-duration': 0 },
    },
    firstLabel,
  )
  map.addLayer({
    id: 'route-casing',
    type: 'line',
    source: 'route-lines',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': 7 },
  })
  map.addLayer({
    id: 'route-segments',
    type: 'line',
    source: 'route-segments',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': levelColorExpression() as never, 'line-width': 4 },
  })
  // Wide invisible line: an easy click/tap target for choosing a route.
  map.addLayer({
    id: 'route-hit',
    type: 'line',
    source: 'route-lines',
    paint: { 'line-color': '#000000', 'line-opacity': 0, 'line-width': 18 },
  })
  map.addLayer({
    id: 'checkpoints',
    type: 'circle',
    source: 'checkpoints',
    paint: {
      'circle-color': levelColorExpression() as never,
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1.5,
      'circle-radius': 4,
    },
  })
  // A ring around the hovered checkpoint (the filter picks it; nothing matches by default).
  map.addLayer({
    id: 'checkpoint-hover',
    type: 'circle',
    source: 'checkpoints',
    filter: NO_HOVER,
    paint: {
      'circle-color': levelColorExpression() as never,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 6, 10, 11] as never,
      'circle-stroke-color': '#1e293b',
      'circle-stroke-width': 3,
    },
  })
  map.addLayer({
    id: 'route-labels',
    type: 'symbol',
    source: 'route-labels',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 13,
      'text-allow-overlap': true,
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#1e293b', 'text-halo-width': 6 },
  })
}

/** Restyle for the selected route: paint changes only, no data re-upload. */
function applySelection(map: MapLibreMap, selectedId: string) {
  const isSel = ['==', ['get', 'route_id'], selectedId]
  const pick = (yes: unknown, no: unknown) => ['case', isSel, yes, no]
  // Sizes grow with zoom so dense checkpoints (every 10 mi) never hide the line at country scale.
  const byZoom = (z4: [number, number], z10: [number, number]) =>
    ['interpolate', ['linear'], ['zoom'], 4, pick(...z4), 10, pick(...z10)] as never
  map.setPaintProperty('route-casing', 'line-width', byZoom([7, 4], [12, 7]))
  map.setPaintProperty('route-casing', 'line-color', pick('#1e293b', '#ffffff') as never)
  map.setPaintProperty('route-segments', 'line-width', byZoom([4, 2.5], [8, 4]))
  map.setPaintProperty('route-segments', 'line-opacity', pick(1, 0.55) as never)
  map.setPaintProperty('checkpoints', 'circle-radius', byZoom([2.5, 1.5], [7, 4]))
  map.setPaintProperty('checkpoints', 'circle-stroke-width', byZoom([0.75, 0.5], [2, 1.5]))
  map.setPaintProperty('checkpoints', 'circle-opacity', pick(1, 0.6) as never)
  map.setPaintProperty('checkpoints', 'circle-stroke-opacity', pick(1, 0.6) as never)
  map.setPaintProperty('route-labels', 'text-halo-color', pick('#1e293b', '#94a3b8') as never)
  // Draw the selected route on top.
  map.setLayoutProperty('route-casing', 'line-sort-key', pick(1, 0) as never)
  map.setLayoutProperty('route-segments', 'line-sort-key', pick(1, 0) as never)
  map.setLayoutProperty('checkpoints', 'circle-sort-key', pick(1, 0) as never)
}

/**
 * Paint the heatmap for `hour` and hand the canvas to the map. A canvas source with
 * `animate: false` uploads its pixels only while "playing", so play for one frame, then pause.
 */
function drawHeat(
  map: MapLibreMap,
  canvas: HTMLCanvasElement,
  raster: HeatRaster | null,
  plan: PlanResponse | null,
  hour: number,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  if (raster && plan) {
    const image = ctx.createImageData(raster.width, raster.height)
    paintHeat(raster, plan.heatmap, Math.min(hour, plan.heatmap.hours - 1), image.data)
    ctx.putImageData(image, 0, 0)
  } else {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
  }
  const source = map.getSource('heatmap') as CanvasSource
  source.play()
  map.once('render', () => source.pause())
}

function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas')
    return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'))
  } catch {
    return false
  }
}

export default function MapView({
  plan,
  selectedId,
  onSelectRoute,
  focus,
  hour,
  heatVisible,
  truck,
  hover = null,
  onHover,
}: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const popupRef = useRef<Popup | null>(null)
  const markersRef = useRef<Marker[]>([])
  const truckRef = useRef<Marker | null>(null)
  const stopMarkersRef = useRef<Marker[]>([])
  const heatCanvas = useRef<HTMLCanvasElement | null>(null)
  const heatRef = useRef<HeatRaster | null>(null)
  const planRef = useRef(plan)
  const hourRef = useRef(hour)
  const onSelectRef = useRef(onSelectRoute)
  const onHoverRef = useRef(onHover)
  const [ready, setReady] = useState(false)
  const [mapError] = useState(() =>
    webglAvailable() ? null : 'The map cannot be shown: this browser has WebGL turned off or unsupported.',
  )

  // Map event handlers are bound once; they read the latest props through these refs.
  useEffect(() => {
    planRef.current = plan
    onSelectRef.current = onSelectRoute
    onHoverRef.current = onHover
  })

  function showPopup(map: MapLibreMap, route: PlannedRoute, cp: Checkpoint) {
    popupRef.current?.remove()
    popupRef.current = new Popup({ maxWidth: '300px', focusAfterOpen: false })
      .setLngLat([cp.lon, cp.lat])
      .setDOMContent(
        checkpointPopup(route, cp, planRef.current?.load_weight_lb ?? 0, planRef.current?.timezone ?? 'UTC'),
      )
      .addTo(map)
  }

  function showStopPopup(map: MapLibreMap, route: PlannedRoute, stop: Stop) {
    popupRef.current?.remove()
    popupRef.current = new Popup({ maxWidth: '300px', focusAfterOpen: false })
      .setLngLat([stop.lon, stop.lat])
      .setDOMContent(stopPopup(route, stop, planRef.current?.timezone ?? 'UTC'))
      .addTo(map)
  }

  // Create the map once.
  useEffect(() => {
    if (!container.current || mapError) return
    const map = new MapLibreMap({
      container: container.current,
      style: STYLE_URL,
      center: US_CENTER,
      zoom: 3.4,
      attributionControl: false,
    })
    mapRef.current = map
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    map.addControl(
      new AttributionControl({
        compact: true,
        customAttribution: 'Routing: FOSSGIS Valhalla / OSRM · Weather: Open-Meteo.com',
      }),
    )
    heatCanvas.current ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 })
    map.on('load', () => {
      addLayers(map, heatCanvas.current!)
      setReady(true)
      // When the map is short (phone and tablet layout, where it sits above the form) or narrow,
      // start with the attribution folded into its (i) button so it does not cover the route;
      // the page footer carries the same credits in full.
      const stacked = !window.matchMedia('(min-width: 861px)').matches
      if (stacked || map.getContainer().clientWidth < 600) {
        map
          .getContainer()
          .querySelector('.maplibregl-ctrl-attrib')
          ?.classList.remove('maplibregl-compact-show')
      }
    })
    map.on('click', 'checkpoints', (e: MapLayerMouseEvent) => {
      const f = e.features?.[0]
      const route = planRef.current?.routes.find((r) => r.id === f?.properties.route_id)
      const cp = route?.checkpoints.find((c) => c.index === f?.properties.index)
      if (route && cp) {
        onSelectRef.current(route.id)
        showPopup(map, route, cp)
      }
    })
    map.on('click', 'route-hit', (e: MapLayerMouseEvent) => {
      if (map.queryRenderedFeatures(e.point, { layers: ['checkpoints'] }).length) return
      const id = e.features?.[0]?.properties.route_id
      if (typeof id === 'string') onSelectRef.current(id)
    })
    map.on('mousemove', 'checkpoints', (e: MapLayerMouseEvent) => {
      const p = e.features?.[0]?.properties
      if (typeof p?.route_id === 'string' && typeof p.index === 'number') {
        onHoverRef.current?.({ routeId: p.route_id, kind: 'checkpoint', index: p.index, from: 'map' })
      }
    })
    map.on('mouseleave', 'checkpoints', () => onHoverRef.current?.(null))
    for (const layer of ['checkpoints', 'route-hit']) {
      map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'))
      map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''))
    }
    map.on('error', (e) => console.warn('Map error:', e.error?.message))
    return () => {
      map.remove()
      mapRef.current = null
    }
  }, [mapError])

  // New plan: upload data once, fit the view.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    popupRef.current?.remove()
    for (const m of markersRef.current) m.remove()
    markersRef.current = []
    const data = plan ? buildData(plan) : { segments: empty, lines: empty, points: empty, labels: empty }
    ;(map.getSource('route-lines') as GeoJSONSource).setData(data.lines)
    ;(map.getSource('route-segments') as GeoJSONSource).setData(data.segments)
    ;(map.getSource('checkpoints') as GeoJSONSource).setData(data.points)
    ;(map.getSource('route-labels') as GeoJSONSource).setData(data.labels)
    const raster = plan ? heatRaster(plan.heatmap) : null
    heatRef.current = raster
    const canvas = heatCanvas.current!
    canvas.width = raster?.width ?? 1
    canvas.height = raster?.height ?? 1
    ;(map.getSource('heatmap') as CanvasSource).setCoordinates(raster?.corners ?? NOWHERE)
    drawHeat(map, canvas, raster, plan, hourRef.current)
    if (!plan) return
    const first = plan.routes[0]!.geometry.coordinates
    const start = first[0]!
    const end = first[first.length - 1]!
    markersRef.current = [
      new Marker({ color: '#0f766e' }).setLngLat(start).addTo(map),
      new Marker({ color: '#1e293b' }).setLngLat(end).addTo(map),
    ]
    const bounds = new LngLatBounds(start, start)
    for (const r of plan.routes) for (const c of r.geometry.coordinates) bounds.extend(c)
    // Side-by-side layout (same breakpoint as the CSS): the forecast panel floats over the top of
    // the map, so keep the routes clear of it. Stacked layout: the panel sits below the map.
    const floatingPanel = window.matchMedia('(min-width: 861px)').matches
    const padding = floatingPanel ? { top: 190, bottom: 50, left: 60, right: 70 } : 30
    map.fitBounds(bounds, { padding, duration: prefersReducedMotion() ? 0 : 600 })
  }, [plan, ready])

  useEffect(() => {
    const map = mapRef.current
    if (map && ready && selectedId) applySelection(map, selectedId)
  }, [selectedId, ready, plan])

  // Rest stops of the selected route, as small buttons on the map (a few at most, so DOM markers).
  useEffect(() => {
    const map = mapRef.current
    for (const m of stopMarkersRef.current) m.remove()
    stopMarkersRef.current = []
    if (!map || !ready || !plan || !selectedId) return
    const route = plan.routes.find((r) => r.id === selectedId)
    if (!route) return
    stopMarkersRef.current = route.stops.map((stop, i) => {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = `stop-marker ${stop.kind}`
      el.textContent = stop.kind === 'rest' ? '10h' : '30m'
      el.setAttribute('aria-label', `${route.label}: ${stopName(stop)} at mile ${Math.round(stop.mile)}`)
      el.title = `${stopName(stop)} at mile ${Math.round(stop.mile)}`
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        showStopPopup(map, route, stop)
      })
      const target: HoverTarget = { routeId: route.id, kind: 'stop', index: i, from: 'map' }
      el.addEventListener('mouseenter', () => onHoverRef.current?.(target))
      el.addEventListener('mouseleave', () => onHoverRef.current?.(null))
      return new Marker({ element: el }).setLngLat([stop.lon, stop.lat]).addTo(map)
    })
  }, [plan, selectedId, ready])

  // Hover: ring the checkpoint on the map, or lift the rest-stop marker.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    map.setFilter(
      'checkpoint-hover',
      hover?.kind === 'checkpoint'
        ? ([
            'all',
            ['==', ['get', 'route_id'], hover.routeId],
            ['==', ['get', 'index'], hover.index],
          ] as never)
        : NO_HOVER,
    )
    stopMarkersRef.current.forEach((m, i) =>
      m
        .getElement()
        .classList.toggle(
          'hovered',
          hover?.kind === 'stop' && hover.routeId === selectedId && hover.index === i,
        ),
    )
  }, [hover, ready, selectedId, plan])

  // Slider: repaint the heatmap image for the new hour (a few ms; the layout is reused).
  useEffect(() => {
    hourRef.current = hour
    const map = mapRef.current
    if (!map || !ready) return
    drawHeat(map, heatCanvas.current!, heatRef.current, planRef.current, hour)
  }, [hour, ready])

  useEffect(() => {
    const map = mapRef.current
    if (map && ready) map.setLayoutProperty('heatmap', 'visibility', heatVisible ? 'visible' : 'none')
  }, [heatVisible, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    if (!truck) {
      truckRef.current?.remove()
      truckRef.current = null
      return
    }
    if (!truckRef.current) {
      const el = document.createElement('div')
      el.className = 'truck-marker'
      el.title = 'Truck position at the selected hour'
      truckRef.current = new Marker({ element: el }).setLngLat(truck).addTo(map)
    } else {
      truckRef.current.setLngLat(truck)
    }
  }, [truck, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || !focus || !plan) return
    const route = plan.routes.find((r) => r.id === focus.routeId)
    const stop = focus.kind === 'stop' ? route?.stops[focus.index] : undefined
    const cp = focus.kind === 'stop' ? undefined : route?.checkpoints.find((c) => c.index === focus.index)
    const at = stop ?? cp
    if (!route || !at) return
    // Stacked (phone) layout: the map is above the list, so bring it back into view.
    if (map.getContainer().getBoundingClientRect().bottom < 80) {
      map
        .getContainer()
        .scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' })
    }
    const target = { center: [at.lon, at.lat] as [number, number], zoom: Math.max(map.getZoom(), 8) }
    if (prefersReducedMotion()) map.jumpTo(target)
    else map.flyTo({ ...target, duration: 700 })
    if (stop) showStopPopup(map, route, stop)
    else if (cp) showPopup(map, route, cp)
  }, [focus, ready, plan])

  return (
    <div className="map-wrap">
      <div ref={container} className="map" role="region" aria-label="Map of routes and weather checkpoints" />
      {mapError && <p className="map-error">{mapError}</p>}
    </div>
  )
}

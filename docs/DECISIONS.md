# Decisions and assumptions

Every choice the brief leaves open is written down here with the reason for it.
Status: **D** = decided by the owner, **A** = my assumption (open to review).
Written from 15 Dec 2026; all API facts were checked with real calls or the provider's own page on the date given.
Numbers are stable (the code refers to them), so a later change gets a new row that points back.

## Summary

- **Risk** follows the brief's table exactly; a value on a shared edge goes to the higher class, except where the table says `>` (2.1–2.5). Wind is sustained wind; rain excludes snow (2.7–2.9). Missing forecast is **Unknown**, never Low (2.11).
- **Checkpoints** every 10, 25 or 50 miles (user's choice), plus start and destination; each mile of road belongs to its nearest checkpoint (3.1–3.3).
- **ETAs** come from the router's own times along the route, and **US hours-of-service stops** (30 min after 8 h, 10 h off after 11 h) push them back, so each checkpoint is checked for the hour the truck really gets there. On by default, with a switch (3.4, 3.5).
- **Weather** is Open-Meteo's hourly forecast for that hour, read correctly for "sum of the previous hour" values (4.3). Past the forecast horizon the miles show Unknown (4.5, 4.8).
- **Routes:** Valhalla truck routing with OSRM as the fallback, always 3 routes where 3 sensible ones exist, Route A the fastest (5.1–5.10).
- **Pick:** fewest No Travel miles, then Severe, then High, then average risk, then time; the reason names the rule that decided it, and a table shows every rule (6.1–6.5, 17.9).
- **Heatmap:** the risk level at every whole hour for 48 h over the route corridor, sent once and repainted in the browser as a smooth image; no network call per slider move (7.1–7.3, 13.1–13.4).
- **Stack and hosting:** Django + DRF and Vite + React + MapLibre, one Vercel project in Frankfurt next to the free providers; no API keys needed (8.1–8.5, 15.1–15.7).
- **Corner cases:** bad input, no road, ferries, short trips, one route, services down or rate-limited, double-clicks, time zones (17.1–17.8).
- **Polish:** a welcome card with one-click examples, hover links between table and map, loading shapes, a shareable link, a backup place search, phones and keyboard use (17.10–17.18).

## 1. What we are building (restated)

A driver enters origin, destination, departure date/time and load weight.
The backend gets 3 truck route options, puts weather checkpoints along each route at the chosen spacing,
works out when the truck reaches each checkpoint, reads the forecast for that place at that hour,
classifies the risk with the brief's table and load rules, and ranks the routes
(fewest Severe miles, then fewest High miles, then lowest average risk, then shortest time).
The frontend shows the 3 routes, coloured checkpoints with ETA and conditions, a summary per route,
the recommended route with the reason, and a weather heatmap along the corridor with a 0–48 h slider.

## 2. Risk rules

| # | Decision | Status | Reason |
|---|---|---|---|
| 2.1 | **Edges:** every class includes its lower bound and excludes its upper bound: `[lower, upper)`. A value exactly on a shared edge goes to the **higher** class (0.25 in/hr rain is High, 35 mph is High). | A | Matches the table's own `<25`, `<0.10`, `<0.5` for Low and `≥55` for wind No Travel, and errs on the safe side. |
| 2.2 | **Exception where the table says `>`:** rain No Travel is `> 1.00` and snow No Travel is `> 3.0`, so exactly 1.00 in/hr rain and 3.0 in/hr snow stay **Severe**. | A | The table uses a strict `>` there and `≥` for wind, so I follow the symbol as written. |
| 2.3 | Wind classes: Low `< 25`, Moderate `[25, 35)`, High `[35, 45)`, Severe `[45, 55)`, No Travel `≥ 55` mph. "25–34" is read as covering 34.x too, so decimals never fall in a gap. | A | Forecast wind has decimals; integer ranges would leave gaps (34.5). |
| 2.4 | Rain: Low `< 0.10`, Moderate `[0.10, 0.25)`, High `[0.25, 0.50)`, Severe `[0.50, 1.00]`, No Travel `> 1.00` in/hr. Snow: Low `< 0.5`, Moderate `[0.5, 1.0)`, High `[1.0, 2.0)`, Severe `[2.0, 3.0]`, No Travel `> 3.0` in/hr. | A | Follows 2.1 and 2.2. |
| 2.5 | **Load rules** escalate only (they never lower a level). Wind band uses the same edges as 2.3. `45 ≤ wind < 55` and load `> 30,000 lb` → No Travel. `35 ≤ wind < 45` and load `> 40,000 lb` → Severe. Exactly 30,000 / 40,000 lb does **not** trigger (the brief says `>`). `≥ 55` mph is already No Travel from the table. | A | Brief wording; strict `>` on weight. |
| 2.6 | A checkpoint's level = the **worst** of wind, rain, snow and the load rule. The response also lists which factor(s) caused it. | D (brief to engineer) | |
| 2.7 | **Wind = sustained wind** (Open-Meteo `wind_speed_10m`). Gusts (`wind_gusts_10m`) are shown in the popup only. | **D** (owner, 15 Dec) | Standard meaning of "wind speed"; gusts would roughly double the severity. |
| 2.8 | **Rain = liquid rain** = Open-Meteo `rain + showers` (in/hr). Not `precipitation`, which also includes the water content of snow. | A | Snow has its own row; counting it twice would be wrong. |
| 2.9 | **Snow = snowfall depth** (Open-Meteo `snowfall`, cm/hr → in/hr). | A | The table's snow thresholds (0.5–3 in/hr) are snowfall-depth rates, not water equivalent. |
| 2.10 | Numeric scale: Low 0, Moderate 1, High 2, Severe 3, No Travel 4. | A | Simple ordinal scale, needed for "average risk". |
| 2.11 | Missing weather at a checkpoint (provider gap) → level **Unknown**, shown in grey, never silently treated as Low. The route summary counts Unknown miles and the UI warns. | A | Hiding missing data would be a safety bug. |

## 3. Checkpoints, miles and ETAs

| # | Decision | Status | Reason |
|---|---|---|---|
| 3.1 | **Spacing is picked by the user: 10, 25 or 50 miles** (default 25), applied to all 3 routes. The server rejects any other value. | **D** (owner, 15 Dec) | Owner's reading of the brief. Same spacing on every route keeps the comparison fair. |
| 3.2 | Checkpoints at mile 0 (origin), every N miles along the route geometry, plus the destination. | A | Origin and destination weather both matter. |
| 3.3 | **Miles per checkpoint:** each mile of road belongs to its **nearest** checkpoint along the route, so a checkpoint covers from halfway back to the previous one to halfway to the next one. Totals always add up to the route length. | A | Symmetric; the origin and the destination each get half a segment instead of one getting a full segment and the other none. |
| 3.4 | **ETA:** the routing API returns maneuvers, each with a drive time and a range of points on the route shape. Time is spread over each maneuver by distance, which gives a time-vs-distance curve; a checkpoint's ETA = departure + the time at its mile. | A | More accurate than spreading the whole trip's time evenly (city streets are slower than interstates). |
| 3.5 | **Rest breaks (US hours of service), on by default.** A single driver must take a 30-minute break after 8 hours of driving, may drive at most 11 hours per shift, then must be off duty 10 hours (FMCSA, 49 CFR 395.3). Each shift is therefore: drive 8 h → 30 min break → drive 3 h → 10 h rest. A stop is only added if more driving follows (no rest at the destination; a trip of exactly 8 h has no break). The driver starts rested; loading and other on-duty time are not modelled, so the 14-hour window (11.5 h here) and the 60/70-hour weekly limits never bind on these trips. Stops are placed exactly where the 8- or 11-hour mark falls on the route (a real driver would pick the nearest truck stop). Every ETA after a stop moves back by the stop's length, so weather is read for the hour the truck really gets there; door-to-door time (driving + stops) is used for the final "shortest time" tie-break. The API takes `rest_breaks` (default `true`) and returns each route's `stops` and `travel_time_s`; the form has a switch. **Default on** because federal law requires these stops for any single driver, so without them every ETA after hour 8 is too early and the weather is checked for the wrong hour. Trips under 8 hours of driving are unchanged, and team drivers (who keep the truck moving) can switch it off. | **D** (owner asked for the toggle, 16 Dec; default chosen by me) | Correct ETAs are the core of the brief; the old continuous-driving ETAs were the biggest logic gap in the self-review. |
| 3.6 | Truck speed: Valhalla `truck` costing with `top_speed = 105 km/h` (≈ 65 mph). | A | US trucks are usually governed at 62–68 mph; Valhalla's default produced car-like times. |
| 3.7 | Vehicle weight for routing: Valhalla's default truck (21.77 t) is used, not the load weight. | A | The brief's load weight is cargo only; turning it into gross weight would need a tare-weight guess. The load weight drives the risk rules only. |

## 4. Weather and time

| # | Decision | Status | Reason |
|---|---|---|---|
| 4.1 | Provider: **Open-Meteo forecast API** (hourly, no key, many coordinates in one GET; 200 points returned in 2.45 s). | A | Tested 15 Dec. |
| 4.2 | Request native units (km/h, mm, cm) and convert in our own tested code: km/h × 0.621371 → mph, mm ÷ 25.4 → in, cm ÷ 2.54 → in. | A | Conversions are explicit and unit-tested. Checked: the same point gave 0.28 cm and 0.11 in. |
| 4.3 | **Which hour applies:** rain/showers/snowfall are "sum of the preceding hour" (Open-Meteo docs), so for an ETA inside hour `[H, H+1)` we use the value stamped `H+1`. Wind is an instant value, so we use the nearest hour. | A | Matches how Open-Meteo defines each variable. |
| 4.4 | All times are handled in UTC on the server and sent as ISO 8601, rounded to whole seconds (e.g. `2026-12-17T07:16:00Z`). The UI shows them in the **origin's** time zone with its name (see 12.1). | A (updated 16 Dec) | Simple and unambiguous for the driver; ETAs are estimates, so fractions of a second are noise. |
| 4.5 | **Forecast horizon:** Open-Meteo gives up to 16 days. The departure time must be from 1 hour ago up to **7 days** ahead (the form enforces it, the server validates it). Any checkpoint ETA or heatmap hour beyond the data returned is marked Unknown (2.11) and listed in `warnings`. | A | 7 days keeps every trip (max ~3 days driving) plus the 48 h heatmap well inside the horizon while forecasts are still useful. |
| 4.6 | Points are snapped to a 0.02° grid (~2 km); points on the same cell are fetched once. Each cell's hours are cached in **whole UTC-day blocks** (key = cell + date) for 30 min, so the request always asks for whole days. Up to 100 points per request, 4 requests in parallel. | A | Below the resolution of the US forecast models; forecasts update hourly. Day blocks need far fewer cache keys than one per hour (106 points × 48 h = 5,088 vs 212). |
| 4.7 | Open-Meteo free tier is **non-commercial only**, 10,000 calls/day, 5,000/hour, 600/min. Its docs do not say how a multi-coordinate request is counted. I plan for the worst case (each coordinate = 1 call) and keep points low with caching and a capped heatmap grid. | A | Unverified detail; stated honestly in the README. |
| 4.8 | Hours past Open-Meteo's horizon (it rejects any `end_hour` after today + 15 days) are never requested; they read as Unknown. Missing gust or showers values do not make a checkpoint Unknown; missing wind, rain or snowfall do. | A | Found in testing: one hour past the horizon fails the whole request. |

## 5. Routing and geocoding

| # | Decision | Status | Reason |
|---|---|---|---|
| 5.1 | **Routing: Valhalla on the FOSSGIS public server** (`valhalla1.openstreetmap.de`), `truck` costing, `alternates: 2`. No key. | A | Only tested free option with truck routing and 3 routes on long trips. Results below. |
| 5.2 | Its terms: max **1 request/second**, a User-Agent naming the app, OSM attribution + "fixthemap" link, an operator contact email on the site, no availability guarantee. We throttle to 1 req/s, cache routes, and show the attribution. | A | Read on fossgis.de on 15 Dec. |
| 5.3 | **Fewer than 3 routes** (seen: New York → Boston gave 2): add via-point variants. Take the midpoint of the straight line, offset it sideways by ±15 % then ±25 % of the straight-line distance (capped at 150 mi), route origin → via (Valhalla `through` location, so no stop) → destination, and drop a candidate if **≥ 80 % of its length runs within 0.15 mi of a kept route** (duplicate) or if it is **more than 60 % slower than the fastest route** (not a sensible option). Variants are flagged `generated` and the UI labels them. If 3 still cannot be found, show what we have and say why in `warnings`. | A | Honest and always gives a real road route. |
| 5.4 | **Fallback if Valhalla is down:** OSRM public demo (`router.project-osrm.org`, gave 2 routes on long trips, car profile) plus 5.3 variants, with a visible "fallback provider" notice. | A | Keeps the demo alive; same 1 req/s and non-commercial terms. |
| 5.5 | Valhalla does not order routes by time (Chicago → Minneapolis returned 447 mi first and 412 mi second), so we never assume route 0 is the fastest. | A | Seen in testing. |
| 5.6 | **Geocoding: Photon** (`photon.komoot.io`), proxied and cached by Django, US results only, used for search-as-you-type suggestions (debounced, min 3 characters). The plan endpoint then takes coordinates. | A | Nominatim's policy forbids client-side autocomplete and caps at 1 req/s; Photon allows fair use and handled both cities and street addresses in tests. |
| 5.7 | US only (the brief is about US trucking; units are mph, inches and pounds). | A | |
| 5.8 | **Valhalla's public server refuses trips over 1,500 km straight-line** (error 154, found while testing on 15 Dec; about 930 mi). Those trips use the OSRM fallback (car profile) with a warning that drive times may be optimistic. | A | Real limit of the free server; a self-hosted Valhalla would remove it. |
| 5.9 | OSRM is asked for `polyline6` geometry, per-segment durations and **no turn-by-turn steps**: coast to coast this cut the answer from 3.8 MB / 20.7 s to 0.3 MB / 2.8 s. OSRM routes therefore have no main-road name. | A | Measured in step 2. |
| 5.10 | Routes are ordered by drive time: **Route A is always the fastest**. Each route also gets its main road (the named road it uses for the most miles, not already used to name another route), e.g. "via I 90 West". | A | Gives the driver a stable, readable name. |
| 5.11 | The 1 req/s throttle lives in the Django process, so production runs **one worker process** (with threads). Route results are cached for **6 h** by origin/destination (5 decimals ≈ 1 m); weather keeps its own 30 min cache, so risk is always fresh. | A | Keeps us inside FOSSGIS/OSRM terms without an external store; roads do not change within a day. |
| 5.12 | Place labels: name (or house number + street), then city, then state, e.g. "Springfield, Massachusetts". Results with the same label are shown once. | A | Short and readable in a dropdown. |

## 6. Recommendation

| # | Decision | Status | Reason |
|---|---|---|---|
| 6.1 | Ranking key, in order: **No Travel miles**, Severe miles, High miles, average risk, travel time. Lower is better at each step. | A (No Travel first: brief to engineer) | No Travel is worse than Severe and must never be hidden. |
| 6.2 | Average risk = **distance-weighted** mean of the 0–4 scale over the route's miles (Unknown miles excluded and reported). | A | "Severe miles" and "High miles" are distance-based, so the average should be too. |
| 6.3 | Ties: miles compared after rounding to 0.1 mi, average risk to 0.01, time to the minute, so float noise cannot pick the winner. | A | Deterministic results. |
| 6.4 | If **every** route has No Travel miles, we still rank them but the banner says "No route is safe at this departure time" instead of "Recommended". | A | Safety first, and honest. |
| 6.5 | The reason text names the first criterion that separated the winner from the **runner-up** (the 2nd-ranked route), with the numbers (e.g. "Fewest Severe miles: 0 mi vs 38 mi on Route B"). | A | Makes the choice explainable. |

## 7. Heatmap and slider

| # | Decision | Status | Reason |
|---|---|---|---|
| 7.1 | **Hour 0 = the departure time** (rounded down to the hour); the slider runs 0–48 h in 1 h steps. | **D** (owner, 15 Dec) | Shows conditions over the trip window. |
| 7.2 | The heatmap shows the **risk level** (0–4, `null` = no forecast) computed with the same rules and the entered load weight, at each whole hour from departure. Points: a square lattice over the routes, keeping points within **30 km (18.6 mi)** of any route; the spacing starts at √(corridor area / 300) (min 5 mi) and grows by 10 % until **≤ 300 points** remain. Live: Chicago→Minneapolis 194 points at 12.7 mi, Dallas→Denver 181 at 17.6 mi, LA→New York 211. | A | One consistent metric with the checkpoints; long trips get a coarser grid instead of more weather calls. |
| 7.3 | All 49 hours come back in the `/api/plan` response. The slider only repaints the heatmap image for the chosen hour in the browser (13.2), with **no network call per move**. | A | Required by the brief and the performance bar. |

## 8. Stack and hosting

| # | Decision | Status | Reason |
|---|---|---|---|
| 8.1 | Backend: **Python 3.12, Django 6.1.4** (latest on PyPI 15 Dec; needs Python ≥ 3.12), **DRF 3.18.3** (lists Django 6.1 support), httpx for HTTP, pytest + pytest-django, ruff (lint + format), mypy + django-stubs. No database models (Django's cache framework only). | A | Checked on PyPI. django-cors-headers 4.9.0 lists Django up to 6.0; it was tried on 6.1 and works (CORS tests pass), so it stays. |
| 8.2 | Frontend: **Vite 8 + React 19 + TypeScript 7** (strict), **MapLibre GL 6** (heatmap layer runs on the GPU) with the **OpenFreeMap** basemap (no key, no view limits), Vitest + Testing Library, **oxlint** + Prettier. | A | oxlint is what the official Vite template now ships; it runs ESLint-compatible rules (react, typescript) and works with TypeScript 7, which typescript-eslint does not target yet. |
| 8.3 | **Hosting: one Vercel project (Hobby plan) for both parts.** The React build is served as static files and Django runs as a Python function (Vercel's Django preset) in region **`fra1`** (Frankfurt, next to the FOSSGIS and Open-Meteo servers; Hobby allows one region) with `maxDuration` 60 s. `/api/*` is on the same address as the app, so production needs no CORS. | **D** (owner, 16 Dec) | Owner has Vercel + GitHub connected; no paid services. Effects of several function copies on the in-memory cache and the 1 req/s throttle are measured in step 10. |
| 8.4 | No API keys are needed for any provider above. `.env` still holds settings (allowed hosts, CORS origins, contact email). | A | |
| 8.5 | **Contact email** comes from the `CONTACT_EMAIL` env var (in `.env.example` too). It goes in the outgoing User-Agent (`weather-aware-truck-routing/<version> (+<email>)`) for Valhalla, OSRM, Photon and Open-Meteo, and in the site footer, as the FOSSGIS terms require. | **D** (owner, 16 Dec) | Provider terms. |
| 8.6 | No static files and no Django admin: the API only renders JSON (DRF browsable API off), so WhiteNoise/staticfiles were dropped. | A | Less to deploy and secure. |

## 9. API contract (first draft; the live shape, with rest stops and `decided_by`, is typed in `frontend/src/api/types.ts`)

`GET /api/health` → `{"status": "ok", "version": "0.1.0"}`

`GET /api/geocode?q=chicago` → `{"results": [{"label": "Chicago, Illinois, US", "lat": 41.88, "lon": -87.63}]}`

`POST /api/plan`
```json
{
  "origin":      {"label": "Chicago, IL", "lat": 41.8781, "lon": -87.6298},
  "destination": {"label": "Minneapolis, MN", "lat": 44.9778, "lon": -93.2650},
  "departure_time": "2026-12-16T14:00:00Z",
  "load_weight_lb": 38000,
  "checkpoint_spacing_mi": 25
}
```
Response `200`:
```json
{
  "departure_time": "2026-12-16T14:00:00Z",
  "recommendation": {"route_id": "r2", "safe_route_exists": true,
                     "reason": "Fewest Severe miles: 0 vs 38 on Route A", "ranking": ["r2", "r1", "r3"]},
  "routes": [{
    "id": "r1", "label": "Route A", "source": "valhalla",
    "distance_mi": 447.1, "duration_s": 26604, "arrival_time": "2026-12-16T21:23:24Z",
    "geometry": {"type": "LineString", "coordinates": [[-87.63, 41.88]]},
    "summary": {"miles_by_level": {"low": 300.0, "moderate": 80.0, "high": 29.1, "severe": 38.0, "no_travel": 0.0, "unknown": 0.0},
                "avg_risk": 0.66, "worst_level": "severe", "rank": 2},
    "checkpoints": [{
      "index": 0, "mile": 0.0, "covers_mi": [0.0, 12.5], "lat": 41.88, "lon": -87.63,
      "eta": "2026-12-16T14:00:00Z",
      "conditions": {"wind_mph": 12.3, "gust_mph": 21.0, "rain_in_hr": 0.0, "snow_in_hr": 0.2},
      "factor_levels": {"wind": "low", "rain": "low", "snow": "low", "load_rule": null},
      "level": "low", "causes": []
    }]
  }],
  "heatmap": {"start_time": "2026-12-16T14:00:00Z", "hours": 49,
              "points": [[-87.6, 41.9]], "levels": [[0, 0, 1]]},
  "warnings": [],
  "timing_ms": {"routing": 1700, "weather": 1300, "total": 3100},
  "attribution": ["© OpenStreetMap contributors", "Routing: Valhalla (FOSSGIS)", "Weather: Open-Meteo.com"]
}
```
Errors share one shape: `{"error": {"code": "...", "message": "...", "fields": {}}}`.
`400 validation_error`, `422 no_route` (no road route between the points), `502 upstream_error`, `503 upstream_unavailable`, `504 upstream_timeout`.

## 10. Tested API results (15 Dec 2026, from Bangladesh)

| Call | Result |
|---|---|
| Valhalla truck, Chicago → Minneapolis, `alternates: 2` | 3 routes: 415.3 / 411.5 / 447.7 mi, 1.87 s |
| Valhalla truck, Dallas → Denver | 3 routes: 888.5 / 808.2 / 851.8 mi, 2.00 s |
| Valhalla truck, Dallas → Fort Worth / LA → Las Vegas / Denver → Salt Lake City | 3 routes each, 0.9–2.0 s |
| Valhalla truck, New York → Boston | **2 routes** (needs 5.3), 1.60 s |
| OSRM demo, Chicago → Minneapolis and Dallas → Denver, `alternatives=3` | **2 routes** each, 1.8–2.2 s |
| Open-Meteo, 3 points, 4 days hourly | 200, 1.20 s, 96 hours per point |
| Open-Meteo, 200 points in one GET (URL 2,655 chars) | 200, 653 KB, 2.45 s |
| Photon "Dallas" / "350 5th Ave New York" | correct city / street address, 1.07 s |
| Nominatim "1600 Pennsylvania Ave" | correct, 1.20 s |
| OpenFreeMap positron style | 200, 0.21 s |

Not used, with reasons: **OpenRouteService** caps alternative routes at 100 km trip distance (hosted-API limits page), too short for trucking. **Mapbox** returns at most 2 alternatives (3 routes, no fallback headroom) and needs an account. **GraphHopper** free plan is non-commercial, 500 credits/day, and its page does not confirm truck or alternatives on free. **OSRM demo**: only 2 routes, car profile; kept as fallback only.

## 11. `/api/plan`

| # | Decision | Status | Reason |
|---|---|---|---|
| 11.1 | Validation: origin/destination inside the US box used by the geocoder; `departure_time` must be ISO 8601 **with a time zone** (naive times are rejected, never guessed) and within [now − 1 h, now + 7 days]; `load_weight_lb` 0–120,000 (0 = empty trailer; above the 80,000 lb legal gross to allow permitted heavy loads); `checkpoint_spacing_mi` must be the number 10, 25 or 50 (not a string). | A | Clear errors per field instead of surprising results. |
| 11.2 | One weather request set serves checkpoints and heatmap together (shared grid cells and batches). | A | Fewer external calls. |
| 11.3 | Route geometry sent to the browser is simplified (Ramer-Douglas-Peucker, 0.0002° ≈ 20 m): Chicago→Minneapolis 22,719 → 2,388 points. All maths uses the full geometry. Responses are gzipped (Dallas→Denver 153 KB → 31 KB). | A | Faster download and map drawing. |
| 11.4 | Timing is reported in the body (`timing_ms`: routing, weather, compute, total) and in a `Server-Timing` header (visible in browser dev tools). | D (owner review) | Required to show where time goes. |
| 11.5 | Cold-request time is dominated by network to the providers' servers in Germany (Valhalla answered in 2.3 s from Bangladesh while our parsing took 0.3 s). The backend runs in Vercel's **`fra1`** region (8.3), next to FOSSGIS and Open-Meteo, and is measured there (15.7). | D (owner, 16 Dec) | Biggest single latency win. |
| 11.6 | **No out-and-back spurs in generated routes** (owner review). `geo.revisited_miles` samples the line every 0.1 mi and counts samples that come back within 0.1 mi (catches the other carriageway too) of a point passed at least 1 mi earlier. A spur of length L scores about L − 0.5 mi; interchange loops score 0. Generated variants (Valhalla or OSRM) scoring over 0.2 mi are dropped. Live check on 6 trips: every kept route scores 0.0 (the LA→NYC OSRM route at 0.2 is provider-returned, a short road layout, not generated); rejected variants scored 0.8–21.2 mi, each one continuous stretch at its via point. If no variant survives, the trip shows 2 routes with the warning "Only 2 distinct route(s) exist that are not much slower than the fastest one and do not double back on themselves." (Seattle→Portland, LA→NYC). | A | A route that drives in and straight back is not a real alternative; showing 2 honest routes beats a fake third. |
| 11.7 | **Routing time budget.** The first truck-router request may take 15 s and the OSRM fallback 12 s; generated via variants may only start while less than 25 s have passed since routing began, each with the time that is left. If the budget runs out, the trip shows the routes found so far with the warning "The routing service is slow right now, so only N route(s) are shown…", and that short answer is not cached. Worst case ≈ 15 + 12 s routing + 20 s weather < 60 s. | A | Seen live on 16 Dec: the public Valhalla server took ~10–20 s per request and one plan took 68.6 s (routing 57.9 s), which would fail Vercel's 60 s limit. |

## 12. Frontend: form, map, routes

| # | Decision | Status | Reason |
|---|---|---|---|
| 12.1 | **Trip times are in the origin's local time** (owner review). When the origin is picked, its IANA zone comes from `GET /api/timezone` (Open-Meteo `timezone=auto`, cached 30 days per ~1 km; the example trips carry theirs). The departure field is labelled with it ("Departure (Central Time)"), suggests the next whole hour on that clock and is converted to UTC in the browser (DST-safe: in the repeated fall-back hour the first occurrence wins; a time skipped by spring-forward moves one hour later). The plan request sends `timezone`; the server checks it is a real zone and echoes it; every time on screen uses it ("Arrive Thu, 6:53 AM CST", "ETA (Central Time)", slider clock). If the lookup fails, the viewer's zone is used and the form says so. Submitting waits for a pending lookup. Checked: Phoenix (no DST), El Paso (Mountain), Gary IN (Central), Louisville (Eastern) all correct. A route that crosses into another zone still shows origin time, as labelled. | D (owner, 16 Dec) | A US reviewer and a driver think in trip-local time. An offline lookup package was considered; installing it was blocked here, and Open-Meteo already answers this. |
| 12.2 | Place search: combobox with 300 ms debounce, ≥ 3 characters, keyboard support (WAI-ARIA 1.2 list autocomplete); a place must be picked from the list. Example trips (Chicago → Minneapolis, Dallas → Denver) fill the form; a stormy third trip comes and goes with the real forecast (16.1, 16.2). | A | No free-text guessing of coordinates. |
| 12.3 | Map: MapLibre GL with OpenFreeMap "positron" (no key). Every route is drawn **coloured by risk** along its length (each stretch takes the level of the checkpoint that covers it, DECISIONS 3.3); the selected route has a dark outline and is drawn on top, the others are thinner and faded. Checkpoints are GPU circle layers coloured by level; click one for the popup (ETA, wind/gust, rain, snow, each with its level, the load rule when it applied, and which factor set the level). Clicking a route line or card selects it. Selection only changes paint properties (no data re-upload). Sizes scale with zoom so 10-mile checkpoints don't hide the line at country scale. | A | Grading weighs map clarity and smoothness. |
| 12.4 | Risk colours: Low #1f7a44 (darkened from #2f9e5b so white badge text passes WCAG AA, 5.35:1; every text pair checked ≥ 4.5:1), Moderate #e6c229, High #f07f22, Severe #d1281e, No Travel #5b0a3e, Unknown #9aa1ab, always with a text label (badges, bar tooltips, popup) so colour is never the only signal. | A | Accessibility. |
| 12.5 | Side panel: recommendation box (green when a safe route exists, pink "No safe route" otherwise) with the reason text; route cards in rank order with distance, time, arrival, a miles-by-risk bar, Severe/High miles, average risk and worst level; warnings; a checkpoint table for the selected route (mile links fly the map to that checkpoint); the plan's timing. | A | Everything the map shows is also readable without the map. |
| 12.6 | Phones (< 860 px; order refined in 17.17): map 48 % of the screen, panel below it; the map scrolls with the page, and choosing a checkpoint scrolls back to it. On small maps the attribution starts folded into its (i) button; the page footer carries the full credits. | A | A sticky map covered the form. |
| 12.7 | MapLibre is loaded lazily (own chunk, 307 KB gzip) so the form appears at once (main bundle 82 KB gzip, 17.18). Its web worker is served as a Vite asset (`setWorkerUrl`) because MapLibre 6 looks for the worker next to its own module file, which breaks once bundled. | A | Fast first paint; the map failed to load without the fix. |
| 12.8 | The footer shows the contact email from the same `CONTACT_EMAIL` setting, inlined into the frontend at build time (Vite reads it from the build environment on Vercel, or from `backend/.env` locally; tests use a placeholder). `GET /api/health` returns only `{status, version}`. | D (owner, 16 Dec) | A health check should only say the server is up. |

## 13. Heatmap and forecast slider

| # | Decision | Status | Reason |
|---|---|---|---|
| 13.1 | The heatmap is drawn as **one smooth image** (replaced the earlier one-square-per-point drawing, which looked blocky on long trips). Each pixel blends the colours of its four nearest grid points (bilinear), so each point shows its exact level at its centre and the colour changes gradually between points; cells outside the corridor count as transparent, so the edge fades out instead of stopping in a hard line. Low stays faint (14 % opacity), higher levels stronger (38–55 %), grey = no forecast, and the image sits under the basemap's place labels. Rows are mapped back from Web Mercator to true latitude, so colours do not drift on tall trips. | **D** (owner, 16 Dec: "a smoother heatmap, it's blocky on long trips") | Between two grid points the colour is a blend, not a forecast; the route lines, dots and table still show the exact level at each checkpoint, which is what the ranking uses. |
| 13.2 | **Slider performance:** the image layout (which grid point sits where, and each pixel's position between points) is worked out once per plan. Moving the slider repaints the pixels for the new hour into a canvas that MapLibre shows as a raster layer, with no network call. Measured in the browser: 1.2 ms per hour for a 300-point grid (the API's maximum), well inside a 16.7 ms frame. | A | Grading weighs heatmap smoothness. |
| 13.3 | Slider: 0–48 h after the departure hour, 1 h steps, keyboard accessible (native range input, `aria-valuetext` gives the clock time), play/pause at 0.6 s per hour that loops, a show/hide switch and a legend with all 6 levels. On wide screens it floats top-left over the map (the map's fit leaves room for it); on phones it sits under the map. | A | Clear and usable on both. |
| 13.4 | The slider also moves a **truck marker** along the selected route to where it is at that hour (interpolating between checkpoint ETAs; "not departed yet" / "arrived" outside the trip), with a one-line note. | A | Connects the forecast to the route's timing: you can watch whether the truck meets the weather. |

## 14. Loading, errors and accessibility

| # | Decision | Kind | Why |
|---|---|---|---|
| 14.1 | While a plan loads, the panel shows a running clock after 5 s (with a note that the free services can take up to half a minute) and a **Cancel** button that aborts the request. | A | Cold plans took 6–30 s live; a silent spinner looks broken. |
| 14.2 | Errors are put in plain words with a **Try again** button that resends the same trip when retrying can help (network loss, provider down or slow, gateway 502/503/504 including the host's own timeout page). No retry for "no route" or invalid input. | A | A dispatcher should know whether to retry or change the trip. |
| 14.3 | The form refuses a destination under half a mile from the origin before calling the server (the server checks the same). | A | Same rule both sides; no wasted request. |
| 14.4 | After a plan arrives, focus moves to the results (and on desktop the panel scrolls to them); the recommendation is a live status region. | A | Keyboard and screen-reader users land on the answer. |
| 14.5 | With "reduce motion" set, map moves jump instead of fly and scrolling is instant. | A | Respect the system setting. |
| 14.6 | If the map code fails to download or start, a message replaces the map and the route comparison keeps working. | A | The table is the answer; the map is the view. |
| 14.7 | axe-core runs in the test suite (structure, names, ARIA) and was run in the browser on the empty form and on a full plan: 0 violations after darkening the Low colour and the example chip text. | A | Checked, not assumed. |
| 14.8 | *Replaced by 3.5.* The rest-break (HOS) toggle was first left for later; the ETA code already took a break rule, so it was added on 16 Dec without changing the rest. | A (owner: "only if time is left") | Deploying and the live check came first. |

## 15. Hosting on Vercel

| # | Decision | Kind | Why |
|---|---|---|---|
| 15.1 | One Vercel project using **Services** (Beta on all plans): `web` (Vite build, served from the CDN) and `api` (Django through Vercel's Python runtime, entrypoint `config.wsgi:application`). Public routes: `/api/*` → `api`, everything else → `web`, so the browser calls its own address and needs no CORS. Functions run in `fra1` with `maxDuration` 60 s; tests and dev files are left out of the function bundle. | D (owner) | Hobby plan, no cost, one URL. |
| 15.2 | First live address: https://weather-aware-truck-routing-eight-swart.vercel.app (the plain `weather-aware-truck-routing.vercel.app` name was already taken). It still works; the short address is in 17.14. | A | Vercel assigns the alias. |
| 15.3 | Secrets: `DJANGO_SECRET_KEY` (generated on the spot) and `CONTACT_EMAIL` were piped into Vercel with the CLI as *sensitive* variables for production and preview, never printed. Django adds the deployment's own hostnames to `ALLOWED_HOSTS` from Vercel's system variables. `manage.py check --deploy` is clean apart from two notes accepted on purpose (no CSRF middleware: no cookies or logins; HSTS: Vercel sends it, checked live: `max-age=63072000; includeSubDomains; preload`). | A | Secrets stay out of chat, files and logs. |
| 15.4 | Hashed build files (`/assets/*`) are served with `Cache-Control: public, max-age=31536000, immutable`; `index.html` keeps Vercel's revalidate-every-time default so a new deploy shows at once. | A | Repeat visits load nothing but the page. |
| 15.5 | **Per-copy caches and the 1 req/s throttle (owner question).** Measured live: 5 identical new trips sent at the same moment were all served by **one** function copy (Fluid compute runs requests side by side in one copy): their Valhalla calls were spaced ~1 s apart (routing 0.4 → 1.5 → 2.4 → 3.4 → 4.4 s), and after the first, weather came from the shared in-memory cache (23 ms). Repeats 20 s later: routing 3 ms, total 0.33 s. So at review traffic there is one warm copy, one cache and one throttle. A second copy appears only under heavier load or after the copy is recycled; each new copy starts with an empty cache (cost: one cold plan, ~2 s for the demo trips) and its own throttle (so N copies could reach N req/s at Valhalla). | A | Measured, not assumed. |
| 15.6 | **Shared cache: not worth it now.** It would add a network hop to every lookup and a second moving part, to save ~2 s once per new copy. If traffic grows: (1) Vercel **Runtime Cache** (`vercel.functions.RuntimeCache`, shared by all copies in a region, no new account) for the route and weather caches; (2) for one throttle across copies, a free Redis (Upstash free tier via the Vercel Marketplace, needs an account) holding a token bucket; or simpler, our own Valhalla instance. Also worth doing then: let identical requests in flight share one upstream call ("single-flight"); today 5 identical concurrent trips make 5 routing calls. | A (advice for the owner) | Free options only, as asked. |
| 15.7 | Live performance: Chicago→Minneapolis cold 2.0 s server / 3.0 s round trip from Dhaka, warm 0.3–0.6 s / 1.5 s; Dallas→Denver cold 2.1 s / 2.9 s, warm 0.3–0.6 s / 1.1 s. Plan JSON is ~18 KB gzipped. Slider on the hosted build: 60 fps scrubbing 0→48→0 h one step per frame (median frame 16.7 ms, worst 17.8 ms, none over 33 ms). First load from Dhaka: LCP 1.6 s. | A | The brief weighs UI smoothness and performance at 40 %. |

## 16. Demo trips and the departure label

| # | Decision | Kind | Why |
|---|---|---|---|
| 16.1 | **Stormy demo trip: Albany, NY → Portland, ME**, added as a third example button. Found on 16 Dec by scanning the lower 48 with Open-Meteo (same variables, units and thresholds as the app) for High-or-worse hours in the next 48 h: a winter storm with 2–3+ in/h snow over Vermont, New Hampshire and Maine from about 19:00 UTC on 16 Dec. Planned live with the app: departing 17:00 UTC, two routes meet 10 mi of No Travel snow and the recommended Route A (via VT 9) meets none; departing 18:00 UTC, two routes meet 10 mi of Severe and Route A only High. The button fills in places only: the departure is the user's and all weather is the live forecast, so the result changes as the storm moves. | D (owner asked for a real stormy trip; no faked weather) | The first two demo trips were Low/Moderate everywhere, so they could not show the app avoiding bad weather. |
| 16.2 | **Albany → Portland, ME removed again** on the evening of 16 Dec: the storm passes overnight and the video moved to 17 Dec. On recording day the forecast is scanned again and whichever stormy trip is real at that moment is added. | D (owner) | A demo button that promises a storm must not show calm weather. |
| 16.3 | **The departure is always local time at the start.** The label never changes; a hint under it names the zone (e.g. "Central Time in Dallas"), asks for a start before one is chosen, or says when the zone lookup failed and the viewer's zone is used instead. A time typed before the start is chosen keeps its clock value and is read in the start's zone. | D (owner asked for a clear, consistent label) | Before, the label said "your time" until a start was chosen and then switched zone, which was confusing. |


## 17. Corner cases, polish and sharing

| # | Decision | Kind | Why |
|---|---|---|---|
| 17.1 | **Bad input gets a message on the field.** Start and destination under 0.5 mi apart: "Choose a destination different from the starting place." on the destination (checked in the form and again by the API, which used to return a routing error). Load weight must be a JSON number from 0 to 120,000 lb: `"45000"` (a string) and `true` (which Python counts as 1) are refused with "Use a number of pounds, e.g. 45000."; NaN and Infinity are not valid JSON and are refused by the parser. Check spacing other than 10/25/50: "Use 10, 25 or 50 miles." Places outside the US were already refused. | A | Each case was sent to the live API first; these were the ones that were accepted or gave an unclear answer. |
| 17.2 | **No road between the places** (an island, overseas, or a point far from any road) answers 422 with one message from both routers: "No road connects these two places. They may be separated by water (an island or overseas), or a point may be far from any road. Try a town on the same landmass." Before, Honolulu → Hilo said to pick "a point closer to a road". | A | The old text sent the user looking for the wrong fix. |
| 17.3 | **Ferries:** Valhalla's truck costing will use a ferry when no road exists (Juneau → Anchorage). Such a route is kept and gets the warning "Route X includes a ferry crossing. Its time is the router's estimate and does not include sailing schedules or waiting at the terminal." | A | The ETAs, and so the weather times, depend on a ferry timetable we do not have. |
| 17.4 | **Short trips:** when every route is shorter than the check spacing, the weather is still checked at the start and the destination, and a note says so. | A | Otherwise a 30-mile trip at 50-mile spacing silently has only two checkpoints. |
| 17.5 | **One route, or identical routes:** duplicates are merged; with one route left the note reads "Only one sensible route was found: every other option was much slower, doubled back on itself or matched this route." and the reason "This is the only route found." The comparison table is hidden then. | A | Clear about why there is no choice. |
| 17.6 | **Services down or throttled:** every provider error names the service in plain words ("The weather service (Open-Meteo) is getting too many requests right now (rate limit). Please wait a minute and try again.", "… is down or overloaded right now (HTTP 503) …", "… did not answer in time …") and is offered for retry. If the truck router fails and the OSRM backup fails too, one message says neither is answering. The place search says when it is slow (after 3 s), when nothing matches (with a spelling tip), and asks for at least 3 letters. | A | The user can tell a typo from an outage. |
| 17.7 | **Double-click and edits while loading:** a second press of Plan routes for the same trip while it is loading is ignored (one request). If the form changes while a plan loads, or after, a note says the results are for the details that were sent; the results also start with a one-line summary of that trip. | A | Results never silently disagree with the form. |
| 17.8 | **Arrival at the destination:** when the destination keeps a different clock, each route also shows the arrival in its local time, e.g. "Arrive Thu, 1:46 PM CST (Thu, 12:46 PM MST in Denver)". The zone comes from `/api/timezone` after the plan; if that lookup fails, only the start's time is shown. ETAs across a daylight-saving change carry the offset in force at each moment (tested on the March 2027 change). | A | Drivers and receivers think in local time. |
| 17.9 | **Why the winner won:** the API now returns `decided_by` (the first ranking rule where the winner and the runner-up differ: no_travel, severe, high, avg_risk, time, or tie / only_route). The recommendation shows a small table with each rule top to bottom for every route, the deciding row highlighted ("A wins"), the rows above it marked as ties and the rows below greyed out. | A | Example from the live data: Route A arrived first but lost on average risk 0.19 vs 0.18; the reason text alone did not make that obvious. |
| 17.10 | **Hover:** pointing at (or tabbing to) a checkpoint or rest stop row rings its dot on the map; pointing at a dot on the map highlights its row and scrolls it into view inside the panel. | A | Connects the table to the map. |
| 17.11 | **Loading:** grey shapes where the recommendation and route cards will appear (no shimmer when the user prefers reduced motion), under the running clock and Cancel. | A | Shows what is coming during a cold 10–30 s plan. |
| 17.12 | **Shareable link:** after each plan the address bar holds the trip (places with coordinates, departure, zone, load, spacing, rest breaks), not the results; "Copy link to this trip" copies it. Opening it fills the form and plans again with the live forecast. If the shared departure has passed, the form is filled with the next hour instead and a note says so; nothing is planned until the user presses Plan routes. Malformed links are ignored. | A | Results go stale as the forecast updates, so sharing the trip is the honest choice; it also keeps the link short. |
| 17.13 | **Backup place search.** Seen live at 17:30 UTC on 16 Dec: from Vercel, Photon timed out (8 s) on every search while it answered this Mac in 2 s. Photon is now given 5 s; if it times out, is rate-limited or is down, the search asks Open-Meteo's geocoder (free, no key, same company as the weather). The backup knows only named places (no streets, no typo fixing: "Dalas" finds nothing useful) but answers in ~1 s and gives each place's time zone, which saves the later zone lookup. Backup answers are cached for 1 hour, Photon answers for 24 h. If both fail: "Neither place search is answering right now (Photon and its Open-Meteo backup). Please try again in a minute." | A | Place search is the first thing a reviewer touches; it must not depend on one overloaded free server. |
| 17.14 | **Shorter address: `weather-truck-routes.vercel.app`.** The suggested `weather-truck-routing.vercel.app` and two near names (`weather-truck-router`, `weather-aware-trucking`) belong to other Vercel projects. The old `weather-aware-truck-routing-eight-swart.vercel.app` keeps working. Adding the alias changed which address Vercel reports as the production URL, so Django refused the old one (HTTP 400) until `DJANGO_ALLOWED_HOSTS` was set on Vercel to both addresses; both were checked live after the change. | A | Owner asked for a cleaner address and for the old one to keep working. |
| 17.15 | **Link preview and icons:** a 1200×630 preview card (title, one-line pitch, three routes coloured by risk with the safe one marked Best, the risk legend) in `og:image` / `twitter:card` with an absolute URL on the new address, an `apple-touch-icon` made from the existing favicon, and a theme colour. The card is an illustration, not app output. | A | Shared links look finished in chat apps and on social sites. |
| 17.16 | **First screen:** a card on the empty map says what the app does in three steps, shows the five risk colours, and has one-click example trips that fill the form and plan right away (next whole hour, 45,000 lb, 25 mi, rest breaks on). It disappears once a plan is shown or a shared link is opened. | A | The old first screen was an empty map and a form; a reviewer should see the app working in one click. |
| 17.17 | **Phones:** before a plan the page starts with the title and the form, then the welcome card, then the map; once a plan is shown the map moves to the top and the page scrolls there. The layout column may shrink below its content (`minmax(0, 1fr)`), wide tables scroll inside their own box, and the comparison table is tightened to fit 375 px. Checked at 375 × 812 and 768 × 1024: no sideways scrolling. | A | Before this, a phone opened on a blank map, and after a plan a 403 px-wide panel pushed the page past a 375 px screen. |
| 17.18 | **Keyboard, screen readers, slow networks.** Every control is a native element in a logical tab order (examples, From, To, departure, load, spacing, rest breaks, Plan routes, then the map); the place list follows the ARIA combobox pattern; table rows highlight their map dot on focus too; status lines (search hints, loading, copy link) are live regions; axe finds no violations on the empty page or with a full plan. On a 400 kbit/s link (slow 3G), measured on the live site: page and form usable after ~2 s (82 KB of compressed JS), the map code (307 KB) and its worker (152 KB) follow lazily behind a "Loading map…" placeholder, and a plan answer is ~18 KB. | A | The brief's 40 % UI weight includes use on any device. |

# Weather-Aware Truck Routing 🚚🌦️

[![CI](https://github.com/abdullahaljubayer-101/weather-aware-truck-routing/actions/workflows/ci.yml/badge.svg)](https://github.com/abdullahaljubayer-101/weather-aware-truck-routing/actions/workflows/ci.yml)

Plan a truck trip in the US and see which of three routes is safest, based on the forecast at the time the truck actually reaches each part of the road.

🔗 **Live app:** https://weather-truck-routes.vercel.app

🎥 **Video walkthrough:** [watch on Google Drive](https://drive.google.com/file/d/1cSi9UMm1H5TRRqinpV2T0pASOBaGool9/view?usp=sharing)

### 🧰 Built with

| | |
|---|---|
| **Frontend** | ![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB) ![TypeScript](https://img.shields.io/badge/TypeScript_7-3178C6?logo=typescript&logoColor=white) ![Vite](https://img.shields.io/badge/Vite_8-646CFF?logo=vite&logoColor=white) ![MapLibre GL](https://img.shields.io/badge/MapLibre_GL_6-396CB2?logo=maplibre&logoColor=white) |
| **Backend** | ![Python](https://img.shields.io/badge/Python_3.12-3776AB?logo=python&logoColor=white) ![Django](https://img.shields.io/badge/Django_6.1-092E20?logo=django&logoColor=white) ![Django REST framework](https://img.shields.io/badge/Django_REST_framework_3.18-A30000?logo=django&logoColor=white) |
| **Data** | ![Valhalla](https://img.shields.io/badge/Valhalla_truck_routing-2E7D32) ![OSRM](https://img.shields.io/badge/OSRM_backup-5C6BC0) ![Open-Meteo](https://img.shields.io/badge/Open--Meteo_forecast-F57C00) ![Photon](https://img.shields.io/badge/Photon_place_search-00897B) ![OpenFreeMap](https://img.shields.io/badge/OpenFreeMap_tiles-607D8B?logo=openstreetmap&logoColor=white) |
| **Quality** | ![pytest](https://img.shields.io/badge/pytest-0A9EDC?logo=pytest&logoColor=white) ![Vitest](https://img.shields.io/badge/Vitest-6E9F18?logo=vitest&logoColor=white) ![mypy strict](https://img.shields.io/badge/mypy-strict-2A6DB2) ![Ruff](https://img.shields.io/badge/Ruff-D7FF64?logo=ruff&logoColor=black) ![oxlint](https://img.shields.io/badge/oxlint-1F2937) ![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-2088FF?logo=githubactions&logoColor=white) |
| **Hosting** | ![Vercel](https://img.shields.io/badge/Vercel-one_project,_Frankfurt-000000?logo=vercel&logoColor=white) |

![A real plan from Miami to Orlando: three routes coloured by risk, the weather heatmap, and Route B via I-95 recommended because it has no Severe miles](docs/screenshots/plan-desktop.png)

<sub>Miami → Orlando, leaving Thu 17 Dec 2026 at 7:00 AM EST, planned on the live site with the real forecast (heavy showers on Florida's east coast that morning). Screenshots are unedited.</sub>

### 🎚️ The forecast slider

Moving the slider repaints the heatmap for that hour and moves the truck to where it will be. Here it goes from departure to +12 h in one-hour steps:

![The slider moving from departure to +12 hours: the rain bands move across Florida and the truck drives up I-95 to Orlando](docs/screenshots/slider.gif)

<details>
<summary>📱 More screenshots: the heatmap at +5 h, and the phone layout</summary>

![The same trip with the slider at +5 hours: the rain has moved south to the Palm Beach area and the truck has arrived in Orlando](docs/screenshots/heatmap-slider.png)

<img src="docs/screenshots/plan-phone.png" alt="Phone: the map with the three routes on top, the slider and the trip form below" width="320"> <img src="docs/screenshots/why-phone.png" alt="Phone: the recommendation with the table showing why Route B won, and the route cards" width="320">

</details>

---

## ✨ What it does

1. You enter a **start**, a **destination**, a **departure date and time** and the **load weight** (lb), and pick how often to check the weather: every **10, 25 or 50 miles**.
2. The backend gets **three truck routes** and places weather checkpoints along each one.
3. For every checkpoint it works out **when the truck gets there** and reads the **hourly forecast for that place at that hour** (wind, rain, snow).
4. Each checkpoint gets a risk level using the rules below, then the routes are **ranked** and one is **recommended**, with the reason in plain words (for example "Fewest Severe miles: 0 mi vs 10 mi on Route B").
5. The map shows the three routes coloured by risk, clickable checkpoints with ETA and conditions, and a **weather heatmap** around the routes with a **0 to 48 hour slider**. As you move the slider, a truck marker moves along the selected route to where it would be at that hour.

More things it does:

- 🛑 **Driver rest breaks (US hours of service), on by default.** A 30 minute break after 8 hours of driving and 10 hours off after 11 hours. The stops push back every later ETA, so the weather is checked for the hour the truck really gets there. Stops show on the map and in the checkpoint table. Team drivers can switch it off.
- 🧮 **Why the winner won.** Under the recommendation, a small table compares the routes rule by rule and marks the rule that decided it.
- 🔗 **Shareable link.** After each plan the address bar holds the trip, and "Copy link to this trip" copies it. Opening the link plans the same trip again with the latest forecast. If its departure has already passed, it fills in the next hour and asks you to plan.
- 🖱️ **Table and map are linked.** Pointing at a checkpoint row rings its dot on the map, and pointing at a dot highlights its row.
- 🕒 **Time zones.** All times are in the **start location's time zone** (for example "Arrive Thu, 10:51 AM EST"). When the destination keeps a different clock, the arrival is also shown in its local time.
- 🧯 **Clear messages when things go wrong:** no road between the places (an island or overseas), a ferry on the route, a trip shorter than the check spacing, only one sensible route, or a service that is slow, down or rate-limited. If the place search (Photon) doesn't answer, a backup search (Open-Meteo) takes over.

The first screen explains the app in three steps. Two example trips are one click away: Chicago → Minneapolis and Dallas → Denver. They plan at the next whole hour with the live forecast.

## 🧭 Risk rules

Every checkpoint is rated on wind, rain and snow, and takes the **worst** of the three.

| Level | Wind (mph) | Rain (in/hr) | Snow (in/hr) |
|---|---|---|---|
| 🟢 Low | under 25 | under 0.10 | under 0.5 |
| 🟡 Moderate | 25 to under 35 | 0.10 to under 0.25 | 0.5 to under 1.0 |
| 🟠 High | 35 to under 45 | 0.25 to under 0.50 | 1.0 to under 2.0 |
| 🔴 Severe | 45 to under 55 | 0.50 to 1.00 | 2.0 to 3.0 |
| 🟣 No Travel | 55 or more | over 1.00 | over 3.0 |

**Load rules** (they can only make a level worse):

- Wind 55 mph or more is No Travel for any load.
- Wind 45 to 54 mph with a load over 30,000 lb is **No Travel**.
- Wind 35 to 44 mph with a load over 40,000 lb is **Severe**.

What the numbers mean:

- **Wind** is the sustained wind at 10 m. Gusts are shown in the popup but don't change the level.
- **Rain** is liquid rain (rain + showers). **Snow** is snowfall depth per hour.
- If the forecast is missing for a checkpoint, it shows as **Unknown** (grey). It is never treated as Low.

**Ranking.** Each mile of road belongs to its nearest checkpoint. The routes are then compared in this order, and lower wins at each step:

1. No Travel miles
2. Severe miles
3. High miles
4. Average risk (Low = 0 up to No Travel = 4, weighted by miles)
5. Drive time

If every route has No Travel miles, the app still ranks them, but it says **"No route is safe at this departure time"** instead of "Recommended".

Every edge case and the reason behind each choice is in [docs/DECISIONS.md](docs/DECISIONS.md).

## ⚙️ How it works

```
Browser (React)  ──  /api/plan  ──▶  Django on Vercel (fra1)
                                      ├─ routes:   Valhalla truck router (OSRM as backup)
                                      ├─ weather:  Open-Meteo hourly forecast
                                      ├─ places:   Photon search, Open-Meteo as backup (US only)
                                      └─ risk, ranking, heatmap: our own code
```

**Backend** (`backend/planner/services/`):

- `routing.py`: asks the Valhalla truck router for 3 routes.
  - If it returns fewer, I generate extra routes through a nearby point. I drop any that are much slower or that drive in and straight back out.
  - If Valhalla fails, or the trip is longer than its limit (about 930 miles in a straight line), it falls back to the OSRM car router and tells you so.
  - Routing has a time budget, so a slow router can't push a request past the 60 second limit.
- `checkpoints.py`: places checkpoints every N miles and gives each one an ETA from the router's own drive times.
- `hos.py`: the hours-of-service rest stops, which push back every ETA after them.
- `weather.py`: one batched Open-Meteo request for all checkpoints and heatmap points, converted to mph and inches.
- `risk.py`: the table and load rules above. `recommender.py`: the ranking and the reason text.
- `heatmap.py`: a grid of points within about 30 km of the routes, with a risk level for every hour from 0 to 48.
- `planner.py`: ties it all together. The API reports how long routing, weather and our own work took (in the response and in a `Server-Timing` header).

**Frontend** (`frontend/src/`):

- The map is MapLibre GL with the free OpenFreeMap basemap. It loads lazily, so the form appears straight away.
- All 49 forecast hours arrive in one response. The heatmap is one smooth image (each pixel blends its four nearest grid points), and the pixel layout is worked out once per plan. Moving the slider only repaints the colours for the new hour (about 1 ms for a 300-point grid): no network call.
- Keyboard and screen-reader friendly: the place search is a proper combobox, the slider reads out the clock time, and axe finds no issues on the empty page or with a full plan.
- Works on phones (checked at 375 and 768 px wide) and on slow connections: on a 400 kbit/s link the form is usable after about 2 s, and the map loads after it.

**Speed (live, measured from Bangladesh):**

- Chicago → Minneapolis and Dallas → Denver plan in about 2 s on a cold start.
- Repeats take about 0.3 s on the server.

## 💻 Run it locally

You need Python 3.12+ and Node 22+. No API keys are needed.

Backend:

```bash
cd backend
python3.12 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
cp .env.example .env
.venv/bin/python manage.py runserver 127.0.0.1:8000
```

Frontend, in a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. In development Vite sends `/api` to Django on port 8000.

`CONTACT_EMAIL` in `backend/.env` is optional. When set, it goes in the User-Agent the free providers ask for and in the page footer.

### ✅ Tests and checks

GitHub Actions runs all of these on every push ([ci.yml](.github/workflows/ci.yml)).


```bash
cd backend && .venv/bin/ruff format --check . && .venv/bin/ruff check . && .venv/bin/mypy . && .venv/bin/pytest
cd frontend && npm run format:check && npm run lint && npm run typecheck && npm test
```

The backend tests mock every provider. To call the real ones, run `.venv/bin/pytest -m live -s`.

## ⚠️ Known limits

- **One cache per function copy.**
  - Routes and forecasts are cached in memory (routes 6 h, weather 30 min), and each copy of the server function has its own cache.
  - At low traffic one copy serves everything. I checked this live: 5 requests sent at the same moment all shared one cache.
  - A new copy starts empty, so its first plan is a cold one (about 2 s for the demo trips).
- **1 request per second to the router.**
  - The free Valhalla server allows 1 request per second, so I throttle to that.
  - Several new trips at the same moment wait their turn: 5 at once took up to 4.4 s for the last one.
  - The throttle is per function copy, so two busy copies could together go over the limit.
- **48 hour forecast window on the map.**
  - The heatmap and slider cover 48 hours from departure.
  - Checkpoint forecasts work for departures up to 7 days ahead, but forecasts that far out are less reliable.
- **Simple rest-break model.** The driver starts rested, and loading and other on-duty time are not counted, so the 14 hour window and the weekly limits never come into play. Stops are placed exactly where the 8 or 11 hour mark falls, not at the nearest truck stop.
- **Long trips use a car router.** Trips over about 930 miles in a straight line use OSRM's car profile, so drive times may be optimistic. The app shows a warning when that happens.
- **Free public services.**
  - Valhalla, OSRM and Photon are free public servers with no uptime promise. Open-Meteo's free plan is for non-commercial use.
  - When a service is slow or down, the app says so and offers to try again. Place search has a backup; routing falls back from Valhalla to OSRM.
  - Ferry crossings use the router's time estimate, without sailing schedules or waiting time.
- **US only**, in miles, inches and pounds.

## 🛣️ Next steps

- Place rest stops at real truck stops near the 8 and 11 hour marks, and count on-duty time (loading, the 14 hour window).
- A shared cache (Vercel Runtime Cache) and one shared upstream call for identical requests, if traffic grows.
- My own routing server instead of the free public one, to drop the 1 request per second limit and the 930 mile limit.

---

Made by **Abdullah Al Jubayer** · [GitHub](https://github.com/abdullahaljubayer-101) · [Portfolio](https://abdullahaljubayer.com)

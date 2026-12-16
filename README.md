# Weather-Aware Truck Routing 🚚🌦️

[![CI](https://github.com/abdullahaljubayer-101/weather-aware-truck-routing/actions/workflows/ci.yml/badge.svg)](https://github.com/abdullahaljubayer-101/weather-aware-truck-routing/actions/workflows/ci.yml)

Plan a truck trip in the US and see which of three routes is safest, based on the forecast at the time the truck actually reaches each part of the road.

🔗 **Live app:** https://weather-aware-truck-routing-eight-swart.vercel.app
🎥 **Video walkthrough:** _link coming soon_

Built with React + TypeScript + MapLibre on the frontend and Django + Django REST framework on the backend, hosted as one Vercel project.

---

## ✨ What it does

1. You enter a **start**, a **destination**, a **departure date and time** and the **load weight** (lb), and pick how often to check the weather: every **10, 25 or 50 miles**.
2. The backend gets **three truck routes** and places weather checkpoints along each one.
3. For every checkpoint it works out **when the truck gets there** and reads the **hourly forecast for that place at that hour** (wind, rain, snow).
4. Each checkpoint gets a risk level using the rules below, then the routes are **ranked** and one is **recommended**, with the reason in plain words (for example "Fewest Severe miles: 0 mi vs 10 mi on Route B").
5. The map shows the three routes coloured by risk, clickable checkpoints with ETA and conditions, and a **weather heatmap** around the routes with a **0 to 48 hour slider**. As you move the slider, a truck marker moves along the selected route to where it would be at that hour.

All times are shown in the **start location's time zone** (for example "Arrive Wed, 6:53 PM CST").

Three example trips are one click away: Chicago → Minneapolis, Dallas → Denver and Albany → Portland, ME. They only fill in the places. The departure time is yours to set and all weather is the live forecast.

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
                                      ├─ places:   Photon search (US only)
                                      └─ risk, ranking, heatmap: our own code
```

**Backend** (`backend/planner/services/`):

- `routing.py`: asks the Valhalla truck router for 3 routes.
  - If it returns fewer, I generate extra routes through a nearby point. I drop any that are much slower or that drive in and straight back out.
  - If Valhalla fails, or the trip is longer than its limit (about 930 miles in a straight line), it falls back to the OSRM car router and tells you so.
  - Routing has a time budget, so a slow router can't push a request past the 60 second limit.
- `checkpoints.py`: places checkpoints every N miles and gives each one an ETA from the router's own drive times.
- `weather.py`: one batched Open-Meteo request for all checkpoints and heatmap points, converted to mph and inches.
- `risk.py`: the table and load rules above. `recommender.py`: the ranking and the reason text.
- `heatmap.py`: a grid of points within about 30 km of the routes, with a risk level for every hour from 0 to 48.
- `planner.py`: ties it all together. The API reports how long routing, weather and our own work took (in the response and in a `Server-Timing` header).

**Frontend** (`frontend/src/`):

- The map is MapLibre GL with the free OpenFreeMap basemap. It loads lazily, so the form appears straight away.
- All 49 forecast hours arrive in one response. Moving the slider only changes which hour the map colours by: no network call and no redraw of the data. On the hosted site it holds 60 fps while scrubbing.
- Keyboard and screen-reader friendly: the place search is a proper combobox, the slider reads out the clock time, and axe finds no issues.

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
- **Continuous driving.** ETAs assume the truck drives without rest breaks.
- **Long trips use a car router.** Trips over about 930 miles in a straight line use OSRM's car profile, so drive times may be optimistic. The app shows a warning when that happens.
- **Free public services.**
  - Valhalla, OSRM and Photon are free public servers with no uptime promise. Open-Meteo's free plan is for non-commercial use.
  - When a service is slow or down, the app says so and offers to try again.
- **US only**, in miles, inches and pounds.

## 🛣️ Next steps

- **Rest-break toggle (hours of service):** an "Include HOS breaks" switch that adds a 30 minute break after 8 hours of driving and 10 hours off after 11 hours. The ETA code already takes a pluggable break rule, so this only needs the rule, the switch and the tests.
- A shared cache (Vercel Runtime Cache) and one shared upstream call for identical requests, if traffic grows.
- My own routing server instead of the free public one, to drop the 1 request per second limit and the 930 mile limit.

---

Made by **Abdullah Al Jubayer** · [GitHub](https://github.com/abdullahaljubayer-101) · [Portfolio](https://abdullahaljubayer.com)

# Weather-Aware Truck Routing 🚚🌦️

Work in progress. The full README comes in the last step.

## Run it locally

Backend (Python 3.12+):

```bash
cd backend
python3.12 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
cp .env.example .env
.venv/bin/python manage.py runserver 127.0.0.1:8000
```

Frontend (Node 22+):

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. In development Vite proxies `/api` to Django on port 8000.

## Checks

```bash
cd backend && .venv/bin/ruff format --check . && .venv/bin/ruff check . && .venv/bin/mypy . && .venv/bin/pytest
cd frontend && npm run format:check && npm run lint && npm run typecheck && npm test
```

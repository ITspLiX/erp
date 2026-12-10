# Kontor ERP

A small, self-contained ERP portfolio project for managing customers, products, inventory and sales orders. Built with Node.js 24, SQLite and plain JavaScript. No runtime dependencies, build step or external services.

The interface is in German. The application runs locally, including through Docker Compose. Publishing this repository does **not** deploy an application.

## Features

- **Dashboard:** order value, open orders, customer count, low-stock alerts and a six-month order chart.
- **Customers:** create, edit, search and delete customer records.
- **Products and inventory:** unique SKUs, categories, prices, stock levels and reorder thresholds.
- **Orders:** multiple line items, automatic stock booking, completion and cancellation with stock restoration.
- **Historical prices:** order lines preserve product names, SKUs and prices at the time of ordering.
- **Persistent data:** SQLite storage and a named Docker volume.
- **Demo workspace:** fictional customers, products and orders are created once on the first start.

## Quick start with Docker

```bash
git clone https://github.com/ITspLiX/erp.git
cd erp
docker compose up --build
```

Open **http://localhost:8080**.

Stop with `Ctrl+C`, then run `docker compose down` to remove the container. The named `erp-data` volume retains the database for the next start. No application is deployed to an external server.

## Run without Docker

Requires **Node.js 24.15 or newer within the 24.x release line**. SQLite is provided by Node's built-in `node:sqlite` module.

```bash
npm start
```

Open **http://localhost:8080**. There is nothing to install: the project has no npm dependencies. The local database is created at `data/erp.sqlite` and is excluded from Git.

## Tests

```bash
npm test
```

The test suite exercises the application through real HTTP requests and SQLite databases. It covers:

- Serving the UI, demo data, health endpoint and security headers.
- Exact integer-cent calculations and historical price snapshots.
- Duplicate order lines and stock restoration on cancellation.
- Atomic rollback when any order line has insufficient stock.
- Competing orders without overselling inventory.
- Editing records and protecting references from deletion.
- Final order states that cannot be reopened.
- Invalid input, duplicate SKUs, missing records and request-size limits.
- Rejected cross-origin writes and persistence across restarts.

## How it works

```mermaid
flowchart LR
    UI[Browser: HTML, CSS, JavaScript] -->|JSON over local HTTP| API[Node.js HTTP server]
    API --> Store[Validation and order transactions]
    Store --> DB[(SQLite)]
```

```text
public/            Interface, styling and browser logic
src/server.mjs     HTTP routes, static assets and request boundaries
src/store.mjs      SQLite schema, transactions and business rules
test/              HTTP and persistence tests
Dockerfile         Non-root Node.js container
compose.yaml       Local port binding and persistent volume
```

Creating an order books inventory immediately. A cancellation restores it exactly once; completing an order leaves its booking intact. Completed or cancelled orders cannot be reopened. If one item cannot be supplied, the whole transaction is rolled back.

Amounts are stored as integer cents. Customers and products referenced by an order cannot be deleted. All SQL input values use bound parameters.

## Scope

This is a **single-user, local portfolio demo**, not a production or accounting system. It has no authentication, invoicing or tax calculation. Docker Compose binds the published port to `127.0.0.1`; use fictional data. The interface loads the demo dataset in one request, so large datasets would need pagination.

The application has been tested on Node.js 24. Container execution and visual browser QA require Docker and browser access respectively; they are not implied by the API tests.

## License

MIT © 2026 Christian Scherer. See [LICENSE](LICENSE).

Built-in SQLite API: [Node.js 24 documentation](https://nodejs.org/docs/latest-v24.x/api/sqlite.html).

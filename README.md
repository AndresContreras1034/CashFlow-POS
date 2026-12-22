# CashFlow POS - Mobile

[![Platform](https://img.shields.io/badge/platform-Android-3DDC84?style=for-the-badge&logo=android&logoColor=white)](#)
[![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20TypeScript-3178C6?style=for-the-badge&logo=react&logoColor=white)](#technology-stack)
[![Backend](https://img.shields.io/badge/backend-Rust%20%2B%20Tauri-24C8DB?style=for-the-badge&logo=rust&logoColor=white)](#technology-stack)
[![Database](https://img.shields.io/badge/database-SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white)](#technology-stack)

**CashFlow POS - Mobile (route sales)** is the Android app a field salesperson (or deliverer)
uses on the route of a candy distributor: sell offline, register visits, send return reports to
the office, follow the weekly agenda and mark deliveries. Everything is stored locally in SQLite
and sent automatically as signed workday files, over Google Drive or the free relay. It is built
with React and TypeScript on a Rust/Tauri shell. The desktop supervision app that receives the
workdays lives on branch `desktop-dulceria`; a number of desktop modules in this code base are
shared and are not part of the phone product.

The repository is **source-available but proprietary**. It is publicly readable for
inspection and evaluation, but it is not distributed under an OSI-approved open-source
license. See [LICENSE](LICENSE) for the terms that apply to use, copying, modification,
distribution, and commercial exploitation.

## Project Status and Scope

The application includes working workflows for inventory, sales, cash management,
customers, debts, suppliers, reports, stocktakes, backups, settings, auditing, licensing,
user accounts with roles, and technical diagnostics. It ships as a Windows installer with
signed automatic updates, and includes a companion Android app for route salespeople.

**Branch note (2026-12-21).** This branch, `movil-dulceria`, is the **Android route-sales
app** for the candy distributor. The desktop pieces listed below (cash sessions, stocktakes,
accounts) come from the shared code base and are **not** part of the phone product; the
distributor's desktop supervision app lives on branch `desktop-dulceria`. On the phone there is
no manual "close workday": every sale and visit is sent automatically, about once a minute, over
a direct connection to Google Drive (Apps Script; no folder picker).

Production status is tracked in [PENDIENTES.md](PENDIENTES.md) and the shared backlog
`../BACKLOG-VIVO-2026-12-21.md`. [AUDITORIA_PRODUCCION.md](AUDITORIA_PRODUCCION.md) is a
**historical** audit from 2026-12-13. Operator and installer documentation lives in
[docs/](docs/README.md) (seller manual: [docs/MANUAL-USUARIO.md](docs/MANUAL-USUARIO.md)).

**Update (2026-12-22).** The phone app now has an **Informes** tab (today, my week, return
reports to the office, visits), a weekly **Agenda** per worker published by the desktop app,
a **deliverer mode** (mark each delivery as delivered / not delivered with a reason), box and
half-box sale presentations with cross-checked stock, and a municipality picker when creating
a store. Sales can go out over Google Drive, over the free relay (Cloudflare Workers + D1) or
both; a phone can be linked **by pasting a linking code** created in the desktop app, without
the PC being on. Docs: `docs/INFORMES-VENDEDOR.md`, `docs/AGENDA-MOVIL.md`. The side-menu /
pill navigation experiments were reverted: the bottom bar is the navigation.

## Product versions

| Product line | Scope | Development status |
| --- | --- | --- |
| CashFlow POS — Retail | Point of sale and business management for retail stores | In development |
| CashFlow POS — Rutas Comerciales v1 | Mock prototype for customer mapping, workforce, and monthly traceability; tracked on branch `v1-rutas-comerciales` | In development (mock) |
| CashFlow POS — Restaurante | Restaurant workflows | Not in development |
| CashFlow POS — Peluquería | Salon appointments and service workflows | Not in development |

The mock is a prototype, not a production release. The restaurant and salon product
lines are listed for planning only; implementation has not started.

### Implemented capabilities

- Product categories, products, variants, internal barcodes, and inventory valuation.
- Stock entries, stock outs, manual adjustments, initial stock, low-stock queries, and
  stock statistics.
- Kardex-style inventory movement history and Excel inventory import/export.
- Import preview and validation; execution creates a pre-import safety backup first and
  cancels the import if that backup cannot be created.
- Physical stocktakes with review, application, and cancellation flows.
- Sales with line items, payments, taxes, discounts, and sales history.
- Cash sessions, opening balances, cash movements, closing, and reconciliation data.
- Customer records and debt/payment management.
- Supplier directory, product/category links, restock suggestions, saved purchase lists
  with editable quantities and supplier assignment, supplier contact workflows, supplier
  payables, and CSV exports.
- Business reports for sales, inventory, and payables.
- Thermal ticket and product-label printing through ESC/POS-related Windows code.
- Business, currency, tax, timezone, ticket, theme, shortcut, and local operator settings.
- Manual and scheduled PostgreSQL backups, configurable retention, optional AES-256
  encryption, email delivery, and backup restoration.
- Append-only audit events for business operations and selected technical failures.
- Developer Mode with an in-memory event buffer, startup diagnostics, PostgreSQL health
  information, and a live technical event feed.
- Offline purchase and rental license validation.
- User accounts with PIN sign-in, three roles (cashier, supervisor, administrator),
  lockout, idle sign-out, and one-time supervisor authorization. Permissions are enforced
  in the Rust backend for every command
  ([docs/USUARIOS_Y_PERMISOS.md](docs/USUARIOS_Y_PERMISOS.md)).
- First-run connection wizard that creates the database and a dedicated PostgreSQL role,
  with the password stored in Windows Credential Manager, plus a diagnostics export.
- Automatic updates through `tauri-plugin-updater`, verified with a signing key
  ([docs/PUBLICAR_VERSION.md](docs/PUBLICAR_VERSION.md)).
- Android route-sales app (SQLite, offline) with versioned schema migrations, local
  backup and restore, automatic Drive sync of sales and visits (signed workday files that
  the desktop app picks up), and its own in-app training.

### Known follow-up work

- Windows Authenticode signing of the installer.
- A field pilot of the Android route-sales flow (first real-phone use on 2026-12-22 exposed
  the device-linking problem that the relay linking code addresses).
- Separate PostgreSQL roles for migrations and daily operation.
- Review date/time behavior across all modules that expose date filters, not only Audit.

## Architecture

```mermaid
flowchart TD
    UI[React and TypeScript UI] --> Router[React Router]
    Router --> Gate[LicenseGate and AppLayout]
    UI -->|Tauri invoke| Commands[Rust Tauri commands]
    Commands --> Handlers[Module handlers]
    Handlers --> Services[Domain services]
    Services --> Repositories[SQLx repositories]
    Repositories --> DB[(PostgreSQL)]
    Commands --> Logging[Tracing and Developer Mode]
    Logging --> Console[Startup panel and CMD feed]
    Logging --> Memory[In-memory developer event buffer]
```

The frontend communicates with Rust through Tauri commands. Backend modules separate
handlers, services, repositories, models, and DTOs where the module requires those
boundaries. SQLx repositories execute typed PostgreSQL queries and migrations. The
application initializes its connection pool and runs pending migrations during startup.

### Frontend structure

- `src/App.tsx`: application providers and startup synchronization.
- `src/routes`: licensed application routes and layout composition.
- `src/pages`: inventory, sales, cash, stocktake, customers, debts, suppliers, reports,
  audit, settings, licensing, and Developer Mode screens.
- `src/components`: shared layout, UI, and domain components.
- `src/context`: shared application and settings state.
- `src/services`: typed wrappers around Tauri `invoke` calls.
- `src/utils`: preferences, themes, shortcuts, formatting, validation, and Developer Mode
  synchronization.

### Backend structure

- `src-tauri/src/lib.rs`: Tauri application composition and command registration.
- `src-tauri/src/db`: PostgreSQL connection pool, migrations, and health probes.
- `src-tauri/src/modules`: domain modules and their handlers, services, repositories, and
  models.
- `src-tauri/src/logging.rs`: console formatting, credential redaction, startup panel,
  environment filtering, and repeated-warning suppression.
- `src-tauri/migrations`: versioned PostgreSQL schema migrations.

## Domain Modules

| Module | Responsibility | Current status |
| --- | --- | --- |
| `inventory` | Categories, products, variants, stock, imports, exports, and labels | Implemented |
| `sales` | Sales, line items, payments, taxes, discounts, and history | Implemented |
| `cash` | Cash sessions and cash movements | Implemented |
| `stocktake` | Physical counts, review, application, and cancellation | Implemented |
| `billing` | Ticket and label construction/printing | Implemented in the current desktop flow |
| `backup` | PostgreSQL backup, retention, encryption, email delivery, and restoration | Implemented |
| `settings` | Business, currency, tax, ticket, timezone, theme, and shortcut settings | Implemented |
| `audit` | Business events, technical failures, filtering, pagination, and date boundaries | Implemented |
| `licensing` | Offline license state and signature validation | Implemented with UI-level enforcement |
| `developer` | In-memory diagnostics, startup health, and technical event feed | Implemented |
| `auth` | Users, PIN sign-in, roles, permission table, and supervisor authorization | Implemented |
| `connection` | Database connection wizard, provisioning, and diagnostics export | Implemented |
| `commercial_calendar` | Route workdays and import of sales recorded on the Android app | Implemented |
| `customers` | Customer records and lookup | Implemented |
| `debts` | Debt records, payments, and reporting support | Implemented |
| `suppliers` | Supplier directory, catalog links, restocking, purchase lists, and payables | Implemented |
| `reports` | Sales, inventory, and payables reports | Implemented |

## Technology Stack

| Technology | Role |
| --- | --- |
| React 19 | Frontend component model |
| TypeScript | Frontend type safety and service contracts |
| Vite 7 | Frontend development server and production bundling |
| React Router 7 | Client-side navigation |
| Tauri 2 | Desktop shell and Rust/JavaScript command boundary |
| Rust 2021 | Backend application and domain logic |
| Tokio | Async runtime |
| SQLx 0.8 | PostgreSQL access, migrations, and compile-time query checking |
| PostgreSQL | Persistent application data |
| Serde and Serde JSON | Serialization and command payloads |
| Tracing | Structured logging and diagnostics |
| Chrono, UUID, rust_decimal | Time, identifiers, and monetary values |
| Calamine, rust_xlsxwriter | Excel import and export |
| Windows APIs and image tooling | Windows printing and ESC/POS support |
| Vitest | Frontend test runner |

## Project Structure

```text
src/                         React application
  components/                Shared and domain UI components
  context/                   Application state
  pages/                     Route-level screens
  routes/                    Router composition
  services/                  Tauri command clients
  utils/                     Frontend utilities
src-tauri/
  migrations/                PostgreSQL migrations (001 onward)
  src/db/                    Database connection and migration startup
  src/modules/               Domain modules
  src/logging.rs             Console and Developer Mode logging
  src/lib.rs                 Tauri setup and command registry
  tests/                     Rust integration tests
scripts/                     License issuer, version bump, and development helpers
.github/workflows/           CI (ci.yml) and release builds (release.yml)
public/                      Static frontend assets
```

## Prerequisites

The repository targets Windows desktop development and requires:

- Windows 10 or Windows 11.
- Node.js and npm. Node.js 20 or newer is recommended.
- Stable Rust and Cargo.
- PostgreSQL accessible to the development machine.
- Microsoft C++ build tools required by Tauri on Windows.
- VS Code, the Tauri extension, and `rust-analyzer` are recommended but not required.

The exact PostgreSQL server version is not hard-coded by the application. The database
schema is managed by SQLx migrations and the configured `DATABASE_URL`.

## Installation and Database Setup

Install frontend dependencies from the repository root:

```powershell
npm install
```

In an installed copy, the first-run wizard configures the database (see
[docs/INSTALACION-EN-TIENDA.md](docs/INSTALACION-EN-TIENDA.md)). For development, create
`src-tauri/.env` locally. Do not commit it:

```dotenv
DATABASE_URL=postgres://user:password@localhost:5432/pos_db
```

Create the PostgreSQL database before starting the application. From `src-tauri`, the
SQLx CLI can apply migrations and record them in `_sqlx_migrations`:

```powershell
cargo sqlx migrate run --source migrations
```

The application also runs pending migrations during startup through
`sqlx::migrate!("./migrations")`. Because the project uses SQLx query macros, the schema
must be available to the compiler through `DATABASE_URL`, or a valid SQLx offline cache
must be prepared according to the local SQLx workflow.

## Inventory Import and Backups

The inventory Excel flow validates a preview before writing data. On confirmation, the
application creates a safety backup before importing; if the backup fails, the import is
cancelled. The generated Excel template includes the required columns and accepted
formats.

Backups use the configured local directory. By default, Windows backups are saved under
`Documents\CashFlow-Backups`. Manual and scheduled backups use the configured retention
policy. Pre-restore and pre-import backups retain the two newest files and all files less
than 30 days old. Encryption is optional; encrypted backups require the configured
password to restore. The application creates a `LEEME.txt` guide in the backup directory
without replacing an existing guide.

## Development Commands

Run these commands from the repository root unless noted otherwise:

```powershell
# Frontend development server
npm run dev

# Tauri desktop development flow
npm run tauri dev

# TypeScript validation
npm.cmd exec -- tsc --noEmit

# Production frontend build
npm.cmd run build

# Frontend tests
npm.cmd run test
```

Vite is pinned to port `5173` to match Tauri's `devUrl`. Close any existing Vite or
Tauri development server before starting another one; startup now reports a port
conflict instead of silently switching to a different port.

Run these commands from `src-tauri`:

```powershell
# Check formatting without changing files
cargo fmt --check

# Compile the Rust backend
cargo check

# Run Rust unit and integration tests
cargo test
```

If Cargo reports a build-directory lock, close active Tauri development processes before
retrying. This is a local process-management issue, not an application migration.

## Testing and Verification

Rust unit tests cover domain rules, permissions, logging, and monetary calculations.
Integration tests under `src-tauri/tests/` run against a real PostgreSQL database and
cover sales, voids, cash, reports, backups and restore, auth, customers, debts,
suppliers, stocktakes, workday imports, and database provisioning. Frontend tests use
Vitest.

GitHub Actions (`.github/workflows/ci.yml`) runs on every push: `clippy` with warnings
as errors, all Rust tests against a PostgreSQL service container, the TypeScript check,
Vitest, the production build, and `npm audit`. Locally, tests that need PostgreSQL require
`DATABASE_URL`; the database-provisioning test runs only in CI. Coverage is not measured.

A useful pre-review check is:

```powershell
# From src-tauri
cargo fmt --check
cargo check
cargo test

# From the repository root
npm.cmd exec -- tsc --noEmit
npm.cmd run build
git diff --check
```

## Security and Sensitive Configuration

- Keep `src-tauri/.env`, database credentials, private signing keys, and customer data
  outside version control.
- The updater signing key lives outside the repository
  (`%USERPROFILE%\.tauri\cashflow-pos-updater.key`) and in GitHub Actions secrets.
- Verify Git status before publishing and keep secret files out of commits.
- Logging and Developer Mode redact URL credentials before displaying technical messages.
- Developer Mode stores up to 500 temporary events in memory and is not an audit store.
- Business audit events are persisted in PostgreSQL and protected as append-only by
  database triggers.
- No claim is made that the application is hardened against a local user who controls the
  executable, database, or source code.

## Offline Licensing

The licensing flow is local and offline:

1. The application creates or reads an installation identifier in PostgreSQL.
2. A local issuer signs a purchase or rental payload with an RSA private key.
3. The application validates the signature using the public key embedded in the build.
4. Rental licenses carry an expiration date; purchase licenses are perpetual.

Initialize the issuer key pair:

```powershell
node scripts/license-issuer.mjs init
```

Issue a perpetual purchase license:

```powershell
$installationId = "UUID-copied-from-the-application"
$privateKey = "$env:APPDATA\CashFlowPOS\license-issuer\license-private.pem"
node scripts/license-issuer.mjs issue purchase $installationId "Licensee name" $privateKey ".\license.json"
```

The private key remains under `%APPDATA%\CashFlowPOS\license-issuer\` and must not be
committed or distributed. The current license gate is enforced in the user interface.
It is not tamper-proof DRM, and modifying or recompiling the application can bypass a
UI-only gate. Any commercial rights beyond the permissions in [LICENSE](LICENSE) require
a separate written agreement with the rights holder.

## Releases

Pushing a tag `vX.Y.Z` runs `.github/workflows/release.yml`, which builds the signed
installer and the updater manifest and creates a draft GitHub release. Publishing that
release makes installed copies offer the update. The full procedure, including the
signing-key secrets, is in [docs/PUBLICAR_VERSION.md](docs/PUBLICAR_VERSION.md).

## Known Limitations and Roadmap

- The license gate is enforced in the user interface and is not tamper-proof DRM.
- The installer is not Authenticode-signed; Windows SmartScreen warns on first install.
- Coverage reporting is not configured.
- Date/time behavior should be reviewed across all modules that expose date filters.

These limitations concern release and hardening work; they do not imply that the
implemented business modules listed above are placeholder routes.

## Licensing and Copyright

CashFlow POS is proprietary software and is **not open source under an OSI-approved
license**. The repository may be publicly readable on GitHub, but public visibility does
not grant a general right to use, reproduce, modify, redistribute, sublicense, or
commercially exploit the software.

The repository currently uses a placeholder rights-holder identity in `LICENSE` because
the legally correct copyright holder and year were not established by the source tree.
Replace the placeholders before publication or commercial distribution. Preserve any
rights and exceptions required by applicable law.

## Contributions, Support, and Contact

No public contribution process, support service, or project contact address is defined in
the repository. Do not treat opening an issue or pull request as a grant of permission to
use or redistribute the software. Commercial permissions and exceptions must be agreed in
writing with the applicable rights holder.

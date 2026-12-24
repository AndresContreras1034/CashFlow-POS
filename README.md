# CashFlow POS - Desktop

[![Platform](https://img.shields.io/badge/platform-Windows-0078D4?style=for-the-badge&logo=windows&logoColor=white)](#)
[![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20TypeScript-3178C6?style=for-the-badge&logo=react&logoColor=white)](#technology-stack)
[![Backend](https://img.shields.io/badge/backend-Rust%20%2B%20Tauri-24C8DB?style=for-the-badge&logo=rust&logoColor=white)](#technology-stack)
[![Database](https://img.shields.io/badge/database-PostgreSQL-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](#technology-stack)

**CashFlow POS - Desktop (supervision)** is the Windows application the owner of a candy
distributor uses to **supervise a field sales team**. It does not sell: it imports the workdays
(sales, visits, return reports, delivery results) that the salespeople's phones send, and it
manages customers and routes, inventory and sale presentations (box / half box), supplier
purchases, returns, staff payroll and the weekly agenda that is published back to the phones.
It combines a React and TypeScript frontend with a Rust/Tauri backend and PostgreSQL
persistence. The companion Android app lives on branch `movil-dulceria`.

The repository is **source-available but proprietary**. It is publicly readable for
inspection and evaluation, but it is not distributed under an OSI-approved open-source
license. See [LICENSE](LICENSE) for the terms that apply to use, copying, modification,
distribution, and commercial exploitation.

## Project Status and Scope

**Branch note (2026-12-21).** This branch, `desktop-dulceria`, is the distributor's desktop
**supervision** app: it does not sell and has no cash sessions, shifts, reconciliation, Z reports
or stocktake in its menus (some of that code remains in the shared code base but is not part of
the product). Sales arrive from the Android app (branch `movil-dulceria`) through Google Drive;
the desktop app checks Drive every 30 s and saves workdays from recognized team phones by itself.
The list below describes the shared code base. Current pending work: `PENDIENTES.md` and
`../BACKLOG-VIVO-2026-12-21.md`.

**Update (2026-12-22).** The desktop supervision app now also covers: delivery routes by
weekday and deliverers; supplier purchase invoices; sale returns (by route/deliverer, with
stock back or write-off) and the returns reports that sellers send from the phone; staff
payroll (base salary plus a configurable commission on all sales made by each worker, net of
returns, with adjustable proration); sale presentations such as box / half box / quarter
(optional per product, stock always kept in base units); a weekly agenda per worker published
to the phones; and a municipality picker for customers (list of towns near Bogota). **No VAT is
used anywhere in these modules.** Sync can run over Google Drive, over the free relay
(Cloudflare Workers + D1, see `../rele-render/README.md`), or both (default when the relay is
configured). Design notes: `docs/CAJAS-PRESENTACIONES.md`, `docs/AGENDA-TRABAJADORES.md`,
`docs/DECISIONES_NOMINA_REVISION.md`, `docs/SINCRONIZACION-DRIVE.md`. Migrations are applied automatically on startup (001 through 098 today):
**back up the database before opening a new version.**

The application includes working workflows for inventory, sales, cash management,
customers, debts, suppliers, reports, stocktakes, backups, settings, auditing, licensing,
and technical diagnostics. The repository does not establish a completed installer,
signing, update, or release process, so those are not described as complete here.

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

### Known follow-up work

- Establish a reproducible packaging, signing, update, and release process.
- Add CI and coverage reporting if they become project requirements.
- Review date/time behavior across all modules that expose date filters, not only Audit.
- Evaluate additional remote backup destinations if local and email copies are not
  sufficient for a deployment.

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
  migrations/                PostgreSQL migrations (001 through 098 today)
  src/db/                    Database connection and migration startup
  src/modules/               Domain modules
  src/logging.rs             Console and Developer Mode logging
  src/lib.rs                 Tauri setup and command registry
  tests/                     Rust integration tests
scripts/                     License issuer and development helpers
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
schema is managed by SQLx migrations and the configured `DATABASE_URL`. Rust builds use
the committed SQLx query cache by default, so `DATABASE_URL` is only required at runtime.

## Guía rápida de entorno y pruebas (en español)

Resumen técnico para quien levanta el proyecto desde cero. Los detalles están en las secciones en inglés de más abajo.

**Herramientas necesarias**

| Herramienta | Versión / nota |
| --- | --- |
| Node.js y npm | Node 20 o más nuevo |
| Rust | El que fija `rust-toolchain.toml` (hoy `1.97.0`, con `clippy` y `rustfmt`); `rustup` lo instala solo la primera vez |
| PostgreSQL | 16 a 18 (la guía de tienda usa la 18). Para las pruebas basta con tener sus binarios (`initdb`, `pg_ctl`) instalados |
| Herramientas de C++ de Microsoft | Las que pide Tauri en Windows |
| JDK 17 o 21 | **Solo** para compilar el celular con Gradle (Android), que vive en otro repositorio. **No uses el JDK 25** (el que trae Android Studio) |

**Levantar la aplicación**

```powershell
npm install
# src-tauri/.env con DATABASE_URL=postgres://usuario:clave@localhost:5432/pos_db  (no se sube a git)
npm run tauri dev
```

Las migraciones (`src-tauri/migrations`, hoy 001 a 098) se aplican solas al arrancar. **Haz un respaldo de la base antes de abrir una versión con migraciones nuevas.**

**Correr las pruebas**

```powershell
# Frontend: tipos y pruebas
npm.cmd exec -- tsc --noEmit
npm.cmd run test                       # vitest run

# Rust contra un PostgreSQL desechable (no toca tu base ni su servicio)
node scripts/probar-bd.mjs                              # todo
node scripts/probar-bd.mjs --no-fail-fast               # no se detiene en la primera falla
node scripts/probar-bd.mjs --lib                        # solo unitarias
node scripts/probar-bd.mjs --no-fail-fast --test sales_integration   # un archivo de pruebas
```

`scripts/probar-bd.mjs` crea un servidor PostgreSQL temporal en un puerto libre, con contraseña aleatoria, ejecuta `cargo test` con lo que le pases y lo borra al terminar. Busca los binarios en `PG_BIN` o en la versión más nueva de `Program Files\PostgreSQL`. Los argumentos van directo a `cargo test`.

Antes de entregar un cambio: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` (desde `src-tauri`), `tsc --noEmit` y las pruebas anteriores.

**Documentación útil:** `docs/MANUAL-USUARIO.md` (dueño del negocio), `docs/CONTRATO-VIAJE-INTEGRIDAD.md` (qué viaja entre celular, PC y relé), `docs/PROVEEDOR-PRODUCTOS.md`, `docs/CUENTAS-PAGINA-UNICA.md`, `docs/ESTADO-SINCRONIZACION.md`, `docs/NOMINA-AJUSTE-POR-EDICION.md` y `CHANGELOG.md`.

## Installation and Database Setup

Install frontend dependencies from the repository root:

```powershell
npm install
```

Create `src-tauri/.env` locally. Do not commit it. Development builds prefer this
branch-local configuration over the shared app configuration, so separate checkouts can
use different databases:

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
must be available to the compiler through `DATABASE_URL`, or the SQLx offline cache must
be refreshed with `cargo sqlx prepare` after updating queries.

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

Rust tests cover domain rules and selected integration flows for audit, inventory,
licensing, logging, Developer Mode, and monetary calculations. The repository also
contains integration-test targets for audit, inventory, and sales. The frontend package
provides a Vitest command and a TypeScript/build validation path.

No CI workflow or coverage configuration was found in the repository. Test counts,
coverage percentages, benchmarks, and release-readiness claims should therefore be
measured in the environment where they are needed rather than inferred from this README.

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
- The current ignore rules do not explicitly protect every environment-file name; verify
  Git status before publishing and add a local ignore rule for secret files when needed.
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

## Known Limitations and Roadmap

- The license gate is enforced in the user interface and is not tamper-proof DRM.
- A reproducible packaging, signing, update, and release process is not documented.
- CI and coverage reporting are not configured in the repository.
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

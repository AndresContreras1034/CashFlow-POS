# Documento de arquitectura de software (SAD): CashFlow POS

Versión en borrador, 20 de diciembre de 2026. Los diagramas usan Mermaid.

## 1. Propósito y alcance

Describe el sistema completo: la aplicación de escritorio del negocio (PC), la aplicación Android de los vendedores de ruta y el intercambio de archivos entre ambas por Google Drive. El PC vive en la línea principal del repositorio; el celular, en una línea aparte que no se une a ella.

## 2. Requisitos que dan forma a la arquitectura

| Requisito | Consecuencia en el diseño |
|---|---|
| El vendedor trabaja sin señal | El celular tiene su propia base (SQLite) y sincroniza cuando puede |
| El PC puede estar apagado | El intercambio es por archivos en Drive, no por conexión directa entre equipos |
| Hay celulares sin servicios de Google (p. ej. Huawei) | El celular no usa la app de Drive ni el inicio de sesión de Google |
| Sin servidor propio ni costo mensual | Un Google Apps Script en la cuenta del negocio hace de puente |
| Una jornada no puede alterarse | Cada jornada va firmada (Ed25519) y el PC solo acepta celulares vinculados |
| Reenviar no puede duplicar ventas | Cada jornada tiene `export_id` y cada venta una clave de idempotencia |

## 3. Contexto

```mermaid
flowchart TB
  V([Vendedor de ruta]) --> M[App móvil Android]
  A([Administrador]) --> P[CashFlow POS en el PC]
  M <-- HTTPS --> S[Apps Script del negocio]
  S <--> D[(Drive: CashFlow-Sync)]
  P <-- carpeta local --> G[Drive para escritorio]
  G <--> D
  M -. envío manual de respaldo .-> A
```

## 4. Contenedores

```mermaid
flowchart TB
  subgraph Celular
    UI[Interfaz React en WebView] --> SVC[Servicios TypeScript]
    SVC --> DB[(SQLite)]
    SVC --> RS[Núcleo Rust / Tauri: firma]
    SVC --> KT[Plugin Kotlin: carpeta local, alternativa]
    RS --> KEY[(Clave privada en no_backup)]
  end
  subgraph Google
    GS[Apps Script doPost] --> FOLDER[(CashFlow-Sync)]
  end
  subgraph PC
    DESK[App Tauri: React + Rust] --> PG[(PostgreSQL)]
    DESK --> LOCAL[(Copia local de CashFlow-Sync)]
  end
  SVC -- list / read / write --> GS
  LOCAL <--> FOLDER
```

## 5. Aplicación móvil

### 5.1 Componentes

```mermaid
flowchart LR
  Gate[WorkerSetupGate: registro] --> Login[LoginGate: PIN] --> Router[Pantallas]
  Router --> Vender & Inventario & Historial & Visitas & Jornada
  Jornada --> Card[SyncFolderCard]
  Card --> Sync[driveSync.service]
  Sync --> Port{{SyncFolder: list / read / write}}
  Port --> Link[driveLink: HTTPS al script]
  Sync --> App[mobileApp.service] --> Db[mobileDb]
```

`SyncFolder` es la frontera clave: la lógica de cola, descarga, avances y rechazos solo conoce `list / read / write`, no el HTTPS del script. El selector de carpetas de Android se quitó: la conexión directa es el único camino automático y el envío manual del archivo queda como respaldo.

### 5.2 Modelo de datos (SQLite)

```mermaid
erDiagram
  products {
    int id PK
    text barcode UK
    text name
    int price
  }
  sales {
    int id PK
    text idempotency_key UK
    text data "JSON de la venta"
  }
  customers {
    text id PK "número de cliente del PC o store-..."
    text name
    text address
    text city
    real latitude
    real longitude
    int is_active
    text created_by
  }
  visits {
    text worker_id PK
    text customer_id PK, FK
    text report_date PK
    text outcome
    text no_sale_reason
  }
  snapshots {
    int id PK
    text payload "inventario recibido"
  }
  exports {
    int id PK
    text workdays "JSON de jornadas"
    text sent_sales
    text sent_reports
  }
  shifts {
    int export_row FK
    int position
    text shift_id
    text export_id
    int sales
    int amount
  }
  sent_sales {
    int sale_id PK
    text shift_id
    int export_row FK
  }
  sent_reports {
    text key PK
    int export_row FK
  }
  meta {
    text key PK
    text value
  }
  customers ||--o{ visits : recibe
  exports ||--o{ shifts : resume
  exports ||--o{ sent_sales : marca
  exports ||--o{ sent_reports : marca
  sales ||--o| sent_sales : "enviada en"
```

`shifts`, `sent_sales` y `sent_reports` son resúmenes que mantienen los disparadores a partir de `exports`. Las migraciones se numeran con `user_version` y nunca se editan una vez publicadas. El perfil del vendedor, la cola de envío y el estado de sincronización viven en el almacenamiento local de la WebView.

## 6. Contrato de intercambio

```text
CashFlow-Sync/
  inventario/Inventario_*.json                      PC -> celular
  inventario/por_vendedor/<id>/Inventario_*.json    PC -> celular (tiene prioridad)
  configuracion/<id>/Configuracion_*.json           PC -> celular
  jornadas/<id>/Jornada_<id>_<fecha>_<huella>.json  celular -> PC (firmada)
  jornadas/<id>/Perfil_<id>.json                    celular -> PC (el escáner lo ignora)
  avances/Avance_<id>.json                          entre celulares: ventas sin cerrar
  procesadas/<id>/<AAAA-MM>/                        PC
  rechazadas/<id>/  + <archivo>.motivo.txt          PC -> celular
```

El puente acepta `list`, `read` y `write` con una clave compartida; `write` solo permite `jornadas` y `avances`. El formato de la jornada y de la firma está en `FIRMA-JORNADAS.md` (línea del PC).

## 7. Vistas de ejecución

### 7.1 Registro

```mermaid
sequenceDiagram
  participant V as Vendedor
  participant M as Celular
  participant S as Script
  V->>M: nombre completo
  M->>S: list configuracion
  alt el PC ya creó al vendedor con ese nombre
    M->>M: adopta su ID
  else no existe
    M->>S: list jornadas
    M->>S: write Perfil del siguiente ID libre
  end
```

### 7.2 Vuelta de sincronización

Se dispara al abrir la app, al volver la red, al volver a la app, al cerrar la jornada y cada hora con la app abierta.

```mermaid
sequenceDiagram
  participant M as Celular
  participant S as Script
  participant P as PC
  M->>S: comprobar identidad (configuracion)
  M->>S: leer inventario y configuración
  M->>S: publicar y leer avances
  M->>S: subir jornadas en cola
  M->>S: leer rechazos de lo no confirmado
  P->>P: importa las jornadas cuando está prendido
  P->>S: (por Drive) publica inventario con applied_shift_ids
```

### 7.3 Firma, vinculación y rechazo

```mermaid
sequenceDiagram
  participant M as Celular
  participant D as Drive
  participant P as PC
  participant A as Administrador
  M->>D: jornada firmada
  D->>P: escáner
  alt celular vinculado
    P->>D: mueve a procesadas
  else no vinculado, clave distinta o revocado
    P->>A: muestra la huella
    A->>P: compara y vincula, o rechaza
    P->>D: rechazadas + motivo
    M->>D: lee el motivo y ofrece Reenviar
  end
```

## 8. Seguridad

| Amenaza | Control | Límite conocido |
|---|---|---|
| Jornada alterada | Firma Ed25519 y vinculación por huella | El administrador debe comparar la huella |
| Uso del celular por otra persona | PIN de cuatro dígitos; si se olvida, se restablece con el archivo de configuración o con un permiso del día puesto por el administrador en Drive | No cifra los datos |
| Acceso a la carpeta de Drive | Clave compartida del script | Quien tenga la clave o el APK puede leer `CashFlow-Sync` y escribir jornadas; la clave es la misma para todos |
| Pérdida del celular | Respaldo comprimido; revocar el vínculo | La clave de firma no se respalda |

Para revocar el acceso: borrar la propiedad `KEY` del script, ejecutar `configurar` y distribuir un APK con el código nuevo.

## 9. Despliegue y compilación

- PC: instalador de Windows con actualizador firmado; Drive para escritorio sincronizando `CashFlow-Sync`.
- Script: publicado como aplicación web, se ejecuta como el dueño, acceso anónimo.
- Celular: APK `arm64` instalado a mano. Hoy es de depuración (firma de depuración); cambiar la firma obliga a desinstalar y a vincular de nuevo.
- El código de conexión se inyecta al compilar desde `.env.local` (`VITE_DRIVE_CODE`), que no se versiona.
- Requiere Java 21; en Windows sin Modo de desarrollador hay que copiar la librería nativa y empaquetar con Gradle.

## 10. Decisiones de arquitectura

| # | Decisión | Motivo | Se descartó |
|---|---|---|---|
| 1 | Intercambio por archivos en Drive | Funciona con el PC apagado y sin servidor | Servidor o Supabase (otra cuenta y cambios en el PC) |
| 2 | Puente con Apps Script | Sirve sin servicios de Google en el celular y sin verificación de OAuth | Selector de carpetas (no ofrece Drive en Huawei); OAuth directo (permiso restringido) |
| 3 | Puerto `SyncFolder` | Cambiar de transporte sin tocar la lógica | Lógica ligada a Android |
| 4 | El ID del PC manda | Las tiendas están asignadas a ese ID | Generar siempre IDs en el celular |
| 5 | Reglas `@media` generadas para navegadores sin `@container` | WebView antiguas | Mantener dos hojas de estilo a mano |

## 11. Riesgos y deuda técnica

- El registro y la sincronización no se han validado por completo en un Huawei real.
- Las WebView antiguas tampoco entienden `color-mix()`: algunos fondos suaves pueden faltar.
- Dos celulares registrados a la vez pueden competir por un ID; se reintenta, pero no es una reserva atómica.
- El permiso para restablecer el PIN solo sirve con la conexión directa y depende de que el administrador confirme quién lo pide.
- Cuotas de Apps Script: no se ha medido el comportamiento con muchos vendedores.
- La pantalla no sincroniza con la aplicación cerrada.
- Al desactivar un trabajador, su `configuracion/<id>/` queda en Drive: un celular que se registre con ese nombre tomaría ese ID.

## 12. Aplicación de escritorio (PC)

Verificado contra el código y la base local (migración 058). Lo no comprobado va marcado [sin verificar].

### 12.1 Contexto y contenedores

El computador **no vende**: recibe, revisa y administra lo que los vendedores hacen con el celular. Las ventas llegan como *jornadas* (archivos JSON firmados).

```mermaid
flowchart LR
  Admin([Administrador]) --> UI
  subgraph PC[Equipo del administrador]
    UI[Interfaz React 19 + Vite + TypeScript]
    BE[Backend Rust - Tauri 2]
    DB[(PostgreSQL local)]
    UI -- invoke --> BE
    BE -- sqlx --> DB
  end
  BE -- carpeta local --> GD[Google Drive para escritorio]
  GD <-- sincroniza --> Cel([Celulares de vendedores])
  BE -- ESC/POS o impresora Windows --> Imp[Impresora de tickets]
  BE -- SMTP --> Mail[Correo Gmail - opcional]
  BE -- carpeta --> Resp[Carpeta de respaldos / copia externa]
  BE -- HTTPS --> Upd[Actualizador de Tauri - releases]
  BE -- HTTPS --> IA[Asesor de IA - opcional]
```

| Contenedor | Tecnología | Notas |
|---|---|---|
| Interfaz | React 19, Vite 7, TypeScript estricto, vitest | Rutas con carga diferida y `ErrorBoundary` global y por pantalla |
| Backend | Rust, Tauri 2, sqlx 0.8 | Comandos `#[tauri::command]` agrupados por módulo |
| Base de datos | PostgreSQL (puerto configurable) | 58 migraciones solo hacia adelante, aplicadas al abrir |
| Drive | Carpeta local sincronizada por Drive para escritorio | La app **no habla con la API de Google**: lee y escribe archivos (`SyncTransport`) |
| Impresora | Módulo `billing/printer` | **[sin verificar]** el detalle del protocolo |
| Correo | `lettre` (SMTP/TLS) | Solo avisos y envío de respaldos |
| Actualizador | `tauri-plugin-updater` | Firmado con clave de actualización (fuera del repo) |

### 12.2 Componentes del backend

Dependencias reales entre módulos (`crate::modules::…`):

```mermaid
flowchart TD
  auth --> audit
  backup --> audit & auth
  billing --> sales & settings
  commercial_calendar --> audit
  customers --> audit
  debts --> audit
  drive_sync --> audit & auth & sales
  field_team --> audit & auth & drive_sync & sales
  inventory --> audit & backup & billing
  licensing --> audit
  reports --> debts & inventory & sales
  sales --> audit & auth & inventory
  settings --> audit
  stocktake --> audit & inventory
  suppliers --> audit & debts & inventory
  audit --> auth & developer & inventory
```

Nota de deuda: hay ciclos entre `audit`↔`auth`, `audit`↔`inventory`, `sales`↔`inventory` e `inventory`↔`billing`/`backup`; funcionan, pero conviene aislar tipos compartidos.

| Módulo | Responsabilidad |
|---|---|
| `sales` | Ventas, anulación, importación de jornadas (`workday_import`), firma y dispositivos (`workday_devices`) |
| `inventory` | Productos, variantes, movimientos (kardex), importación Excel, etiquetas |
| `stocktake` | Toma de inventario por conteo |
| `customers` / `debts` / `suppliers` | Clientes y mapa; cuentas por pagar; proveedores y listas de compra |
| `field_team` | Trabajadores, tiendas asignadas, ausencias |
| `drive_sync` | Escaneo, publicación, limpieza y transporte de la carpeta de Drive |
| `backup` | Respaldos (pg_dump), cifrado, retención, correo, restauración, prueba de restauración semanal |
| `licensing` | Licencia por instalación (perpetua o alquiler) |
| `auth`, `audit`, `settings`, `reports`, `billing`, `commercial_calendar`, `developer` | Sesión y usuarios; bitácora; ajustes; informes; tickets e impresión; calendario comercial; utilidades de desarrollo |

### 12.3 Modelo de datos (PostgreSQL)

58 migraciones; 45 tablas de aplicación. Todos los importes son enteros (`bigint`, unidad menor). Se parte por dominios.

#### 12.3.1 Catálogo e inventario

```mermaid
erDiagram
  categories ||--o{ products : "category_id"
  products ||--o{ product_variants : "product_id"
  product_variants ||--o{ inventory_movements : "variant_id"
  categories ||--o{ stocktakes : "category_id"
  stocktakes ||--o{ stocktake_lines : "stocktake_id"
  product_variants ||--o{ stocktake_lines : "variant_id"
  categories { int id PK  varchar name  bool is_active }
  products { int id PK  int category_id FK  varchar name  varchar brand  bool is_active }
  product_variants { int id PK  int product_id FK  jsonb attributes  varchar sku  varchar barcode  bigint price  bigint cost  int stock  int stock_min  bool allow_negative }
  inventory_movements { int id PK  int variant_id FK  enum movement_type  int quantity  int stock_before  int stock_after  enum reason  int sale_id FK  uuid idempotency_key }
  stocktakes { int id PK  int category_id FK  enum status }
  stocktake_lines { int id PK  int stocktake_id FK  int variant_id FK  int expected_stock  int counted_stock }
```

`inventory_movements.idempotency_key` (migración 055, índice único parcial) evita aplicar dos veces una entrada o salida manual repetida.

#### 12.3.2 Ventas y caja

```mermaid
erDiagram
  customers ||--o{ sales : "customer_id"
  cash_sessions ||--o{ sales : "cash_session_id"
  cash_sessions ||--o{ cash_movements : "session_id"
  sales ||--o{ cash_movements : "sale_id"
  sales ||--|{ sale_items : "sale_id"
  sales ||--o{ sale_payments : "sale_id"
  product_variants ||--o{ sale_items : "variant_id"
  sales ||--o{ inventory_movements : "sale_id"
  cash_sessions ||--o| cash_session_reports : "session_id"
  sales { int id PK  int customer_id FK  int cash_session_id FK  bigint subtotal  bigint tax  bigint discount  bigint total  enum status  uuid idempotency_key  timestamptz voided_at }
  sale_items { int id PK  int sale_id FK  int variant_id FK  int quantity  bigint unit_price  bigint unit_cost }
  sale_payments { int id PK  int sale_id FK  enum method  bigint amount }
  cash_sessions { int id PK }
  cash_movements { int id PK  int session_id FK  int sale_id FK }
  customers { int id PK  varchar name  varchar document_number  float latitude  float longitude  bool is_active }
```

Nota: `cash_sessions`/`cash_movements` existen en la base, pero el PC no lleva caja (la lleva el celular). Se conservan por historia **[sin verificar]** si alguna pantalla actual aún los usa.

#### 12.3.3 Jornadas, firma, equipo y rutas

```mermaid
erDiagram
  workday_sales_imports ||--o{ imported_workday_sales : "device_id"
  sales ||--o| imported_workday_sales : "sale_id"
  workday_sales_imports ||--o{ workday_visits : "device_id"
  workday_sales_imports ||--o{ workday_sale_dismissals : "device_id"
  customers ||--o{ workday_visits : "customer_id"
  customers ||--o{ workday_customers : "customer_id"
  customers ||--o| route_assignments : "customer_id"
  field_workers ||--o{ route_assignments : "worker_id"
  field_workers ||--o{ field_absences : "worker_id"
  workday_sales_imports { bigint id PK  text device_id  text export_id  text shift_id  text worker_id  text payload_sha256  text signature_status  text device_fingerprint  jsonb payload }
  imported_workday_sales { text device_id PK  text source_sale_id PK  int sale_id FK  text source_export_id }
  workday_visits { text device_id PK  text visit_id PK  int customer_id FK  text outcome  text no_sale_reason }
  workday_devices { text device_id PK  text public_key  text fingerprint  timestamptz paired_at  timestamptz revoked_at }
  workday_sync_policy { int id PK  bool require_signature }
  field_workers { text id PK  varchar name  bool is_active }
  route_assignments { int customer_id PK  text worker_id FK }
  field_absences { text worker_id PK  date day PK }
```

Nota: `workday_devices` y `workday_sync_policy` no tienen FK hacia otras tablas; se relacionan por `device_id` y por política global.

#### 12.3.4 Deudas, proveedores y compras

```mermaid
erDiagram
  debts ||--o{ debt_payments : "debt_id"
  suppliers ||--o{ supplier_variants : "supplier_id"
  product_variants ||--o{ supplier_variants : "variant_id"
  suppliers ||--o{ supplier_categories : "supplier_id"
  categories ||--o{ supplier_categories : "category_id"
  purchase_lists ||--|{ purchase_list_items : "list_id"
  suppliers ||--o{ purchase_list_items : "supplier_id"
  product_variants ||--o{ purchase_list_items : "variant_id"
  debts { int id PK  varchar creditor_name  bigint original_amount  date due_on  uuid idempotency_key  timestamptz voided_at }
  debt_payments { int id PK  int debt_id FK  bigint amount  date paid_on  uuid idempotency_key }
  suppliers { int id PK  varchar name  int lead_time_days  bool is_active }
  supplier_variants { int id PK  int supplier_id FK  int variant_id FK  bigint last_cost  bool is_preferred }
  purchase_lists { int id PK  varchar status  timestamptz received_at }
  purchase_list_items { int id PK  int list_id FK  int variant_id FK  int supplier_id FK  int quantity  int received_quantity  bigint received_unit_cost }
```

#### 12.3.5 Sistema: usuarios, auditoría, respaldo, Drive, licencia

```mermaid
erDiagram
  backup_history ||--o{ backup_deliveries : "backup_id"
  backup_history ||--o{ backup_restore_checks : "backup_id (SET NULL)"
  app_users { int id PK  varchar username  text password_hash  bool is_active  timestamptz last_login_at }
  audit_events { bigint id PK  timestamptz created_at  uuid correlation_id  enum category  enum module  text action  enum outcome  text actor  text entity_type  text entity_id  jsonb changes }
  license_state { smallint id PK  text installation_id  text license_file }
  backup_history { int id PK  varchar status  varchar file_name  bigint size_bytes  varchar sha256  bool encrypted  bigint last_migration }
  backup_restore_checks { int id PK  int backup_id FK  timestamptz checked_at  bool ok  text error_message }
  drive_sync_settings { int id PK  text root_dir  bool publish_daily  text publish_time  bool publish_pending }
  drive_sync_files { text relative_path PK  text sha256 PK  text state  text error }
  drive_publish_targets { text target PK }
```

Tablas de configuración de una sola fila (`id = 1`): `app_settings`, `ai_settings`, `backup_settings`, `backup_recipients`, `license_state`, `drive_sync_settings`, `workday_sync_policy`. También `commercial_events`, `inventory_snapshots`, `ai_advice_daily`.

### 12.4 Secuencias

#### 12.4.1 Publicar inventario y configuración

```mermaid
sequenceDiagram
  participant E as Evento (guardar trabajador, asignar tienda, activar Drive, diario, "Publicar ahora")
  participant P as drive_sync::publish
  participant DB as PostgreSQL
  participant D as Carpeta de Drive
  E->>P: request_publish / publish_all
  P->>DB: publish_pending = TRUE
  P->>DB: snapshot de inventario + trabajadores activos + negocio
  P->>P: construir salidas (hash por contenido)
  P->>D: escribir solo lo que cambió (atómico: .tmp + rename)
  P->>D: rotar a archivo/ (conserva 7) y limpiar vencidos
  alt todo bien
    P->>DB: publish_pending = FALSE, registrar resultado
  else falla (Drive cerrado)
    P->>DB: publish_pending = TRUE
    Note over P: el hilo de fondo reintenta cada 15 min y al abrir
  end
```

Salidas: `inventario/` (general y `por_vendedor/<id>`) y `configuracion/<id>/Configuracion_<fecha>_<slug>.json`. Los trabajadores dados de baja dejan de publicarse; su carpeta no se borra.

#### 12.4.2 Escanear e importar una jornada

```mermaid
sequenceDiagram
  actor A as Administrador
  participant S as drive_sync::scanner
  participant D as Carpeta jornadas/
  participant I as sales::workday_import
  participant DB as PostgreSQL
  A->>S: "Traer de Drive" (o revisión automática)
  S->>D: listar *.json exactos (ignora .tmp)
  S->>S: leer, hash, validar y registrar en drive_sync_files
  S-->>A: lista "Revisa antes de agregar"
  A->>I: aprobar
  I->>I: verificar firma y vinculación
  I->>DB: transacción: ventas, ítems, movimientos, visitas, clientes nuevos
  I->>DB: workday_sales_imports + imported_workday_sales (dedupe)
  alt aceptada
    I->>D: mover a procesadas/
  else rechazada
    I->>D: mover a rechazadas/ + archivo de motivo
  end
```

Idempotencia: la clave `(device_id, source_sale_id)` impide duplicar una venta; la misma jornada reenviada se reconoce por su hash. El movimiento a *procesadas/rechazadas* es atómico y verificado (`move_verified`); rechaza enlaces simbólicos y *junctions*.

#### 12.4.3 Vinculación y firma

```mermaid
sequenceDiagram
  participant C as Celular
  participant PC as sales::workday_devices
  actor A as Administrador
  C->>PC: jornada firmada (Ed25519) con clave pública
  PC->>PC: ¿dispositivo vinculado?
  alt no vinculado
    PC-->>A: "Vincular este celular (huella …)"
    A->>A: comparar huella con la del celular
    A->>PC: vincular (guarda public_key y huella)
  end
  PC->>PC: verificar firma sobre el contenido canónico
  PC->>PC: signature_status = firmada / sin firma / inválida / revocada
```

Con Drive activo la política `require_signature` se enciende sola (al activar Drive y por migración 056 en equipos existentes). Un dispositivo revocado se rechaza.

#### 12.4.4 Rechazo

```mermaid
sequenceDiagram
  participant S as scanner / import
  participant D as Drive
  participant C as Celular
  S->>S: firma inválida, no vinculado, datos ilegibles o venta no importable
  S->>D: mover a rechazadas/ junto con el motivo
  C->>D: lee el motivo y se lo muestra al vendedor
  C->>D: tras vincular, reenvía el mismo archivo
  Note over S: las ventas con problemas parciales quedan en "Ventas por resolver" (workday_sale_dismissals para descartarlas)
```

### 12.5 Seguridad

| Tema | Cómo está resuelto |
|---|---|
| Usuarios | `app_users` con hash **Argon2id**; sesión cerrada tras 30 min sin actividad (interfaz). Solo administrador: no hay roles (decisión de producto) |
| Auditoría | `audit_events` con categoría, módulo, acción, resultado, actor y cambios; cada módulo escribe sus eventos |
| Firma de jornadas | Ed25519 (`ed25519-dalek`), huella por dispositivo, vinculación manual, revocación; firma obligatoria con Drive |
| Licencia | Ligada al identificador de instalación; verificación con clave pública incrustada (RSA/SHA-2); la privada vive fuera del repo |
| Respaldos | `pg_dump` verificado, cifrado opcional AES-256-GCM, contraseña en el almacén de credenciales de Windows (`keyring`), retención diaria/semanal/mensual, copia externa, correo opcional |
| Antes de migrar | Copia previa automática; si falla, **no se migra** (`pre_migration`). Se conservan 5 |
| Prueba de restauración | Semanal, en base temporal; el fallo se avisa en la interfaz y la bitácora |
| Datos sensibles | Contraseñas de correo e IA en el almacén de credenciales, no en la base **[sin verificar]** el de IA en detalle |
| Archivos de Drive | Escrituras atómicas, rechazo de enlaces, solo `.json` exacto |

Claves operativas (licencia y actualizador): un script cifra una copia de respaldo (`scripts/respaldar-claves.mjs`); falta que el administrador lo ejecute y guarde el archivo en dos lugares.

### 12.6 Despliegue

- Instalador de Windows generado con Tauri; actualización automática firmada desde los *releases*.
- PostgreSQL se instala aparte; la conexión se configura en el primer arranque.
- CI en `.github/workflows` (`ci.yml`; `release-rutas-pc.yml`). Compila con `SQLX_OFFLINE=true` y la caché `src-tauri/.sqlx`.
- Al abrir: conexión → copia previa si hay migraciones pendientes → migraciones → servicios de fondo (respaldos, publicación y escaneo de Drive).

### 12.7 Decisiones de arquitectura

1. **Sin servidor**: un solo equipo con PostgreSQL local; el celular se comunica por archivos en Drive (simple, sin exponer puertos, funciona sin internet propio).
2. **Transporte intercambiable** (`SyncTransport`): hoy carpeta local; permite otro medio sin tocar la lógica.
3. **Importes enteros** y movimientos de inventario como fuente de verdad (kardex).
4. **Migraciones solo hacia adelante** con copia previa obligatoria.
5. **Consultas `query!` verificadas en compilación**; lo nuevo usa `sqlx::query` en tiempo de ejecución para no regenerar la caché `.sqlx`.
6. **Idempotencia** con claves únicas parciales (ventas, deudas, pagos, movimientos manuales).
7. **Solo administrador**: sin roles ni autorización de supervisor en esta rama.

### 12.8 Riesgos y deuda conocida

- Pruebas de base de datos (`#[sqlx::test]`) fallan en este equipo por autenticación local; por eso las pruebas de integración de idempotencia, copia previa y restauración **no se han ejecutado contra Postgres**.
- Migraciones 055–058 aún no aplicadas en la base de uso real (se aplican al abrir la app).
- Falta una prueba de ciclo completo de sincronización y una de actualización de migraciones con datos.
- Ciclos entre módulos (sección 12.2) y archivos grandes por módulo.
- Claves de licencia y actualizador: respaldo cifrado pendiente de ejecutar.
- Cuatro avisos de dependencias sin mantenimiento (`zbus_names`, `zvariant`, `zvariant_derive` y otra).
- Las pantallas del manual no se han probado con la app abierta.

### 12.9 Contrato celular ↔ PC (observaciones para entregar)

- El ID de trabajador lo define el PC y es único sin distinguir mayúsculas, tildes ni espacios; si se repite se numera (`ana-2`). El celular debe tomar el ID de `Configuracion_*.json`, no derivarlo del nombre.
- Una jornada con ID que solo difiere en mayúsculas/espacios/ceros de uno existente se avisa, pero no se rechaza: crearía otro vendedor.
- Solo se aceptan archivos `.json` exactos; los temporales deben terminar en `.tmp` y escribirse completos antes del renombre.
- Con firma obligatoria, un celular no vinculado o con firma inválida se rechaza con motivo en `rechazadas/`.

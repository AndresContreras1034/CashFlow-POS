//! Carga de demostración: ~30 tiendas «Demo · …» con ubicación, asignadas al trabajador «Andres»,
//! con agenda semanal (lunes/miércoles/viernes = vendedor; martes/jueves = entregador con entregas).
//!
//! Uso (solo PostgreSQL local, puerto 5433; lee DATABASE_URL de src-tauri/.env y NO la imprime):
//!   seed_tiendas_andres            crea lo que falte (idempotente: repetirlo no duplica)
//!   seed_tiendas_andres --borrar   deshace todo lo «Demo · » (anula ventas demo, quita agenda/rutas/roles,
//!                                  desvincula y desactiva; los clientes no se borran en la app: quedan inactivos)
//!
//! Todo pasa por los servicios del propio PC (auditoría, resumen diario, stock) y no toca nada que no
//! sea «Demo · ». Cada paso es atómico y repetible; un fallo a medias se arregla repitiendo el comando.
// Script de datos de demostración: las tuplas largas de sus consultas son locales.
#![allow(clippy::type_complexity)]

use std::path::PathBuf;

use chrono::{Datelike, Duration, Local, NaiveDate};
use pos_lib::modules::{
    agenda::{day_roles, plan::AgendaItemInput, service as agenda},
    customers::{
        dto::{CreateCustomerDto, SetCustomerActiveDto},
        service as customers,
    },
    deliveries::service::{self as deliveries, SaveDriverDto, SaveRouteDto},
    field_team::service as field_team,
    sales::{
        dto::{CreateSaleDto, CreateSaleItemDto, CreateSalePaymentDto, VoidSaleDto},
        models::{PaymentMethod, SaleStatus},
        service as sales,
    },
};
use sqlx::{postgres::PgPoolOptions, PgPool};
use url::Url;
use uuid::Uuid;

const PREFIX: &str = "Demo · ";
const DRIVER_NAME: &str = "Demo · Andres entregador";
const ROUTE_TUE: &str = "Demo · Martes Andres";
const ROUTE_THU: &str = "Demo · Jueves Andres";
const ACTOR: &str = "seed-demo";

/// Una fila de `worker_agenda_items`: id, tipo, tienda, texto y si está activa.
type AgendaRow = (Uuid, String, Option<i32>, Option<String>, bool);
/// Clave base de idempotencia de las ventas demo (los 4 últimos bytes = índice de tienda).
const SALE_KEY_BASE: u128 = 0x5eed_da7a_0000_4000_8000_0000_0000_0000;

/// (nombre, tipo de negocio, barrio, dirección)
const STORES: [(&str, &str, &str, &str); 30] = [
    ("Tienda La Esperanza", "Tienda de barrio", "Kennedy Central", "Cra 78 # 38 Sur-12"),
    ("Miscelánea El Progreso", "Miscelánea", "Patio Bonito", "Cl 38 Sur # 87-40"),
    ("Supermercado Los Andes", "Minimercado", "Castilla", "Cra 80 # 8-25"),
    ("Tienda Doña Rosa", "Tienda de barrio", "Timiza", "Cl 42 Sur # 72-18"),
    ("Papelería y Dulces Mary", "Papelería", "Marsella", "Cl 6 # 69-33"),
    ("Tienda El Vecino", "Tienda de barrio", "Bosa Centro", "Cra 80 # 65 Sur-09"),
    ("Cigarrería La 80", "Cigarrería", "Boyacá Real", "Cra 77 # 70-52"),
    ("Minimercado San José", "Minimercado", "Engativá Centro", "Cl 71 # 73-14"),
    ("Tienda Los Hermanos", "Tienda de barrio", "Santa Rita", "Cra 100 # 64-27"),
    ("Panadería y Tienda Don Luis", "Panadería", "Fontibón", "Cl 17 # 99-31"),
    ("Miscelánea La Económica", "Miscelánea", "Carvajal", "Cl 36 Sur # 62-08"),
    ("Tienda El Paisa", "Tienda de barrio", "Ciudad Montes", "Cra 39 # 8 Sur-45"),
    ("Droguería y Variedades Sol", "Variedades", "Puente Aranda", "Cl 13 # 48-20"),
    ("Tienda La Bendición", "Tienda de barrio", "Muzú", "Cra 52 # 41 Sur-17"),
    ("Autoservicio El Ahorro", "Minimercado", "Tunjuelito", "Cl 52 Sur # 24-66"),
    ("Tienda Villa Luz", "Tienda de barrio", "Villa Luz", "Cra 74 # 66-11"),
    ("Kiosco Dulce Rincón", "Kiosco", "Quirigua", "Cl 80 # 92-40"),
    ("Tienda Doña Marta", "Tienda de barrio", "Britalia", "Cra 18 # 161-23"),
    ("Miscelánea Nueva Esperanza", "Miscelánea", "Tintal", "Cra 90 # 6-58"),
    ("Cigarrería El Bosque", "Cigarrería", "El Tunal", "Cl 48 Sur # 23-35"),
    ("Supertienda La 40", "Minimercado", "Rafael Uribe", "Cra 40 # 28 Sur-14"),
    ("Tienda San Judas", "Tienda de barrio", "Restrepo", "Cl 18 Sur # 19-07"),
    ("Papelería El Estudiante", "Papelería", "Santa Isabel", "Cl 3 # 27-45"),
    ("Tienda La Mejor", "Tienda de barrio", "Ciudad Bolívar", "Cra 18 L # 70 Sur-22"),
    ("Minimercado El Triunfo", "Minimercado", "Perdomo", "Cl 69 Sur # 68-31"),
    ("Tienda Villa Andrea", "Tienda de barrio", "Calandaima", "Cra 78 K # 38 Sur-60"),
    ("Miscelánea Los Ángeles", "Miscelánea", "Alquería", "Cra 50 # 36 Sur-19"),
    ("Tienda El Gran Surtido", "Tienda de barrio", "Venecia", "Cl 48 Sur # 52-12"),
    ("Cigarrería Don Pepe", "Cigarrería", "Samper Mendoza", "Cra 26 # 20-33"),
    ("Tienda Nuevo Horizonte", "Tienda de barrio", "Lucero", "Cl 66 Sur # 18 B-40"),
];

/// Días de visita de venta (1 = lunes) y los índices de tienda de cada uno.
const SELL_DAYS: [(i16, &[usize]); 3] = [
    (1, &[0, 1, 2, 3, 4, 5, 6, 7]),
    (3, &[8, 9, 10, 11, 12, 13, 14]),
    (5, &[15, 16, 17, 18, 19, 20, 21]),
];
/// Días de entrega (2 = martes, 4 = jueves) y las tiendas (algunas también se visitan otro día).
const DELIVER_DAYS: [(i16, &str, &[usize]); 2] = [
    (2, ROUTE_TUE, &[22, 23, 24, 25, 26]),
    (4, ROUTE_THU, &[27, 28, 29, 1, 9, 16]),
];
/// Variantes existentes con buen stock (id, cantidad base): se eligen 1-3 por entrega.
const VARIANTS: [i32; 6] = [59, 84, 110, 26, 86, 67];

type Res<T> = Result<T, Box<dyn std::error::Error>>;

fn err<E: std::fmt::Debug>(what: &str) -> impl FnOnce(E) -> String + '_ {
    move |e| format!("{what}: {e:?}")
}

/// Próxima fecha (hoy incluido) con el día de semana dado (1 = lunes).
fn next_weekday(from: NaiveDate, weekday: i16) -> NaiveDate {
    let diff = (i64::from(weekday) - i64::from(from.weekday().number_from_monday())).rem_euclid(7);
    from + Duration::days(diff)
}

/// Ubicación determinista alrededor de Bogotá suroccidental (misma zona que los clientes existentes).
fn location(index: usize) -> (f64, f64) {
    let i = index as f64 + 1.0;
    let angle = i * 2.399_963; // ángulo áureo: reparte sin cruces
    let radius = 0.030 * (i / 30.0).sqrt(); // ≈ 3,3 km máx.
    let lat = 4.610 + radius * angle.sin();
    let lon = -74.130 + radius * angle.cos();
    ((lat * 1e6).round() / 1e6, (lon * 1e6).round() / 1e6)
}

fn phone(index: usize) -> String {
    format!("300 000 {:04}", index + 1)
}

async fn find_andres(pool: &PgPool) -> Res<String> {
    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM field_workers WHERE is_active AND lower(btrim(name)) = 'andres'")
        .fetch_all(pool)
        .await?;
    match ids.as_slice() {
        [one] => Ok(one.clone()),
        [] => Err("No hay un trabajador activo llamado «Andres»: no se inventa uno.".into()),
        many => Err(format!("Hay {} trabajadores «Andres» activos; no se elige uno al azar.", many.len()).into()),
    }
}

async fn demo_customer_ids(pool: &PgPool) -> Res<Vec<(i32, String)>> {
    Ok(sqlx::query_as("SELECT id, name FROM customers WHERE name LIKE 'Demo · %' ORDER BY id")
        .fetch_all(pool)
        .await?)
}

async fn route_id(pool: &PgPool, name: &str) -> Res<Option<i32>> {
    Ok(sqlx::query_scalar("SELECT id FROM delivery_routes WHERE lower(btrim(name)) = lower($1)")
        .bind(name)
        .fetch_optional(pool)
        .await?)
}

async fn driver_id(pool: &PgPool) -> Res<Option<i32>> {
    Ok(sqlx::query_scalar("SELECT id FROM delivery_drivers WHERE lower(btrim(name)) = lower($1)")
        .bind(DRIVER_NAME)
        .fetch_optional(pool)
        .await?)
}

/// Visitas actuales de un día como entradas editables (para no perder lo que ya tiene el trabajador).
async fn current_day(pool: &PgPool, worker: &str, weekday: i16) -> Res<Vec<AgendaItemInput>> {
    let rows: Vec<AgendaRow> = sqlx::query_as(
        "SELECT id, kind, store_id, text, active FROM worker_agenda_items
         WHERE worker_id = $1 AND weekday = $2 ORDER BY position, id",
    )
    .bind(worker)
    .bind(weekday)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, kind, store_id, text, active)| AgendaItemInput { id: Some(id), kind, store_id, text, active })
        .collect())
}

async fn crear(pool: &PgPool) -> Res<()> {
    let worker = find_andres(pool).await?;
    let today = Local::now().date_naive();

    // 1) Tiendas (por nombre: idempotente) + asignación a Andres.
    let mut ids = Vec::with_capacity(STORES.len());
    let mut created = 0;
    for (index, (name, kind, barrio, address)) in STORES.iter().enumerate() {
        let full = format!("{PREFIX}{name}");
        let existing: Option<(i32, bool)> = sqlx::query_as("SELECT id, is_active FROM customers WHERE name = $1")
            .bind(&full)
            .fetch_optional(pool)
            .await?;
        let id = match existing {
            Some((id, active)) => {
                if !active {
                    customers::set_customer_active(pool, id, SetCustomerActiveDto { is_active: true, updated_by: Some(ACTOR.into()) })
                        .await
                        .map_err(err("reactivar tienda"))?;
                }
                id
            }
            None => {
                let (lat, lon) = location(index);
                let customer = customers::create_customer(
                    pool,
                    CreateCustomerDto {
                        name: full,
                        document_type: None,
                        document_number: None,
                        phone: Some(phone(index)),
                        email: None,
                        address: Some(format!("{address}, {barrio}, Bogotá")),
                        latitude: Some(lat),
                        longitude: Some(lon),
                        notes: Some(format!("Tipo de negocio: {kind}. Dato de demostración (Demo ·).")),
                        created_by: Some(ACTOR.into()),
                    },
                )
                .await
                .map_err(err("crear tienda"))?;
                created += 1;
                customer.id
            }
        };
        field_team::assign_store(pool, id, Some(worker.clone())).await.map_err(err("asignar tienda"))?;
        ids.push(id);
    }
    println!("Tiendas Demo: {} (nuevas: {created}), asignadas a {worker}.", ids.len());

    // 2) Entregador vinculado a Andres + rutas martes/jueves con sus paradas.
    let driver = match driver_id(pool).await? {
        Some(id) => id,
        None => deliveries::save_driver(
            pool,
            SaveDriverDto {
                id: None,
                name: DRIVER_NAME.into(),
                phone: None,
                vehicle: Some("Moto".into()),
                notes: Some("Dato de demostración (Demo ·).".into()),
                is_active: true,
            },
        )
        .await
        .map_err(err("crear entregador"))?
        .id,
    };
    agenda::link_driver(pool, driver, Some(worker.clone())).await.map_err(err("vincular entregador"))?;

    // 3) Rol por día: lunes/miércoles/viernes vendedor; martes/jueves entregador.
    for (weekday, _) in SELL_DAYS {
        day_roles::set_day_role(pool, &worker, weekday, Some("seller"), |_| 0).await.map_err(err("rol vendedor"))?;
    }
    for (weekday, ..) in DELIVER_DAYS {
        day_roles::set_day_role(pool, &worker, weekday, Some("deliverer"), |_| 0).await.map_err(err("rol entregador"))?;
    }

    // 4) Agenda de venta: lo que ya tenía el día + las visitas demo que falten.
    for (weekday, stores) in SELL_DAYS {
        let mut items = current_day(pool, &worker, weekday).await?;
        for &s in stores {
            if !items.iter().any(|i| i.store_id == Some(ids[s])) {
                items.push(AgendaItemInput { id: None, kind: "visit".into(), store_id: Some(ids[s]), text: None, active: true });
            }
        }
        agenda::save_day(pool, &worker, weekday, items).await.map_err(err("guardar agenda"))?;
    }

    // 5) Rutas de entrega y entregas pendientes (ventas pequeñas con productos existentes).
    for (weekday, route_name, stores) in DELIVER_DAYS {
        let route = match route_id(pool, route_name).await? {
            Some(id) => id,
            None => deliveries::save_route(
                pool,
                SaveRouteDto { id: None, weekday, name: route_name.into(), driver_id: Some(driver), is_active: true },
            )
            .await
            .map_err(err("crear ruta"))?,
        };
        deliveries::save_route(
            pool,
            SaveRouteDto { id: Some(route), weekday, name: route_name.into(), driver_id: Some(driver), is_active: true },
        )
        .await
        .map_err(err("activar ruta"))?;
        let stops: Vec<i32> = stores.iter().map(|&s| ids[s]).collect();
        deliveries::set_route_stops(pool, route, stops).await.map_err(err("paradas de ruta"))?;
        let date = next_weekday(today, weekday);
        for (n, &s) in stores.iter().enumerate() {
            let key = Uuid::from_u128(SALE_KEY_BASE + (weekday as u128) * 1000 + s as u128);
            // 1-3 productos, cantidades 1-3, deterministas por tienda.
            let lines = 1 + (s + n) % 3;
            let items: Vec<CreateSaleItemDto> = (0..lines)
                .map(|k| CreateSaleItemDto { variant_id: VARIANTS[(s + k * 2) % VARIANTS.len()], quantity: 1 + ((s + k) % 3) as i32, discount: None })
                .collect();
            let total: i64 = {
                let mut sum = 0;
                for item in &items {
                    let price: i64 = sqlx::query_scalar("SELECT price FROM product_variants WHERE id = $1")
                        .bind(item.variant_id)
                        .fetch_one(pool)
                        .await?;
                    sum += price * i64::from(item.quantity);
                }
                sum
            };
            let sale = sales::create_sale(
                pool,
                CreateSaleDto {
                    customer_id: Some(ids[s]),
                    items,
                    payments: vec![CreateSalePaymentDto { method: PaymentMethod::Cash, amount: total }],
                    discount: None,
                    cash_received: None,
                    notes: Some("Pedido de demostración (Demo ·)".into()),
                    courtesy_reason: None,
                    created_by: Some(ACTOR.into()),
                    idempotency_key: Some(key),
                },
            )
            .await
            .map_err(err("crear venta demo"))?;
            let scheduled: Option<NaiveDate> = sqlx::query_scalar("SELECT delivery_date FROM sales WHERE id = $1")
                .bind(sale.sale.id)
                .fetch_one(pool)
                .await?;
            if scheduled.is_none() {
                deliveries::set_sale_delivery(pool, sale.sale.id, Some(date), Some(route))
                    .await
                    .map_err(err("programar entrega"))?;
            }
        }
    }
    println!("Listo. Agenda de {worker}: vendedor L/X/V, entregador M/J.");
    Ok(())
}

async fn borrar(pool: &PgPool) -> Res<()> {
    let worker = find_andres(pool).await?;
    let demo = demo_customer_ids(pool).await?;
    let ids: Vec<i32> = demo.iter().map(|(id, _)| *id).collect();

    // Ventas demo aún completadas: se anulan (el stock vuelve; la venta queda como historial anulado).
    let sale_ids: Vec<i32> = sqlx::query_scalar(
        "SELECT id FROM sales WHERE status = 'completed' AND customer_id = ANY($1) AND created_by = $2",
    )
    .bind(&ids)
    .bind(ACTOR)
    .fetch_all(pool)
    .await?;
    for id in &sale_ids {
        sales::void_sale(
            pool,
            *id,
            VoidSaleDto { target_status: SaleStatus::Cancelled, reason: "Borrado de datos demo".into(), performed_by: Some(ACTOR.into()) },
        )
        .await
        .map_err(err("anular venta demo"))?;
    }
    // Agenda: se quitan solo las visitas a tiendas demo.
    for weekday in 1..=7i16 {
        let items = current_day(pool, &worker, weekday).await?;
        let keep: Vec<AgendaItemInput> = items.iter().filter(|i| !i.store_id.is_some_and(|s| ids.contains(&s))).cloned().collect();
        if keep.len() != items.len() {
            agenda::save_day(pool, &worker, weekday, keep).await.map_err(err("limpiar agenda"))?;
        }
    }
    // Rutas demo: sin paradas y desactivadas (las ventas anuladas las referencian).
    for (weekday, route_name, _) in DELIVER_DAYS {
        if let Some(route) = route_id(pool, route_name).await? {
            deliveries::set_route_stops(pool, route, vec![]).await.map_err(err("vaciar ruta"))?;
            deliveries::save_route(pool, SaveRouteDto { id: Some(route), weekday, name: route_name.into(), driver_id: None, is_active: false })
                .await
                .map_err(err("desactivar ruta"))?;
        }
    }
    // Roles por día de Andres que puso esta carga (1..5) y el vínculo del entregador.
    if let Some(driver) = driver_id(pool).await? {
        agenda::link_driver(pool, driver, None).await.map_err(err("desvincular"))?;
        deliveries::save_driver(
            pool,
            SaveDriverDto { id: Some(driver), name: DRIVER_NAME.into(), phone: None, vehicle: Some("Moto".into()), notes: None, is_active: false },
        )
        .await
        .map_err(err("desactivar entregador"))?;
    }
    for weekday in 1..=5i16 {
        day_roles::set_day_role(pool, &worker, weekday, None, |_| 0).await.map_err(err("quitar rol"))?;
    }
    // Tiendas: desasignadas y desactivadas (los clientes no se borran en la app).
    for (id, _) in &demo {
        field_team::assign_store(pool, *id, None).await.map_err(err("desasignar"))?;
        customers::set_customer_active(pool, *id, SetCustomerActiveDto { is_active: false, updated_by: Some(ACTOR.into()) })
            .await
            .map_err(err("desactivar tienda"))?;
    }
    println!("Borrado: {} tiendas Demo desactivadas, {} ventas anuladas, agenda/rutas/roles quitados.", demo.len(), sale_ids.len());
    Ok(())
}

#[tokio::main]
async fn main() -> Res<()> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let _ = dotenvy::from_path(manifest_dir.join(".env")); // opcional: también vale DATABASE_URL del entorno
    let database_url = std::env::var("DATABASE_URL")?;
    let parsed = Url::parse(&database_url)?;
    let host = parsed.host_str().unwrap_or_default();
    if !matches!(host, "localhost" | "127.0.0.1" | "::1") || parsed.port().unwrap_or(5432) != 5433 {
        return Err("Solo se permite PostgreSQL local, puerto 5433.".into());
    }
    println!("Base: {}", parsed.path().trim_start_matches('/'));
    let pool = PgPoolOptions::new().max_connections(2).connect(&database_url).await?;
    if std::env::args().any(|a| a == "--borrar") {
        borrar(&pool).await
    } else {
        crear(&pool).await
    }
}

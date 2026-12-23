//! Informes de devolución del vendedor: importación, firma, idempotencia y atención.
//! Cada test usa una base temporal con las migraciones del repositorio.

use std::borrow::Cow;

use ed25519_dalek::{Signer, SigningKey};
use pos_lib::modules::sales::{
    workday_devices::{self, PairDeviceDto},
    workday_import::import_workday_sales,
};
use pos_lib::modules::seller_reports::service::{self, ReportFilter, ResolveDto};
use serde_json::{json, Value};
use sqlx::{migrate::Migrator, PgPool};

static ALL: Migrator = sqlx::migrate!("./migrations");

const ID_1: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11";
const ID_2: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a22";

fn workday() -> Value {
    json!({
        "schema_version": 1,
        "export_id": "exp-inf-1",
        "exported_at": "2026-12-22T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": "shift-w1-1", "opened_at": "2026-12-22T09:00:00-05:00",
            "closed_at": "2026-12-22T17:00:00-05:00", "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": [],
        "visits": [],
        "sales": []
    })
}

fn report(id: &str) -> Value {
    json!({
        "id": id,
        "createdAt": "2026-12-22T10:00:00-05:00",
        "reportDate": "2026-12-22",
        "storeId": "TDA:5",
        "storeName": "Tienda La Esquina",
        "reason": "damaged",
        "note": "Llegaron rotas",
        "items": [{ "productId": "7700000000043", "name": "Gomitas 80 g", "quantity": 3 }]
    })
}

fn with_reports(reports: Vec<Value>) -> Value {
    let mut value = workday();
    value["returnReports"] = json!(reports);
    value
}

fn sign(seed: u8, payload: &Value) -> Value {
    let key = SigningKey::from_bytes(&[seed; 32]);
    let text = payload.to_string();
    json!({
        "format": "cashflow-signed-workday", "format_version": 1, "algorithm": "ed25519",
        "public_key": hex::encode(key.verifying_key().to_bytes()),
        "signature": hex::encode(key.sign(text.as_bytes()).to_bytes()),
        "payload": text,
    })
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_workday_without_the_field_imports_as_always(pool: PgPool) {
    let report = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(report.return_reports.received, 0);
    assert_eq!(count(&pool, "seller_return_reports").await, 0);
    assert_eq!(count(&pool, "seller_return_report_rejections").await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn reports_are_stored_and_reimporting_does_not_duplicate(pool: PgPool) {
    let file = with_reports(vec![report(ID_1), report(ID_2)]);
    let first = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!(first.return_reports.stored, 2);
    assert_eq!(count(&pool, "seller_return_report_items").await, 2);

    // Misma jornada: reimportación idéntica.
    let again = import_workday_sales(&pool, file).await.unwrap();
    assert!(again.replayed);
    assert_eq!(count(&pool, "seller_return_reports").await, 2);

    // Otra jornada que repite un informe ya recibido (mismo id): no se duplica.
    let mut next = with_reports(vec![report(ID_1)]);
    next["export_id"] = json!("exp-inf-2");
    let outcome = import_workday_sales(&pool, next)
        .await
        .unwrap()
        .return_reports;
    assert_eq!((outcome.stored, outcome.duplicates), (0, 1));
    assert_eq!(count(&pool, "seller_return_reports").await, 2);

    // El mismo id repetido dentro de una jornada tampoco duplica.
    let mut third = with_reports(vec![report("6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a33"); 2]);
    third["export_id"] = json!("exp-inf-3");
    let outcome = import_workday_sales(&pool, third)
        .await
        .unwrap()
        .return_reports;
    assert_eq!((outcome.stored, outcome.duplicates), (1, 1));
}

#[sqlx::test(migrations = "./migrations")]
async fn an_invalid_report_is_rejected_without_blocking_the_workday(pool: PgPool) {
    let mut other_without_note = report(ID_2);
    other_without_note["reason"] = json!("other");
    other_without_note["note"] = json!("");
    let mut bad_quantity = report("6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a44");
    bad_quantity["items"][0]["quantity"] = json!(0);
    let mut html = report("6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a55");
    html["storeName"] = json!("<script>alert(1)</script>");
    let file = with_reports(vec![
        report(ID_1),
        other_without_note,
        bad_quantity,
        html,
        json!("basura"),
    ]);
    let outcome = import_workday_sales(&pool, file.clone())
        .await
        .unwrap()
        .return_reports;
    // El nombre de tienda con «<» ya no rechaza (D-01): se sanea y el informe se guarda.
    assert_eq!((outcome.received, outcome.stored), (5, 2));
    assert_eq!(outcome.rejected.len(), 3);
    assert_eq!(count(&pool, "seller_return_report_rejections").await, 3);
    let store: String = sqlx::query_scalar("SELECT store_name FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind("6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a55")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(store, "‹script›alert(1)‹/script›");

    // Reimportar no repite los rechazos.
    import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(count(&pool, "seller_return_report_rejections").await, 3);

    // Un campo que no es lista tampoco bloquea la jornada.
    let mut broken = workday();
    broken["export_id"] = json!("exp-inf-9");
    broken["returnReports"] = json!({ "no": "lista" });
    let outcome = import_workday_sales(&pool, broken)
        .await
        .unwrap()
        .return_reports;
    assert_eq!(outcome.rejected.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_signature_covers_the_reports(pool: PgPool) {
    let key = SigningKey::from_bytes(&[7; 32]);
    workday_devices::pair_device(
        &pool,
        PairDeviceDto {
            device_id: "movil-w1".into(),
            public_key: hex::encode(key.verifying_key().to_bytes()),
            label: None,
        },
    )
    .await
    .unwrap();
    workday_devices::set_require_signature(&pool, true)
        .await
        .unwrap();

    // Alterar un informe después de firmar invalida la jornada completa.
    let mut tampered = sign(7, &with_reports(vec![report(ID_1)]));
    let text = tampered["payload"]
        .as_str()
        .unwrap()
        .replace("\"quantity\":3", "\"quantity\":300");
    tampered["payload"] = json!(text);
    let error = import_workday_sales(&pool, tampered)
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("modificado"), "{error}");
    assert_eq!(count(&pool, "seller_return_reports").await, 0);

    // Informes sin firma con la política exigida: rechazados como cualquier jornada.
    let error = import_workday_sales(&pool, with_reports(vec![report(ID_1)]))
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("exige jornadas firmadas"), "{error}");

    let outcome = import_workday_sales(&pool, sign(7, &with_reports(vec![report(ID_1)])))
        .await
        .unwrap();
    assert!(outcome.signed);
    assert_eq!(outcome.return_reports.stored, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_admin_can_filter_resolve_and_discard(pool: PgPool) {
    import_workday_sales(&pool, with_reports(vec![report(ID_1), report(ID_2)]))
        .await
        .unwrap();
    let list = service::list(&pool, ReportFilter::default()).await.unwrap();
    assert_eq!((list.total, list.pending_total), (2, 2));
    assert_eq!(list.data[0].customer_id, Some(5));
    assert_eq!(list.data[0].items.0[0].quantity, 3);
    assert_eq!(list.workers.len(), 1);

    let first = list.data[0].id;
    let second = list.data[1].id;
    // Descartar exige nota.
    let dto = |action: &str, note: Option<&str>| ResolveDto {
        action: action.into(),
        note: note.map(String::from),
        sale_return_id: None,
        performed_by: Some("admin".into()),
    };
    assert!(service::resolve(&pool, first, dto("descartado", None))
        .await
        .is_err());
    let done = service::resolve(&pool, first, dto("atendido", None))
        .await
        .unwrap();
    assert_eq!(done.status, "atendido");
    assert!(done.handled_at.is_some());
    // Ya no se puede volver a resolver.
    assert!(service::resolve(&pool, first, dto("descartado", Some("x")))
        .await
        .is_err());
    service::resolve(
        &pool,
        second,
        dto("descartado", Some("Duplicado del informe anterior")),
    )
    .await
    .unwrap();

    assert_eq!(service::pending_count(&pool).await.unwrap(), 0);
    let only_done = service::list(
        &pool,
        ReportFilter {
            status: Some("atendido".into()),
            store: Some("esquina".into()),
            date_from: Some("2026-12-01".parse().unwrap()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(only_done.total, 1);
    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action LIKE 'seller_return_report.%'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, 2);
}

/// Una base anterior a la 067 con datos: la migración solo agrega tablas.
#[sqlx::test(migrations = false)]
async fn the_migration_adds_tables_without_touching_existing_data(pool: PgPool) {
    let migrate_to = |version: i64| Migrator {
        migrations: Cow::Owned(
            ALL.iter()
                .filter(|m| m.version <= version)
                .cloned()
                .collect(),
        ),
        ..Migrator::DEFAULT
    };
    migrate_to(66).run(&pool).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO categories (name) VALUES ('Dulces');
         INSERT INTO workday_sales_imports
             (device_id, export_id, shift_id, worker_id, source_application, payload_sha256,
              signature_status)
         VALUES ('movil-w1', 'exp-viejo', 's1', 'w1', 'CashFlow-POS', 'abc', 'unsigned');",
    )
    .execute(&pool)
    .await
    .unwrap();

    ALL.run(&pool).await.unwrap();

    assert_eq!(count(&pool, "categories").await, 1);
    assert_eq!(count(&pool, "workday_sales_imports").await, 1);
    for table in [
        "seller_return_reports",
        "seller_return_report_items",
        "seller_return_report_rejections",
    ] {
        assert_eq!(count(&pool, table).await, 0, "{table}");
    }
    let foreign_keys: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM information_schema.table_constraints
         WHERE constraint_type = 'FOREIGN KEY'
           AND table_name IN ('seller_return_reports', 'seller_return_report_rejections')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(foreign_keys, 0);
}

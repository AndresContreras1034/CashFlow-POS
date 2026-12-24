//! Alta masiva de tiendas por CSV (R-3): vista previa sin escribir, aplicar atómico e idempotente.

use pos_lib::modules::customers::import::{
    apply_customer_import, preview_customer_import, CustomerImportDto,
};
use sqlx::PgPool;

fn dto(text: &str, municipality: Option<&str>) -> CustomerImportDto {
    CustomerImportDto {
        text: text.to_string(),
        default_municipality: municipality.map(str::to_string),
        created_by: Some("test".to_string()),
    }
}

async fn count(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM customers").fetch_one(pool).await.unwrap()
}

type Stored = (String, Option<String>, Option<String>, Option<String>);

const CSV: &str = "nombre,direccion,barrio,municipio,telefono,notas\n\
Tienda La Esperanza,Calle 1 # 2-01,Centro,Girardot,3000000001,Cierra a las 6\n\
Minimercado San José,Carrera 2 # 4-03,,,3000000003,\n\
\"Abarrotes \"\"El Vecino\"\", S.A.\",\"Carrera 4, local 7\",Las Palmas,Melgar,,\n";

#[sqlx::test(migrations = "./migrations")]
async fn preview_writes_nothing_and_apply_stores_municipality_last(pool: PgPool) {
    let preview = preview_customer_import(&pool, dto(CSV, Some("Tocaima"))).await.unwrap();
    assert!(preview.can_apply);
    assert_eq!((preview.new_customers, preview.existing_customers, preview.error_rows), (3, 0, 0));
    assert_eq!(count(&pool).await, 0, "la vista previa no escribe");

    let result = apply_customer_import(&pool, dto(CSV, Some("Tocaima"))).await.unwrap();
    assert!(result.applied);
    assert_eq!((result.created, result.skipped), (3, 0));

    let rows: Vec<Stored> =
        sqlx::query_as("SELECT name, address, phone, notes FROM customers ORDER BY id")
            .fetch_all(&pool).await.unwrap();
    assert_eq!(rows[0].1.as_deref(), Some("Calle 1 # 2-01, Centro, Girardot"));
    assert_eq!(rows[0].3.as_deref(), Some("Cierra a las 6"));
    // Sin municipio en la fila: se usa el de la pantalla, siempre al final.
    assert_eq!(rows[1].1.as_deref(), Some("Carrera 2 # 4-03, Tocaima"));
    assert_eq!(rows[2].0, "Abarrotes \"El Vecino\", S.A.");
    assert_eq!(rows[2].1.as_deref(), Some("Carrera 4, local 7, Las Palmas, Melgar"));
    assert_eq!(rows[2].2, None);

    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'import_customers' AND actor = 'test'",
    ).fetch_one(&pool).await.unwrap();
    assert_eq!(audited, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn reapplying_the_same_file_does_not_duplicate(pool: PgPool) {
    apply_customer_import(&pool, dto(CSV, Some("Tocaima"))).await.unwrap();
    let again = apply_customer_import(&pool, dto(CSV, Some("Tocaima"))).await.unwrap();
    assert!(again.applied);
    assert_eq!((again.created, again.skipped), (0, 3));
    assert_eq!(count(&pool).await, 3);
    // También sin mayúsculas ni tildes, y con el teléfono como llave alterna.
    let loose = "nombre,direccion,telefono\ntienda la esperanza,otra calle,3000000001\nMINIMERCADO SAN JOSE,Carrera 2 # 4-03,\n";
    let again = apply_customer_import(&pool, dto(loose, Some("Tocaima"))).await.unwrap();
    assert_eq!(again.created, 0, "{:?}", again.preview.rows.iter().map(|r| r.status).collect::<Vec<_>>());
    assert_eq!(count(&pool).await, 3);
}

#[sqlx::test(migrations = "./migrations")]
async fn names_only_file_is_idempotent_and_inactive_customers_are_not_recreated(pool: PgPool) {
    let names = "Tienda Uno\nTienda Dos\n";
    assert_eq!(apply_customer_import(&pool, dto(names, None)).await.unwrap().created, 2);
    assert_eq!(apply_customer_import(&pool, dto(names, None)).await.unwrap().created, 0);
    sqlx::query("UPDATE customers SET is_active = FALSE").execute(&pool).await.unwrap();
    assert_eq!(apply_customer_import(&pool, dto(names, None)).await.unwrap().created, 0);
    assert_eq!(count(&pool).await, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn duplicate_rows_in_the_file_create_one(pool: PgPool) {
    let text = "nombre,direccion\nTienda A,Calle 1\ntienda a,calle 1\nTienda A,Calle 2\n";
    let preview = preview_customer_import(&pool, dto(text, None)).await.unwrap();
    assert_eq!((preview.new_customers, preview.duplicate_rows), (2, 1));
    let statuses: Vec<_> = preview.rows.iter().map(|r| r.status).collect();
    assert_eq!(statuses, ["new", "duplicate", "new"]);
    let result = apply_customer_import(&pool, dto(text, None)).await.unwrap();
    assert_eq!((result.created, result.skipped), (2, 1));
    assert_eq!(count(&pool).await, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn one_invalid_row_applies_nothing(pool: PgPool) {
    let long = "x".repeat(151);
    let text = format!("nombre,direccion\nTienda Buena,Calle 1\n,Calle 2\n{long},Calle 3\nA,B,C\n");
    let preview = preview_customer_import(&pool, dto(&text, None)).await.unwrap();
    assert!(!preview.can_apply);
    assert_eq!(preview.error_rows, 3);
    let reasons: Vec<_> = preview.rows.iter().filter_map(|r| r.error.as_deref()).collect();
    assert!(reasons[0].contains("Falta el nombre"));
    assert!(reasons[1].contains("150"));
    assert!(reasons[2].contains("columnas"));
    let result = apply_customer_import(&pool, dto(&text, None)).await.unwrap();
    assert!(!result.applied);
    assert_eq!(result.created, 0);
    assert_eq!(count(&pool).await, 0, "todo o nada");
    let audited: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'import_customers'")
        .fetch_one(&pool).await.unwrap();
    assert_eq!(audited, 0, "lo que no se aplicó no queda como importación exitosa");
}

#[sqlx::test(migrations = "./migrations")]
async fn existing_customers_are_never_modified(pool: PgPool) {
    sqlx::query("INSERT INTO customers (name, address, phone, notes) VALUES ('Tienda A', 'Calle 1', '300', 'nota original')")
        .execute(&pool).await.unwrap();
    let result = apply_customer_import(&pool, dto("nombre,direccion,telefono,notas\nTienda A,Calle 1,999,otra nota\n", None))
        .await.unwrap();
    assert_eq!((result.created, result.skipped), (0, 1));
    let (phone, notes): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT phone, notes FROM customers").fetch_one(&pool).await.unwrap();
    assert_eq!((phone.as_deref(), notes.as_deref()), (Some("300"), Some("nota original")));
}

#[sqlx::test(migrations = "./migrations")]
async fn concurrent_applies_do_not_duplicate(pool: PgPool) {
    let (a, b) = tokio::join!(
        apply_customer_import(&pool, dto(CSV, None)),
        apply_customer_import(&pool, dto(CSV, None)),
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(a.created + b.created, 3);
    assert_eq!(count(&pool).await, 3);
}

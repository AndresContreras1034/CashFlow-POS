//! Base incluida de punta a punta con los binarios de src-tauri/pgsql:
//! crear el servidor, la base y el usuario de la app, conectar, apagar y
//! volver a arrancar con los mismos datos. Sin binarios (CI de Linux, o sin
//! ejecutar scripts/fetch-postgres.mjs) la prueba no hace nada.

use pos_lib::modules::connection::{embedded, models::CreateDatabaseForm, service};
use std::path::Path;

#[tokio::test]
async fn embedded_database_is_created_started_and_stopped() {
    let bin = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("pgsql")
        .join("bin");
    if !bin
        .join(format!("pg_ctl{}", std::env::consts::EXE_SUFFIX))
        .is_file()
    {
        eprintln!("Sin binarios en src-tauri/pgsql: se omite");
        return;
    }
    let root = std::env::temp_dir().join(format!("cashflow-embedded-{}", uuid::Uuid::new_v4()));
    assert!(embedded::init_for_tests(
        bin,
        root.clone(),
        "embedded-admin-password-test"
    ));

    let (port, admin_password) = embedded::prepare().await.expect("crea el servidor");
    let connection = service::create_database(&CreateDatabaseForm {
        host: embedded::HOST.to_string(),
        port,
        admin_username: embedded::ADMIN_USER.to_string(),
        admin_password: Some(admin_password.clone()),
        database: "pos_db".to_string(),
        username: "cashflow_pos".to_string(),
    })
    .await
    .expect("crea la base de la app");
    let tested = service::test(&connection).await.expect("conecta");
    assert!(
        tested.server_version.starts_with("18"),
        "{}",
        tested.server_version
    );
    assert!(tested.can_create);

    // Apagar y volver a arrancar con los mismos datos y la misma clave.
    embedded::stop();
    assert!(
        service::test(&connection).await.is_err(),
        "apagado no responde"
    );
    let (again_port, again_password) = embedded::prepare().await.expect("reutiliza");
    assert_eq!(again_port, port);
    assert_eq!(again_password, admin_password);
    service::test(&connection)
        .await
        .expect("conecta tras reiniciar");

    embedded::stop();
    embedded::forget_admin_password_for_tests();
    std::fs::remove_dir_all(&root).ok();
}

//! "Crear la base" contra un PostgreSQL real, con la cuenta de administrador
//! de DATABASE_URL (en la CI, el superusuario del contenedor). Fuera de la
//! CI la prueba no hace nada.

use pos_lib::modules::{
    backup::pg_tools::ConnParams,
    connection::{models::CreateDatabaseForm, service},
};
use sqlx::{postgres::PgConnectOptions, ConnectOptions, Connection, Executor};

/// Solo en la CI: en un equipo de desarrollo crearía usuarios y bases en el
/// PostgreSQL de DATABASE_URL, que puede ser el real.
fn admin() -> Option<ConnParams> {
    std::env::var_os("CI")?;
    ConnParams::from_env().ok()
}

/// Una sentencia por llamada: DROP DATABASE no admite ir en un bloque.
async fn admin_exec(admin: &ConnParams, statements: &[String]) {
    let mut options = PgConnectOptions::new_without_pgpass()
        .host(&admin.host)
        .port(admin.port)
        .username(&admin.user)
        .database("postgres");
    if let Some(password) = &admin.password {
        options = options.password(password);
    }
    let mut connection = options.connect().await.unwrap();
    for statement in statements {
        connection.execute(statement.as_str()).await.unwrap();
    }
    connection.close().await.unwrap();
}

async fn connect_as(
    admin: &ConnParams,
    user: &str,
    password: &str,
    database: &str,
) -> sqlx::PgConnection {
    PgConnectOptions::new_without_pgpass()
        .host(&admin.host)
        .port(admin.port)
        .username(user)
        .password(password)
        .database(database)
        .connect()
        .await
        .unwrap()
}

async fn current_user(host: &str, port: u16, user: &str, password: &str, database: &str) -> String {
    let mut connection = PgConnectOptions::new_without_pgpass()
        .host(host)
        .port(port)
        .username(user)
        .password(password)
        .database(database)
        .connect()
        .await
        .unwrap();
    let who: String = sqlx::query_scalar("SELECT current_user::TEXT")
        .fetch_one(&mut connection)
        .await
        .unwrap();
    connection.close().await.unwrap();
    who
}

/// Hallazgo de revisión: crear la base desde una segunda caja cambiaba la
/// clave del usuario compartido y dejaba sin conexión a la primera.
#[tokio::test]
async fn second_terminal_gets_its_own_login_and_first_keeps_working() {
    let Some(admin) = admin() else {
        eprintln!("Fuera de la CI: se omite");
        return;
    };
    let suffix = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let database = format!("pos_prov_{suffix}");
    let owner = format!("cf_prov_{suffix}");
    let form = CreateDatabaseForm {
        host: admin.host.clone(),
        port: admin.port,
        admin_username: admin.user.clone(),
        admin_password: admin.password.clone(),
        database: database.clone(),
        username: owner.clone(),
    };

    let first = service::create_database(&form).await.unwrap();
    let second = service::create_database(&form).await.unwrap();

    let first_password = first.password.clone().unwrap();
    let second_password = second.password.clone().unwrap();
    assert_eq!(first.username, owner);
    assert_ne!(
        second.username, owner,
        "la segunda caja tiene su propio usuario"
    );
    // La primera caja sigue entrando con su clave original.
    assert_eq!(
        current_user(&admin.host, admin.port, &owner, &first_password, &database).await,
        owner
    );
    // La segunda trabaja como el dueño: lo que creen las migraciones es suyo.
    assert_eq!(
        current_user(
            &admin.host,
            admin.port,
            &second.username,
            &second_password,
            &database
        )
        .await,
        owner
    );
    service::test(&second)
        .await
        .expect("la segunda caja pasa la prueba de conexión");

    // Restaurar un backup desde la primera caja cierra las conexiones de la
    // segunda (restore.rs: pg_terminate_backend).
    let mut second_session =
        connect_as(&admin, &second.username, &second_password, &database).await;
    let second_pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut second_session)
        .await
        .unwrap();
    let mut first_session = connect_as(&admin, &owner, &first_password, &database).await;
    let terminated: bool = sqlx::query_scalar("SELECT pg_terminate_backend($1)")
        .bind(second_pid)
        .fetch_one(&mut first_session)
        .await
        .expect("la primera caja puede cerrar las conexiones de la segunda");
    assert!(terminated);
    first_session.close().await.unwrap();
    drop(second_session);

    admin_exec(
        &admin,
        &[
            format!("DROP DATABASE \"{database}\" WITH (FORCE)"),
            format!("DROP ROLE \"{}\"", second.username),
            format!("DROP ROLE \"{owner}\""),
        ],
    )
    .await;
}

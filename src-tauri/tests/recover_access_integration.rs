//! Recuperar el acceso desde el equipo (`--recover-access`) cuando se olvidó
//! la contraseña, incluso si el usuario quedó desactivado.

use pos_lib::modules::auth::{
    dto::{LoginDto, SetupDto},
    handlers::{self as auth, LOCAL_RECOVERY_ACTOR},
    session,
};
use sqlx::PgPool;

fn login(username: &str, password: &str) -> LoginDto {
    LoginDto {
        username: username.to_string(),
        password: password.to_string(),
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn forgotten_password_is_recovered_from_the_machine(pool: PgPool) {
    session::clear();
    auth::setup(
        &pool,
        SetupDto {
            username: "dueno".to_string(),
            display_name: "Dueño".to_string(),
            password: "clave-olvidada-1".to_string(),
        },
    )
    .await
    .unwrap();
    auth::logout(&pool).await;
    // Peor caso: además quedó desactivado.
    sqlx::query("UPDATE app_users SET is_active = FALSE WHERE username = 'dueno'")
        .execute(&pool)
        .await
        .unwrap();

    // Contraseña nueva demasiado corta: no cambia nada.
    assert!(auth::recover_access(&pool, "dueno", "corta".into())
        .await
        .is_err());
    // Usuario inexistente: el mensaje lista los que hay.
    let error = auth::recover_access(&pool, "nadie", "clave-nueva-123".into())
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("dueno"), "{error}");

    let recovered = auth::recover_access(&pool, "  DUENO ", "clave-nueva-123".into())
        .await
        .unwrap();
    assert_eq!(recovered, "dueno");

    assert!(auth::login(&pool, login("dueno", "clave-olvidada-1"))
        .await
        .is_err());
    let user = auth::login(&pool, login("dueno", "clave-nueva-123"))
        .await
        .unwrap();
    assert_eq!(user.username, "dueno");

    let (actor, summary): (Option<String>, String) = sqlx::query_as(
        "SELECT actor, summary FROM audit_events
         WHERE module = 'auth' AND action = 'recover_access'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(actor.as_deref(), Some(LOCAL_RECOVERY_ACTOR));
    assert!(summary.contains("se reactivó"), "{summary}");
    session::clear();
}

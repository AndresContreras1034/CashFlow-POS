//! Autenticación contra una base temporal con todas las migraciones.
//!
//! La sesión es global al proceso, así que todo el flujo vive en una sola
//! prueba: varias pruebas en paralelo se pisarían la sesión.

use pos_lib::modules::{
    audit::actor::declared_actor,
    auth::{
        dto::{
            ChangePasswordDto, CreateUserDto, LoginDto, ResetPasswordDto, SetUserActiveDto,
            SetupDto,
        },
        handlers as auth, session,
        throttle::MAX_FAILURES,
    },
};
use sqlx::PgPool;

fn login_dto(username: &str, password: &str) -> LoginDto {
    LoginDto {
        username: username.to_string(),
        password: password.to_string(),
    }
}

async fn audit_count(pool: &PgPool, action: &str, outcome: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events
         WHERE module = 'auth' AND action = $1 AND outcome::text = $2",
    )
    .bind(action)
    .bind(outcome)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn full_authentication_flow(pool: PgPool) {
    session::clear();

    // 1. Instalación nueva: hay que configurar, sin sesión.
    let status = auth::status(&pool).await.unwrap();
    assert!(status.setup_required);
    assert!(status.user.is_none());

    // 2. La configuración inicial valida y crea el administrador con sesión.
    let weak = auth::setup(
        &pool,
        SetupDto {
            username: "admin".into(),
            display_name: "Administración".into(),
            password: "corta".into(),
        },
    )
    .await;
    assert!(weak.is_err(), "contraseña corta rechazada");

    let admin = auth::setup(
        &pool,
        SetupDto {
            username: "  Admin ".into(),
            display_name: "Administración".into(),
            password: "clave-admin-1".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(admin.username, "admin");
    assert_eq!(session::current().unwrap().username, "admin");
    assert!(session::is_setup_done());

    let hash: String = sqlx::query_scalar("SELECT password_hash FROM app_users WHERE id = $1")
        .bind(admin.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(hash.starts_with("$argon2id$"));
    assert!(!hash.contains("clave-admin-1"));

    // 3. No se puede repetir la configuración inicial.
    let again = auth::setup(
        &pool,
        SetupDto {
            username: "otro".into(),
            display_name: "Otro".into(),
            password: "clave-otro-1".into(),
        },
    )
    .await;
    assert!(again.is_err());

    // 4. Con sesión, el actor declarado por el cliente se ignora.
    assert_eq!(
        declared_actor(&Some("Impostor".into())),
        Some("admin".into())
    );

    // 5. Crear un segundo usuario; nombre repetido rechazado.
    let luis = auth::create_user(
        &pool,
        CreateUserDto {
            username: "luis".into(),
            display_name: "Luis".into(),
            password: "clave-luis-1".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(luis.created_by.as_deref(), Some("admin"));
    let duplicate = auth::create_user(
        &pool,
        CreateUserDto {
            username: "LUIS".into(),
            display_name: "Luis 2".into(),
            password: "clave-luis-2".into(),
        },
    )
    .await;
    assert!(duplicate.is_err());

    // 6. No puedo desactivarme a mí mismo.
    let self_off = auth::set_user_active(
        &pool,
        SetUserActiveDto {
            id: admin.id,
            is_active: false,
        },
    )
    .await;
    assert!(self_off.is_err());

    // 7. Logout cierra la sesión.
    auth::logout(&pool).await;
    assert!(session::current().is_none());
    assert_eq!(declared_actor(&Some("Ana".into())), Some("Ana".into()));

    // 8. Contraseña incorrecta y usuario inexistente dan el mismo mensaje.
    let wrong = auth::login(&pool, login_dto("luis", "mala-clave"))
        .await
        .unwrap_err();
    let unknown = auth::login(&pool, login_dto("nadie", "mala-clave"))
        .await
        .unwrap_err();
    assert_eq!(wrong.to_string(), unknown.to_string());
    assert!(session::current().is_none());

    // 9. Login correcto; el usuario se escribe sin distinguir mayúsculas.
    let logged = auth::login(&pool, login_dto("LUIS", "clave-luis-1"))
        .await
        .unwrap();
    assert_eq!(logged.username, "luis");
    assert_eq!(session::current().unwrap().id, luis.id);

    // 10. Cambio de contraseña exige la actual.
    let bad_change = auth::change_password(
        &pool,
        ChangePasswordDto {
            current_password: "no-es-la-actual".into(),
            new_password: "clave-luis-nueva".into(),
        },
    )
    .await;
    assert!(bad_change.is_err());
    auth::change_password(
        &pool,
        ChangePasswordDto {
            current_password: "clave-luis-1".into(),
            new_password: "clave-luis-nueva".into(),
        },
    )
    .await
    .unwrap();

    // 11. Luis restablece la clave de admin y luego lo desactiva.
    auth::reset_user_password(
        &pool,
        ResetPasswordDto {
            id: admin.id,
            new_password: "clave-admin-nueva".into(),
        },
    )
    .await
    .unwrap();
    auth::set_user_active(
        &pool,
        SetUserActiveDto {
            id: admin.id,
            is_active: false,
        },
    )
    .await
    .unwrap();
    auth::logout(&pool).await;

    // 12. Un usuario inactivo no entra aunque la clave sea correcta.
    assert!(auth::login(&pool, login_dto("admin", "clave-admin-nueva"))
        .await
        .is_err());

    // 13. Tras MAX_FAILURES fallos el usuario queda bloqueado, incluso con la clave correcta.
    for _ in 0..MAX_FAILURES {
        let _ = auth::login(&pool, login_dto("luis", "mala-clave")).await;
    }
    let locked = auth::login(&pool, login_dto("luis", "clave-luis-nueva"))
        .await
        .unwrap_err();
    assert!(locked.to_string().contains("Demasiados intentos"));

    // 14. Todo quedó en la auditoría.
    assert_eq!(audit_count(&pool, "setup_admin", "success").await, 1);
    assert_eq!(audit_count(&pool, "create_user", "success").await, 1);
    assert_eq!(audit_count(&pool, "change_password", "success").await, 1);
    assert_eq!(audit_count(&pool, "reset_password", "success").await, 1);
    assert_eq!(audit_count(&pool, "deactivate_user", "success").await, 1);
    assert_eq!(audit_count(&pool, "login", "success").await, 1);
    assert!(audit_count(&pool, "login", "failure").await >= 3 + i64::from(MAX_FAILURES) - 1);
    let leaked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events
         WHERE summary ILIKE '%clave-%' OR metadata::text ILIKE '%clave-%'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(leaked, 0, "ninguna contraseña llega a la auditoría");

    session::clear();
}

//! Usuarios, PIN, bloqueo y autorizaciones de supervisor.
//!
//! Cada prueba usa #[sqlx::test]: base temporal con todas las migraciones.
//! Requiere DATABASE_URL con un usuario que tenga permiso CREATEDB.
//! Usan un `AuthState` propio (no el global) para no pisarse entre pruebas.

use std::time::Instant;

use pos_lib::modules::auth::{
    models::{CreateUserDto, Role, UpdateUserDto},
    service,
    session::AuthState,
};
use sqlx::PgPool;

const ADMIN_PIN: &str = "2580";

async fn with_admin(pool: &PgPool, state: &AuthState) -> i32 {
    service::setup_first_admin(pool, state, "Admin", ADMIN_PIN)
        .await
        .expect("primer administrador")
        .id
}

async fn create(pool: &PgPool, state: &AuthState, name: &str, role: Role, pin: &str) -> i32 {
    service::create_user(
        pool,
        state,
        CreateUserDto {
            name: name.to_string(),
            role,
            pin: pin.to_string(),
        },
    )
    .await
    .expect("crear usuario")
    .id
}

async fn audit_actions(pool: &PgPool) -> Vec<(String, Option<String>)> {
    sqlx::query_as("SELECT action, actor FROM audit_events WHERE module = 'auth' ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn first_admin_can_only_be_created_once(pool: PgPool) {
    let state = AuthState::default();
    let status = service::status(&pool, &state).await.unwrap();
    assert!(status.needs_setup);

    let admin = service::setup_first_admin(&pool, &state, "  Ana  ", ADMIN_PIN)
        .await
        .unwrap();
    assert_eq!(admin.name, "Ana");
    assert_eq!(admin.role, Role::Admin);
    assert_eq!(
        state.current().unwrap().id,
        admin.id,
        "queda con sesión abierta"
    );

    let again = service::setup_first_admin(&pool, &state, "Intruso", "9137").await;
    assert!(again.is_err());
    assert!(!service::status(&pool, &state).await.unwrap().needs_setup);
}

#[sqlx::test(migrations = "./migrations")]
async fn pin_is_stored_hashed(pool: PgPool) {
    let state = AuthState::default();
    with_admin(&pool, &state).await;
    let hash: String = sqlx::query_scalar("SELECT pin_hash FROM app_users")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(hash.starts_with("$argon2id$"));
    assert!(!hash.contains(ADMIN_PIN));
}

#[sqlx::test(migrations = "./migrations")]
async fn login_checks_the_pin_and_audits_both_outcomes(pool: PgPool) {
    let setup_state = AuthState::default();
    let admin_id = with_admin(&pool, &setup_state).await;
    let cashier_id = create(&pool, &setup_state, "Caja 1", Role::Cashier, "4826").await;

    let state = AuthState::default();
    assert!(service::login(&pool, &state, cashier_id, "0000")
        .await
        .is_err());
    assert!(state.current().is_none());

    let user = service::login(&pool, &state, cashier_id, "4826")
        .await
        .unwrap();
    assert_eq!(user.role, Role::Cashier);
    assert_eq!(state.current().unwrap().id, cashier_id);
    assert_ne!(admin_id, cashier_id);

    let actions: Vec<String> = audit_actions(&pool)
        .await
        .into_iter()
        .map(|(a, _)| a)
        .collect();
    assert!(actions.contains(&"pin_rejected".to_string()), "{actions:?}");
    assert!(actions.contains(&"login".to_string()), "{actions:?}");
}

#[sqlx::test(migrations = "./migrations")]
async fn too_many_wrong_pins_lock_the_user(pool: PgPool) {
    let state = AuthState::default();
    with_admin(&pool, &state).await;
    let cashier = create(&pool, &state, "Caja 1", Role::Cashier, "4826").await;

    for _ in 0..service::MAX_FAILED_ATTEMPTS {
        assert!(service::login(&pool, &state, cashier, "9999")
            .await
            .is_err());
    }
    let locked = service::login(&pool, &state, cashier, "4826")
        .await
        .unwrap_err();
    assert!(locked.to_string().contains("bloqueado"), "{locked}");

    // Un administrador restablece el PIN: se levanta el bloqueo.
    service::update_user(
        &pool,
        &state,
        cashier,
        UpdateUserDto {
            name: None,
            role: None,
            is_active: None,
            pin: Some("7391".to_string()),
        },
    )
    .await
    .unwrap();
    assert!(service::login(&pool, &state, cashier, "7391").await.is_ok());
}

#[sqlx::test(migrations = "./migrations")]
async fn inactive_users_cannot_log_in(pool: PgPool) {
    let state = AuthState::default();
    with_admin(&pool, &state).await;
    let cashier = create(&pool, &state, "Caja 1", Role::Cashier, "4826").await;
    service::update_user(
        &pool,
        &state,
        cashier,
        UpdateUserDto {
            name: None,
            role: None,
            is_active: Some(false),
            pin: None,
        },
    )
    .await
    .unwrap();

    let error = service::login(&pool, &AuthState::default(), cashier, "4826")
        .await
        .unwrap_err();
    assert!(error.to_string().contains("desactivado"), "{error}");
    let listed = service::status(&pool, &state).await.unwrap().users;
    assert!(
        listed.iter().all(|user| user.id != cashier),
        "no aparece para entrar"
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn supervisor_authorizes_a_single_command_for_a_cashier(pool: PgPool) {
    let admin_state = AuthState::default();
    with_admin(&pool, &admin_state).await;
    let cashier = create(&pool, &admin_state, "Caja 1", Role::Cashier, "4826").await;
    let supervisor = create(&pool, &admin_state, "Sofía", Role::Supervisor, "7391").await;
    let other_cashier = create(&pool, &admin_state, "Caja 2", Role::Cashier, "5937").await;

    let state = AuthState::default();
    service::login(&pool, &state, cashier, "4826")
        .await
        .unwrap();
    let now = Instant::now();
    assert!(state.check("void_sale", now).is_err());

    // Otro cajero no puede autorizar.
    assert!(
        service::authorize(&pool, &state, "void_sale", other_cashier, "5937")
            .await
            .is_err()
    );
    // PIN equivocado tampoco.
    assert!(
        service::authorize(&pool, &state, "void_sale", supervisor, "0101")
            .await
            .is_err()
    );

    service::authorize(&pool, &state, "void_sale", supervisor, "7391")
        .await
        .unwrap();
    assert!(state.check("void_sale", Instant::now()).is_ok());
    assert!(
        state.check("void_sale", Instant::now()).is_err(),
        "un solo uso"
    );

    let authorizations: Vec<_> = audit_actions(&pool)
        .await
        .into_iter()
        .filter(|(action, _)| action == "authorize")
        .collect();
    assert_eq!(
        authorizations,
        vec![("authorize".to_string(), Some("Sofía".to_string()))]
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn the_last_active_admin_cannot_be_removed(pool: PgPool) {
    let state = AuthState::default();
    let admin = with_admin(&pool, &state).await;

    let demote = service::update_user(
        &pool,
        &state,
        admin,
        UpdateUserDto {
            name: None,
            role: Some(Role::Cashier),
            is_active: None,
            pin: None,
        },
    )
    .await
    .unwrap_err();
    assert!(
        demote.to_string().contains("al menos un administrador"),
        "{demote}"
    );

    let deactivate_self = service::update_user(
        &pool,
        &state,
        admin,
        UpdateUserDto {
            name: None,
            role: None,
            is_active: Some(false),
            pin: None,
        },
    )
    .await
    .unwrap_err();
    assert!(
        deactivate_self.to_string().contains("propio usuario"),
        "{deactivate_self}"
    );

    // Con un segundo administrador sí se puede bajar de rol al primero.
    create(&pool, &state, "Beto", Role::Admin, "8264").await;
    let demoted = service::update_user(
        &pool,
        &state,
        admin,
        UpdateUserDto {
            name: None,
            role: Some(Role::Supervisor),
            is_active: None,
            pin: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(demoted.role, Role::Supervisor);
    assert_eq!(
        state.current().unwrap().role,
        Role::Supervisor,
        "la sesión se actualiza"
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn user_names_are_unique_ignoring_case_and_spaces(pool: PgPool) {
    let state = AuthState::default();
    with_admin(&pool, &state).await;
    create(&pool, &state, "Ana", Role::Cashier, "4826").await;
    let duplicate = service::create_user(
        &pool,
        &state,
        CreateUserDto {
            name: " ana ".to_string(),
            role: Role::Cashier,
            pin: "7391".to_string(),
        },
    )
    .await
    .unwrap_err();
    assert!(
        duplicate.to_string().contains("Ya existe un usuario"),
        "{duplicate}"
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn changing_own_pin_requires_the_current_one(pool: PgPool) {
    let state = AuthState::default();
    let admin = with_admin(&pool, &state).await;
    assert!(service::change_own_pin(&pool, &state, "1357", "8264")
        .await
        .is_err());
    service::change_own_pin(&pool, &state, ADMIN_PIN, "8264")
        .await
        .unwrap();

    let fresh = AuthState::default();
    assert!(service::login(&pool, &fresh, admin, ADMIN_PIN)
        .await
        .is_err());
    assert!(service::login(&pool, &fresh, admin, "8264").await.is_ok());
}

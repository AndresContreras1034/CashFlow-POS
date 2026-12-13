use crate::modules::auth::session;

/// Actor de una operación iniciada por el usuario.
///
/// Con sesión iniciada manda la sesión: el nombre que envíe el frontend se
/// ignora, así nadie puede firmar una acción a nombre de otra persona.
/// Sin sesión (pruebas y llamadas internas) se usa el nombre declarado.
///
/// No usar en tareas de fondo (backups programados, importaciones): esas
/// no las hace quien tenga la sesión abierta en ese momento.
pub fn declared_actor(declared: &Option<String>) -> Option<String> {
    resolve_actor(session::current_actor(), declared)
}

/// Igual que `declared_actor`, con `"system"` cuando no hay actor.
pub fn actor_or_system(declared: &Option<String>) -> String {
    declared_actor(declared).unwrap_or_else(|| "system".to_string())
}

fn resolve_actor(session_actor: Option<String>, declared: &Option<String>) -> Option<String> {
    session_actor.or_else(|| {
        declared
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_string)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declared_name_is_used_only_without_session() {
        assert_eq!(resolve_actor(None, &None), None);
        assert_eq!(resolve_actor(None, &Some("   ".to_string())), None);
        assert_eq!(
            resolve_actor(None, &Some("  Ana ".to_string())),
            Some("Ana".to_string())
        );
    }

    #[test]
    fn session_overrides_the_declared_name() {
        assert_eq!(
            resolve_actor(Some("luis".to_string()), &Some("Ana".to_string())),
            Some("luis".to_string())
        );
        assert_eq!(
            resolve_actor(Some("luis".to_string()), &None),
            Some("luis".to_string())
        );
    }
}

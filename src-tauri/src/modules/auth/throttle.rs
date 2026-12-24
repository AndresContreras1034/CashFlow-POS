//! Bloqueo temporal de un usuario tras varios intentos fallidos.
//!
//! Vive en memoria: un reinicio de la app lo borra, pero obliga a cerrar y
//! abrir la aplicación para seguir probando contraseñas, y cada intento
//! fallido queda en la auditoría.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const MAX_FAILURES: u32 = 5;
pub const LOCK_DURATION: Duration = Duration::from_secs(5 * 60);
/// Nombres distintos que se recuerdan a la vez (cota de memoria).
pub const MAX_TRACKED: usize = 1_000;

#[derive(Debug, Default, Clone, Copy)]
struct Attempts {
    failures: u32,
    locked_until: Option<Instant>,
}

#[derive(Debug, Default)]
pub struct LoginThrottle {
    attempts: HashMap<String, Attempts>,
}

impl LoginThrottle {
    /// `Err(segundos)` si el usuario está bloqueado en `now`.
    pub fn check(&mut self, username: &str, now: Instant) -> Result<(), u64> {
        let Some(entry) = self.attempts.get_mut(username) else {
            return Ok(());
        };
        match entry.locked_until {
            Some(until) if until > now => Err((until - now).as_secs().max(1)),
            Some(_) => {
                *entry = Attempts::default();
                Ok(())
            }
            None => Ok(()),
        }
    }

    /// Cuenta un fallo; devuelve `true` si con él queda bloqueado.
    pub fn record_failure(&mut self, username: &str, now: Instant) -> bool {
        // Cota de memoria: con muchos nombres distintos se descartan los bloqueos ya vencidos y, si aún
        // sobran, las cuentas sin bloqueo vigente (nunca un bloqueo activo).
        if self.attempts.len() >= MAX_TRACKED && !self.attempts.contains_key(username) {
            self.attempts.retain(|_, entry| entry.locked_until.is_some_and(|until| until > now));
            if self.attempts.len() >= MAX_TRACKED {
                return false;
            }
        }
        let entry = self.attempts.entry(username.to_string()).or_default();
        entry.failures += 1;
        if entry.failures >= MAX_FAILURES {
            entry.locked_until = Some(now + LOCK_DURATION);
            true
        } else {
            false
        }
    }

    pub fn record_success(&mut self, username: &str) {
        self.attempts.remove(username);
    }
}

static THROTTLE: Mutex<Option<LoginThrottle>> = Mutex::new(None);

pub fn with_throttle<T>(f: impl FnOnce(&mut LoginThrottle) -> T) -> T {
    let mut guard = match THROTTLE.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    f(guard.get_or_insert_with(LoginThrottle::default))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_after_max_failures_and_unlocks_after_duration() {
        let mut throttle = LoginThrottle::default();
        let t0 = Instant::now();
        for _ in 0..MAX_FAILURES - 1 {
            assert!(!throttle.record_failure("ana", t0));
            assert!(throttle.check("ana", t0).is_ok());
        }
        assert!(throttle.record_failure("ana", t0));
        assert!(throttle.check("ana", t0).is_err());
        assert!(throttle
            .check("ana", t0 + LOCK_DURATION - Duration::from_secs(1))
            .is_err());
        assert!(throttle.check("ana", t0 + LOCK_DURATION).is_ok());
        // Tras desbloquearse, el contador vuelve a empezar.
        assert!(!throttle.record_failure("ana", t0 + LOCK_DURATION));
    }

    #[test]
    fn memory_is_bounded_and_active_locks_are_never_dropped() {
        let mut throttle = LoginThrottle::default();
        let t0 = Instant::now();
        for _ in 0..MAX_FAILURES {
            throttle.record_failure("bloqueado", t0);
        }
        for n in 0..MAX_TRACKED * 3 {
            throttle.record_failure(&format!("probe-{n}"), t0);
        }
        assert!(throttle.attempts.len() <= MAX_TRACKED, "{}", throttle.attempts.len());
        assert!(throttle.check("bloqueado", t0).is_err(), "un bloqueo vigente no se descarta");
    }

    #[test]
    fn success_resets_the_counter_and_users_are_independent() {
        let mut throttle = LoginThrottle::default();
        let t0 = Instant::now();
        for _ in 0..MAX_FAILURES - 1 {
            throttle.record_failure("ana", t0);
        }
        throttle.record_success("ana");
        assert!(!throttle.record_failure("ana", t0));
        for _ in 0..MAX_FAILURES {
            throttle.record_failure("luis", t0);
        }
        assert!(throttle.check("luis", t0).is_err());
        assert!(throttle.check("ana", t0).is_ok());
    }
}

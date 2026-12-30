//! Errores tipados de la importación de jornadas.

/// Por qué no se importó una jornada. `Display` es el mensaje para el
/// usuario, sin detalle técnico; `detail()` es lo que va al log.
#[derive(Debug)]
pub enum WorkdayImportError {
    /// El archivo no tiene la forma esperada (campo faltante, fecha mal escrita...).
    InvalidFile(String),
    /// La versión del archivo es de una app del celular más nueva o desconocida.
    UnsupportedVersion(i64),
    /// Rechazada por la firma o la política de celulares; el mensaje ya es para el usuario.
    Rejected(String),
    /// La jornada trae el `base_id` de otra base de datos (inventario de otro computador).
    OtherDatabase,
    /// Una acción sobre «Ventas por resolver» que no se puede hacer; el mensaje
    /// ya es para el usuario.
    Pending(String),
    /// El mismo export_id llegó antes con otro contenido.
    ExportIdReused {
        export_id: String,
    },
    /// Falló al guardar una parte concreta de la jornada.
    Store {
        what: String,
        source: sqlx::Error,
    },
    Database(sqlx::Error),
    Internal(String),
}

impl WorkdayImportError {
    /// Código corto que el usuario puede dictar a soporte para buscar en el log.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidFile(_) => "JOR-ARCHIVO",
            Self::UnsupportedVersion(_) => "JOR-VERSION",
            Self::Rejected(_) => "JOR-FIRMA",
            Self::OtherDatabase => "JOR-BASE",
            Self::Pending(_) => "JOR-PENDIENTE",
            Self::ExportIdReused { .. } => "JOR-DUPLICADA",
            Self::Store { .. } | Self::Database(_) => "JOR-BD",
            Self::Internal(_) => "JOR-INTERNO",
        }
    }

    pub fn detail(&self) -> String {
        match self {
            Self::InvalidFile(detail)
            | Self::Rejected(detail)
            | Self::Pending(detail)
            | Self::Internal(detail) => detail.clone(),
            Self::OtherDatabase => "base_id de la jornada distinto al de esta base".to_string(),
            Self::UnsupportedVersion(version) => format!("schema_version no soportada: {version}"),
            Self::ExportIdReused { export_id } => {
                format!("export_id {export_id} ya fue usado con un contenido diferente")
            }
            Self::Store { what, source } => format!("No se pudo guardar {what}: {source}"),
            Self::Database(error) => error.to_string(),
        }
    }

    pub(super) fn from_app(error: crate::errors::AppError) -> Self {
        match error {
            crate::errors::AppError::Database(error) => Self::Database(error),
            other => Self::Internal(other.to_string()),
        }
    }
}

impl std::fmt::Display for WorkdayImportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::InvalidFile(_) => {
                "El archivo no es una jornada válida o está incompleto. Vuelve a exportarla desde el celular."
            }
            Self::UnsupportedVersion(_) => {
                "La jornada viene de una versión de la app del celular que este programa no reconoce. Actualiza CashFlow en este PC."
            }
            Self::Rejected(message) | Self::Pending(message) => return write!(f, "{message}"),
            Self::OtherDatabase => "Esta jornada es de otra base de datos",
            Self::ExportIdReused { .. } => {
                "Esta jornada ya se importó antes con un contenido distinto. No se importó nada para no mezclar ventas; revisa con el trabajador cuál es el archivo correcto."
            }
            Self::Store { .. } | Self::Database(_) | Self::Internal(_) => {
                "No se pudo guardar la jornada y no se importó nada. Inténtalo de nuevo; si se repite, contacta a soporte."
            }
        };
        write!(f, "{message} (código {})", self.code())
    }
}

impl std::error::Error for WorkdayImportError {}

impl From<String> for WorkdayImportError {
    fn from(detail: String) -> Self {
        Self::InvalidFile(detail)
    }
}

impl From<sqlx::Error> for WorkdayImportError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

#[cfg(test)]
mod import_error_tests {
    use super::WorkdayImportError;

    #[test]
    fn user_messages_hide_technical_detail_and_carry_a_code() {
        let invalid = WorkdayImportError::from(
            "visits[3].arrived_at no es una fecha ISO con zona horaria".to_string(),
        );
        let shown = invalid.to_string();
        assert!(!shown.contains("visits[3]"), "{shown}");
        assert!(shown.contains("JOR-ARCHIVO"));
        assert!(invalid.detail().contains("visits[3].arrived_at"));

        let database = WorkdayImportError::Store {
            what: "visita v-1".to_string(),
            source: sqlx::Error::PoolTimedOut,
        };
        let shown = database.to_string();
        assert!(
            shown.contains("no se importó nada") && shown.contains("JOR-BD"),
            "{shown}"
        );
        assert!(!shown.to_lowercase().contains("pool"), "{shown}");
        assert!(database.detail().contains("visita v-1"));

        let version = WorkdayImportError::UnsupportedVersion(2);
        assert!(version.to_string().contains("JOR-VERSION"));
        assert!(version.detail().contains('2'));
    }

    #[test]
    fn signature_rejections_are_shown_as_written() {
        let rejected = WorkdayImportError::Rejected("Este celular fue revocado.".to_string());
        assert_eq!(rejected.to_string(), "Este celular fue revocado.");
        assert_eq!(rejected.code(), "JOR-FIRMA");
    }
}

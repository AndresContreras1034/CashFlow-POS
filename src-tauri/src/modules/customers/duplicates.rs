//! ADM-14: clientes nuevos de la calle, detección de duplicados y fusión.
//!
//! * `list_new_customers`: los clientes creados en los últimos N días (los que registraron los
//!   celulares o el administrador), con cuántas ventas y fiados llevan.
//! * `find_duplicate_groups`: grupos de clientes activos que parecen ser el mismo negocio: mismo
//!   teléfono (últimos 10 dígitos) o mismo nombre en el mismo municipio (o sin municipio en alguno).
//! * `merge_customers`: pasa TODO lo del duplicado al cliente que se conserva (ventas, fiados, visitas,
//!   ruta, agenda…) en una sola transacción, deja el duplicado inactivo y anota la fusión. Nada se borra.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    actor::declared_actor,
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};

/// Comparación sin mayúsculas, tildes ni espacios repetidos.
pub fn norm(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            other => other,
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct CustomerBrief {
    pub id: i32,
    pub name: String,
    pub phone: Option<String>,
    pub address: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub sales_count: i64,
    pub fiados_count: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DuplicateGroup {
    pub members: Vec<i32>,
    /// `phone` y/o `name` (por qué se agruparon).
    pub reasons: Vec<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DuplicateReport {
    pub customers: Vec<CustomerBrief>,
    pub groups: Vec<DuplicateGroup>,
}

const SELECT: &str = "SELECT c.id, c.name, c.phone, c.address, c.created_by, c.created_at, c.is_active,
        (SELECT COUNT(*) FROM sales s WHERE s.customer_id = c.id)::bigint AS sales_count,
        (SELECT COUNT(*) FROM fiados f WHERE f.customer_id = c.id AND f.status = 'active')::bigint AS fiados_count
   FROM customers c";

/// Clientes creados en los últimos `days` días (activos), del más nuevo al más viejo.
pub async fn list_new_customers(pool: &PgPool, days: i64) -> Result<Vec<CustomerBrief>, AppError> {
    let days = days.clamp(1, 90);
    Ok(sqlx::query_as::<_, CustomerBrief>(&format!(
        "{SELECT} WHERE c.is_active AND c.created_at >= NOW() - make_interval(days => $1::int) ORDER BY c.created_at DESC, c.id DESC"
    ))
    .bind(days as i32)
    .fetch_all(pool)
    .await?)
}

/// Últimos 10 dígitos del teléfono (sin +57 ni espacios); `None` si trae menos de 7.
pub fn phone_key(phone: Option<&str>) -> Option<String> {
    let digits: String = phone?.chars().filter(char::is_ascii_digit).collect();
    if digits.len() < 7 {
        return None;
    }
    Some(digits[digits.len().saturating_sub(10)..].to_string())
}

/// El municipio es el último tramo de la dirección («calle, barrio, Municipio»).
fn municipality(address: Option<&str>) -> String {
    address.and_then(|a| a.rsplit(',').next()).map(norm).unwrap_or_default()
}

/// Agrupa a los que parecen el mismo negocio. Pura (se prueba sin base).
pub fn group_duplicates(customers: &[CustomerBrief]) -> Vec<DuplicateGroup> {
    let n = customers.len();
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    let mut reasons: HashMap<(usize, usize), HashSet<&'static str>> = HashMap::new();
    let mut union = |a: usize, b: usize, why: &'static str, parent: &mut Vec<usize>| {
        let (ra, rb) = (find(parent, a), find(parent, b));
        if ra != rb {
            parent[ra] = rb;
        }
        reasons.entry((a.min(b), a.max(b))).or_default().insert(why);
    };
    let mut by_phone: HashMap<String, Vec<usize>> = HashMap::new();
    let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, c) in customers.iter().enumerate() {
        if let Some(key) = phone_key(c.phone.as_deref()) {
            by_phone.entry(key).or_default().push(i);
        }
        let name = norm(&c.name);
        if !name.is_empty() {
            by_name.entry(name).or_default().push(i);
        }
    }
    for list in by_phone.values().filter(|l| l.len() > 1) {
        for w in list.windows(2) {
            union(w[0], w[1], "phone", &mut parent);
        }
    }
    for list in by_name.values().filter(|l| l.len() > 1) {
        for (x, &a) in list.iter().enumerate() {
            for &b in &list[x + 1..] {
                let (ma, mb) = (municipality(customers[a].address.as_deref()), municipality(customers[b].address.as_deref()));
                // Mismo nombre en el mismo municipio, o sin municipio en alguno de los dos.
                if ma == mb || ma.is_empty() || mb.is_empty() {
                    union(a, b, "name", &mut parent);
                }
            }
        }
    }
    let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in 0..n {
        let root = find(&mut parent, i);
        groups.entry(root).or_default().push(i);
    }
    let mut out: Vec<DuplicateGroup> = groups
        .into_values()
        .filter(|members| members.len() > 1)
        .map(|members| {
            let mut why: HashSet<&'static str> = HashSet::new();
            for (&(a, b), set) in &reasons {
                if members.contains(&a) && members.contains(&b) {
                    why.extend(set.iter().copied());
                }
            }
            let mut why: Vec<&'static str> = why.into_iter().collect();
            why.sort_unstable();
            let mut ids: Vec<i32> = members.iter().map(|&i| customers[i].id).collect();
            ids.sort_unstable();
            DuplicateGroup { members: ids, reasons: why }
        })
        .collect();
    out.sort_by_key(|g| g.members[0]);
    out
}

/// Grupos de duplicados entre los clientes activos. Con `only_new_days`, solo los grupos donde
/// al menos uno es nuevo (creado en esos días): lo que hay que revisar esta semana.
pub async fn find_duplicate_groups(pool: &PgPool, only_new_days: Option<i64>) -> Result<DuplicateReport, AppError> {
    let customers = sqlx::query_as::<_, CustomerBrief>(&format!("{SELECT} WHERE c.is_active ORDER BY c.id"))
        .fetch_all(pool)
        .await?;
    let mut groups = group_duplicates(&customers);
    if let Some(days) = only_new_days {
        let since = Utc::now() - chrono::Duration::days(days.clamp(1, 90));
        let fresh: HashSet<i32> = customers.iter().filter(|c| c.created_at >= since).map(|c| c.id).collect();
        groups.retain(|g| g.members.iter().any(|id| fresh.contains(id)));
    }
    let needed: HashSet<i32> = groups.iter().flat_map(|g| g.members.iter().copied()).collect();
    Ok(DuplicateReport { customers: customers.into_iter().filter(|c| needed.contains(&c.id)).collect(), groups })
}

#[derive(Debug, Clone, Deserialize)]
pub struct MergeDto {
    /// El cliente que se conserva.
    pub keep_id: i32,
    /// El duplicado: queda inactivo y todo lo suyo pasa a `keep_id`.
    pub drop_id: i32,
    pub performed_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
pub struct MergeMoved {
    pub sales: u64,
    pub fiados: u64,
    pub visits: u64,
    pub linked_stores: u64,
    pub route_assignment: u64,
    pub delivery_stops: u64,
    pub agenda_items: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MergeResult {
    pub keep_id: i32,
    pub drop_id: i32,
    pub moved: MergeMoved,
    /// Datos que el cliente conservado no tenía y se tomaron del duplicado.
    pub filled: Vec<&'static str>,
}

#[allow(clippy::field_reassign_with_default)]
pub async fn merge_customers(pool: &PgPool, dto: MergeDto) -> Result<MergeResult, AppError> {
    let (keep, drop) = (dto.keep_id, dto.drop_id);
    if keep == drop {
        return Err(AppError::validation("Elige dos clientes distintos para fusionar"));
    }
    let actor = declared_actor(&dto.performed_by);
    let by = actor.clone().unwrap_or_else(|| "system".to_string());
    let mut tx = pool.begin().await?;
    // Se bloquean en orden de id: dos fusiones cruzadas no se atascan.
    let rows: Vec<(i32, String, bool)> = sqlx::query_as("SELECT id, name, is_active FROM customers WHERE id = ANY($1) ORDER BY id FOR UPDATE")
        .bind(vec![keep, drop])
        .fetch_all(&mut *tx)
        .await?;
    let find = |id: i32| rows.iter().find(|r| r.0 == id);
    let (Some(kept), Some(dropped)) = (find(keep), find(drop)) else {
        return Err(AppError::validation("Uno de los clientes no existe"));
    };
    if !kept.2 {
        return Err(AppError::validation("El cliente que se conserva está inactivo"));
    }
    if !dropped.2 {
        return Err(AppError::validation("El duplicado ya está inactivo (¿ya se fusionó?)"));
    }

    let mut moved = MergeMoved::default();
    moved.sales = sqlx::query("UPDATE sales SET customer_id = $1 WHERE customer_id = $2").bind(keep).bind(drop).execute(&mut *tx).await?.rows_affected();
    moved.fiados = sqlx::query("UPDATE fiados SET customer_id = $1 WHERE customer_id = $2").bind(keep).bind(drop).execute(&mut *tx).await?.rows_affected();
    moved.visits = sqlx::query("UPDATE workday_visits SET customer_id = $1 WHERE customer_id = $2").bind(keep).bind(drop).execute(&mut *tx).await?.rows_affected();
    moved.linked_stores = sqlx::query("UPDATE workday_customers SET customer_id = $1 WHERE customer_id = $2").bind(keep).bind(drop).execute(&mut *tx).await?.rows_affected();
    // Ruta: si el conservado ya tiene trabajador, el del duplicado se descarta; si no, hereda el suyo.
    let has_route: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM route_assignments WHERE customer_id = $1)").bind(keep).fetch_one(&mut *tx).await?;
    moved.route_assignment = if has_route {
        sqlx::query("DELETE FROM route_assignments WHERE customer_id = $1").bind(drop).execute(&mut *tx).await?.rows_affected();
        0
    } else {
        sqlx::query("UPDATE route_assignments SET customer_id = $1 WHERE customer_id = $2").bind(keep).bind(drop).execute(&mut *tx).await?.rows_affected()
    };
    // Rutas de entrega y agenda: una parada/visita por (ruta|trabajador y día): las repetidas se descartan.
    sqlx::query("DELETE FROM delivery_route_stops d WHERE d.customer_id = $2 AND EXISTS (SELECT 1 FROM delivery_route_stops k WHERE k.route_id = d.route_id AND k.customer_id = $1)")
        .bind(keep).bind(drop).execute(&mut *tx).await?;
    moved.delivery_stops = sqlx::query("UPDATE delivery_route_stops SET customer_id = $1 WHERE customer_id = $2").bind(keep).bind(drop).execute(&mut *tx).await?.rows_affected();
    sqlx::query("DELETE FROM worker_agenda_items d WHERE d.store_id = $2 AND d.kind = 'visit' AND EXISTS (SELECT 1 FROM worker_agenda_items k WHERE k.kind = 'visit' AND k.worker_id = d.worker_id AND k.weekday = d.weekday AND k.store_id = $1)")
        .bind(keep).bind(drop).execute(&mut *tx).await?;
    moved.agenda_items = sqlx::query("UPDATE worker_agenda_items SET store_id = $1 WHERE store_id = $2").bind(keep).bind(drop).execute(&mut *tx).await?.rows_affected();

    // Lo que le falte al conservado (teléfono, correo, dirección, ubicación) se toma del duplicado.
    let (mut filled, mut sets): (Vec<&'static str>, Vec<&str>) = (Vec::new(), Vec::new());
    let gaps: (bool, bool, bool, bool) = sqlx::query_as(
        "SELECT (k.phone IS NULL AND d.phone IS NOT NULL), (k.email IS NULL AND d.email IS NOT NULL),
                (k.address IS NULL AND d.address IS NOT NULL), (k.latitude IS NULL AND d.latitude IS NOT NULL)
           FROM customers k, customers d WHERE k.id = $1 AND d.id = $2",
    )
    .bind(keep).bind(drop).fetch_one(&mut *tx).await?;
    if gaps.0 { filled.push("phone"); sets.push("phone = d.phone"); }
    if gaps.1 { filled.push("email"); sets.push("email = d.email"); }
    if gaps.2 { filled.push("address"); sets.push("address = d.address"); }
    if gaps.3 { filled.push("location"); sets.push("latitude = d.latitude, longitude = d.longitude"); }
    if !sets.is_empty() {
        sqlx::query(&format!("UPDATE customers k SET {} FROM customers d WHERE k.id = $1 AND d.id = $2", sets.join(", ")))
            .bind(keep).bind(drop).execute(&mut *tx).await?;
    }
    sqlx::query(
        "UPDATE customers SET is_active = FALSE,
                notes = LEFT(COALESCE(notes || E'\\n', '') || 'Fusionado en el cliente #' || $2::text || ' (' || to_char(NOW(), 'YYYY-MM-DD') || ')', 2000)
          WHERE id = $1",
    )
    .bind(drop).bind(keep).execute(&mut *tx).await?;
    // Si el que se conservó ya había absorbido a otros, esos también apuntan ahora al nuevo.
    sqlx::query("UPDATE customer_merges SET kept_id = $1 WHERE kept_id = $2").bind(keep).bind(drop).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO customer_merges (dropped_id, kept_id, merged_by, summary) VALUES ($1, $2, $3, $4)")
        .bind(drop).bind(keep).bind(&by).bind(json!({ "moved": moved, "filled": filled })).execute(&mut *tx).await?;

    audit_repo::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: Some(uuid::Uuid::new_v4()),
            category: AuditCategory::Business,
            module: AuditModule::Customers,
            action: "merge_customers".to_string(),
            outcome: AuditOutcome::Success,
            actor,
            entity_type: Some("customer".to_string()),
            entity_id: Some(keep.to_string()),
            summary: format!("Cliente «{}» (#{drop}) fusionado en «{}» (#{keep})", dropped.1, kept.1),
            changes: None,
            metadata: Some(json!({ "keep_id": keep, "drop_id": drop, "moved": moved, "filled": filled })),
            error_message: None,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(MergeResult { keep_id: keep, drop_id: drop, moved, filled })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(id: i32, name: &str, phone: Option<&str>, address: Option<&str>) -> CustomerBrief {
        CustomerBrief {
            id, name: name.into(), phone: phone.map(str::to_string), address: address.map(str::to_string),
            created_by: "t".into(), created_at: Utc::now(), sales_count: 0, fiados_count: 0, is_active: true,
        }
    }

    #[test]
    fn phone_keys_ignore_prefix_and_punctuation() {
        assert_eq!(phone_key(Some("+57 300 123 4567")).as_deref(), Some("3001234567"));
        assert_eq!(phone_key(Some("(300) 123-4567")).as_deref(), Some("3001234567"));
        assert_eq!(phone_key(Some("12345")), None);
        assert_eq!(phone_key(None), None);
    }

    #[test]
    fn groups_by_phone_and_by_name_with_the_same_municipality() {
        let list = [
            c(1, "Tienda Sol", Some("3001234567"), Some("Calle 1, Girardot")),
            c(2, "Minimercado El Sol", Some("+573001234567"), None),
            c(3, "TIENDA   SOL", None, Some("Carrera 5, Girardot")),
            c(4, "Tienda Sol", None, Some("Calle 9, Melgar")),
            c(5, "Otra", Some("3109999999"), None),
        ];
        let groups = group_duplicates(&list);
        assert_eq!(groups, vec![DuplicateGroup { members: vec![1, 2, 3], reasons: vec!["name", "phone"] }]);
        // «Tienda Sol» de Melgar es otro negocio.
        assert!(!groups[0].members.contains(&4));
    }
}

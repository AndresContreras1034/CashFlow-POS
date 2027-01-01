//! Publicación de `agenda.json` por el mismo medio que el resto de la configuración.

use std::collections::HashMap;

use chrono::Utc;
use serde_json::Value;

use super::publish::{build_outputs, publish_outputs, Business, Worker};
use super::remote::RemoteScriptTransport;
use super::testing::{fake_script, KEY};
use super::transport::SyncTransport;
use crate::modules::agenda::plan::{DeliveryEntry, TemplateEntry};
use crate::modules::agenda::publish::agenda_output;

fn template() -> Vec<TemplateEntry> {
    vec![TemplateEntry {
        id: uuid::Uuid::new_v4(),
        weekday: 2,
        kind: "visit".into(),
        store_id: Some(7),
        store_name: Some("Tienda 7".into()),
        text: None,
        position: 1,
    }]
}

fn delivery() -> Vec<DeliveryEntry> {
    vec![DeliveryEntry {
        sale_id: 5,
        weekday: 2,
        store_id: Some(7),
        store_name: Some("Tienda 7".into()),
        sale_ref: "#5".into(),
        amount_due: 9900,
        credit_id: None,
        detail: None,
    }]
}

#[test]
fn agenda_se_publica_en_la_carpeta_del_trabajador_y_no_se_repite() {
    let (url, files) = fake_script();
    let t = RemoteScriptTransport::new(url, KEY).unwrap();
    let now = Utc::now();
    let template = template();
    let first = agenda_output("ana", "deliverer", &template, &delivery(), now).unwrap();
    assert_eq!(first.relative_path, "configuracion/ana/agenda.json");
    let report = publish_outputs(&t, std::slice::from_ref(&first), &HashMap::new());
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(report.published.len(), 1);
    let stored: Value = serde_json::from_str(files.lock().unwrap().get("configuracion/ana/agenda.json").unwrap()).unwrap();
    assert_eq!(stored["version"], 1);
    assert_eq!(stored["workerId"], "ana");
    assert_eq!(stored["weeks"]["2"][0]["kind"], "delivery");
    assert_eq!(stored["weeks"]["2"][0]["amountDue"], 9900);

    // Otra publicación horas después, mismo contenido: no se reescribe.
    let known: HashMap<_, _> = HashMap::from([(first.target.clone(), (first.hash.clone(), first.relative_path.clone()))]);
    let later = agenda_output("ana", "deliverer", &template, &delivery(), now + chrono::Duration::hours(5)).unwrap();
    let second = publish_outputs(&t, std::slice::from_ref(&later), &known);
    assert!(second.published.is_empty() && second.errors.is_empty());
    assert_eq!(second.unchanged, 1);

    // Un cambio real sí se publica y sobreescribe el mismo archivo.
    let changed = agenda_output("ana", "deliverer", &template, &[], now).unwrap();
    let third = publish_outputs(&t, std::slice::from_ref(&changed), &known);
    assert_eq!(third.published.len(), 1);
    let stored: Value = serde_json::from_str(files.lock().unwrap().get("configuracion/ana/agenda.json").unwrap()).unwrap();
    assert_eq!(stored["weeks"]["2"].as_array().unwrap().len(), 1);
}

#[test]
fn la_agenda_no_toca_ni_se_confunde_con_la_configuracion_del_vendedor() {
    let (url, files) = fake_script();
    let t = RemoteScriptTransport::new(url, KEY).unwrap();
    let snapshot = serde_json::json!({
        "type": "inventory_snapshot", "schema_version": 1, "snapshot_id": "s", "generated_on": "2026-12-22",
        "products": [], "route_stores": []
    });
    let workers = vec![Worker { id: "ana".into(), name: "Ana".into() }];
    let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap().and_hms_opt(6, 0, 0).unwrap();
    let mut outs = build_outputs(&snapshot, &workers, &Business::default(), now);
    outs.push(agenda_output("ana", "seller", &[], &[], Utc::now()).unwrap());
    let report = publish_outputs(&t, &outs, &HashMap::new());
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    let names: Vec<String> = t.list("configuracion/ana").unwrap().into_iter().map(|e| e.relative_path).collect();
    assert!(names.iter().any(|n| n.ends_with("/Configuracion_2026-12-22_Ana.json")));
    assert!(names.iter().any(|n| n.ends_with("/agenda.json")));
    // Un celular anterior elige solo `Configuracion_*`: el archivo nuevo no entra en esa selección.
    assert_eq!(names.iter().filter(|n| n.rsplit('/').next().unwrap().starts_with("Configuracion_")).count(), 1);
    assert!(files.lock().unwrap().keys().all(|k| !k.contains("archivo/agenda")));
}

//! Armado puro (sin base de datos) de la vista «Entregas de la semana».

use chrono::{Datelike, Duration, NaiveDate};
use serde::Serialize;

/// Una venta con día de entrega, tal como sale de la consulta.
#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
pub struct DeliveryRow {
    pub sale_id: i32,
    pub delivery_date: NaiveDate,
    pub route_id: Option<i32>,
    pub customer_name: Option<String>,
    pub total: i64,
}

/// Ruta de la plantilla semanal (para mostrar también las que no tienen ventas).
#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
pub struct TemplateRoute {
    pub id: i32,
    pub weekday: i16,
    pub name: String,
    pub driver_id: Option<i32>,
    pub driver_name: Option<String>,
    pub stops: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct DeliverySale {
    pub sale_id: i32,
    pub customer_name: Option<String>,
    pub total: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct RouteDay {
    /// `None`: ventas con día de entrega pero sin ruta.
    pub route_id: Option<i32>,
    pub name: String,
    pub driver_id: Option<i32>,
    pub driver_name: Option<String>,
    pub stops: i64,
    pub sales_count: i64,
    pub total: i64,
    pub sales: Vec<DeliverySale>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct WeekDay {
    pub date: NaiveDate,
    /// 1 = lunes … 7 = domingo.
    pub weekday: u32,
    pub sales_count: i64,
    pub total: i64,
    pub routes: Vec<RouteDay>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct WeekPlan {
    pub week_start: NaiveDate,
    pub sales_count: i64,
    pub total: i64,
    pub days: Vec<WeekDay>,
}

/// Lunes de la semana que contiene `date`.
pub fn monday_of(date: NaiveDate) -> NaiveDate {
    date - Duration::days(i64::from(date.weekday().num_days_from_monday()))
}

pub fn build_week(
    week_start: NaiveDate,
    routes: &[TemplateRoute],
    rows: &[DeliveryRow],
) -> WeekPlan {
    let monday = monday_of(week_start);
    let mut days = Vec::with_capacity(7);
    for offset in 0..7 {
        let date = monday + Duration::days(offset);
        let weekday = date.weekday().number_from_monday();
        let mut day_routes: Vec<RouteDay> = routes
            .iter()
            .filter(|route| u32::from(route.weekday as u16) == weekday)
            .map(|route| RouteDay {
                route_id: Some(route.id),
                name: route.name.clone(),
                driver_id: route.driver_id,
                driver_name: route.driver_name.clone(),
                stops: route.stops,
                sales_count: 0,
                total: 0,
                sales: Vec::new(),
            })
            .collect();
        let mut loose = RouteDay {
            route_id: None,
            name: "Sin ruta".to_string(),
            driver_id: None,
            driver_name: None,
            stops: 0,
            sales_count: 0,
            total: 0,
            sales: Vec::new(),
        };
        for row in rows.iter().filter(|row| row.delivery_date == date) {
            let target = row
                .route_id
                .and_then(|id| day_routes.iter_mut().find(|route| route.route_id == Some(id)))
                .unwrap_or(&mut loose);
            target.sales_count += 1;
            target.total += row.total;
            target.sales.push(DeliverySale {
                sale_id: row.sale_id,
                customer_name: row.customer_name.clone(),
                total: row.total,
            });
        }
        if loose.sales_count > 0 {
            day_routes.push(loose);
        }
        days.push(WeekDay {
            date,
            weekday,
            sales_count: day_routes.iter().map(|r| r.sales_count).sum(),
            total: day_routes.iter().map(|r| r.total).sum(),
            routes: day_routes,
        });
    }
    WeekPlan {
        week_start: monday,
        sales_count: days.iter().map(|d| d.sales_count).sum(),
        total: days.iter().map(|d| d.total).sum(),
        days,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn route(id: i32, weekday: i16, name: &str) -> TemplateRoute {
        TemplateRoute {
            id,
            weekday,
            name: name.into(),
            driver_id: Some(1),
            driver_name: Some("Luis".into()),
            stops: 3,
        }
    }

    #[test]
    fn monday_is_found_from_any_day() {
        assert_eq!(monday_of(d("2026-12-23")), d("2026-12-21"));
        assert_eq!(monday_of(d("2026-12-21")), d("2026-12-21"));
        assert_eq!(monday_of(d("2026-12-27")), d("2026-12-21"));
    }

    #[test]
    fn totals_are_per_route_per_day_and_per_week() {
        let routes = [route(1, 1, "Norte"), route(2, 1, "Sur"), route(3, 3, "Centro")];
        let rows = [
            DeliveryRow { sale_id: 10, delivery_date: d("2026-12-21"), route_id: Some(1), customer_name: Some("A".into()), total: 1000 },
            DeliveryRow { sale_id: 11, delivery_date: d("2026-12-21"), route_id: Some(1), customer_name: None, total: 500 },
            DeliveryRow { sale_id: 12, delivery_date: d("2026-12-21"), route_id: None, customer_name: None, total: 70 },
            DeliveryRow { sale_id: 13, delivery_date: d("2026-12-23"), route_id: Some(3), customer_name: None, total: 200 },
        ];
        let plan = build_week(d("2026-12-24"), &routes, &rows);
        assert_eq!(plan.week_start, d("2026-12-21"));
        assert_eq!(plan.days.len(), 7);
        assert_eq!(plan.sales_count, 4);
        assert_eq!(plan.total, 1770);
        let monday = &plan.days[0];
        assert_eq!(monday.routes.len(), 3); // Norte, Sur (vacía) y «Sin ruta»
        assert_eq!(monday.routes[0].total, 1500);
        assert_eq!(monday.routes[1].sales_count, 0);
        assert_eq!(monday.routes[2].route_id, None);
        assert_eq!(monday.total, 1570);
        assert_eq!(plan.days[2].routes[0].total, 200);
        assert!(plan.days[1].routes.is_empty());
    }
}

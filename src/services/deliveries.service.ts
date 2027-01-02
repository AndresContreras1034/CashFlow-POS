import { invoke } from '@tauri-apps/api/core';

export interface DeliveryDriver {
  id: number;
  name: string;
  phone: string | null;
  vehicle: string | null;
  notes: string | null;
  is_active: boolean;
  /** Rutas activas que lleva. */
  routes: number;
}

export interface SaveDriverInput {
  id: number | null;
  name: string;
  phone: string | null;
  vehicle: string | null;
  notes: string | null;
  is_active: boolean;
}

export interface RouteStop {
  customer_id: number;
  name: string;
  address: string | null;
  position: number;
}

export interface DeliveryRoute {
  id: number;
  weekday: number;
  name: string;
  driver_id: number | null;
  driver_name: string | null;
  driver_worker_id?: string | null;
  is_active: boolean;
  stops: RouteStop[];
}

export interface SaveRouteInput {
  id: number | null;
  weekday: number;
  name: string;
  driver_id: number | null;
  is_active: boolean;
}

export interface SaleForDelivery {
  sale_id: number;
  created_at: string;
  customer_id: number | null;
  customer_name: string | null;
  total: number;
  delivery_date: string | null;
  route_id: number | null;
}

export interface DeliverySale { sale_id: number; customer_name: string | null; total: number }

export interface RouteDay {
  route_id: number | null;
  name: string;
  driver_id: number | null;
  driver_name: string | null;
  stops: number;
  sales_count: number;
  total: number;
  sales: DeliverySale[];
}

export interface WeekDay {
  date: string;
  weekday: number;
  sales_count: number;
  total: number;
  routes: RouteDay[];
}

export interface WeekPlan {
  week_start: string;
  sales_count: number;
  total: number;
  days: WeekDay[];
}

export const listDeliveryDrivers = (): Promise<DeliveryDriver[]> => invoke('list_delivery_drivers');
export const saveDeliveryDriver = (dto: SaveDriverInput): Promise<DeliveryDriver> =>
  invoke('save_delivery_driver', { dto });
export const listDeliveryRoutes = (): Promise<DeliveryRoute[]> => invoke('list_delivery_routes');
export const saveDeliveryRoute = (dto: SaveRouteInput): Promise<number> =>
  invoke('save_delivery_route', { dto });
export const setDeliveryRouteDriver = (routeId: number, driverId: number | null): Promise<void> =>
  invoke('set_delivery_route_driver', { routeId, driverId });
export const setDeliveryRouteStops = (routeId: number, customerIds: number[]): Promise<void> =>
  invoke('set_delivery_route_stops', { routeId, customerIds });
export const deleteDeliveryRoute = (routeId: number): Promise<void> =>
  invoke('delete_delivery_route', { routeId });
export const scheduleDeliveriesByRoute = (): Promise<number> => invoke('schedule_deliveries_by_route');

export interface DeliveryDayRule { sale_weekday: number; delivery_weekday: number }
export const listDeliveryDayRules = (): Promise<DeliveryDayRule[]> => invoke('list_delivery_day_rules');
export const saveDeliveryDayRule = (saleWeekday: number, deliveryWeekday: number | null): Promise<void> =>
  invoke('save_delivery_day_rule', { saleWeekday, deliveryWeekday });
export const addStoreToDeliveryRoute = (routeId: number, saleId: number): Promise<number> =>
  invoke('add_store_to_delivery_route', { routeId, saleId });
export const setDeliveryRouteWorker = (routeId: number, workerId: string): Promise<void> =>
  invoke('set_delivery_route_worker', { routeId, workerId });

export const setSaleDelivery = (
  saleId: number,
  deliveryDate: string | null,
  routeId: number | null,
): Promise<void> => invoke('set_sale_delivery', { saleId, deliveryDate, routeId });
export const listSalesForDelivery = (onlyUnscheduled: boolean): Promise<SaleForDelivery[]> =>
  invoke('list_sales_for_delivery', { onlyUnscheduled });
export interface LoadLine { product_name: string; variant: string | null; quantity_milli: number; orders: number; short: boolean }
export const getDeliveryLoad = (date: string): Promise<LoadLine[]> => invoke('get_delivery_load', { date });
export interface OverdueDelivery { sale_id: number; delivery_date: string; customer_name: string | null; total: number }
export const listOverdueDeliveries = (): Promise<OverdueDelivery[]> => invoke('list_overdue_deliveries');
export const markDeliveryDone = (saleId: number): Promise<void> => invoke('mark_delivery_done', { saleId });
export const getWeeklyDeliveries = (date: string): Promise<WeekPlan> =>
  invoke('get_weekly_deliveries', { date });

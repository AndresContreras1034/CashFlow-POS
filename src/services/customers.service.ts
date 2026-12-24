import { invoke } from '@tauri-apps/api/core';
import type { PaginatedResponse } from '../types';
import type {
  CreateCustomerDto,
  Customer,
  CustomerFilterDto,
  CustomerOverview,
  SetCustomerActiveDto,
  UpdateCustomerDto,
} from '../types/customers';

export const listCustomers = (
  filter: CustomerFilterDto = {},
): Promise<PaginatedResponse<CustomerOverview>> => invoke('list_customers', { filter });

export const getCustomer = (id: number): Promise<CustomerOverview> =>
  invoke('get_customer', { id });

export const getCustomerNames = (
  ids: number[],
): Promise<{ id: number; name: string }[]> => invoke('get_customer_names', { ids });

export const createCustomer = (dto: CreateCustomerDto): Promise<Customer> =>
  invoke('create_customer', { dto });

export const updateCustomer = (id: number, dto: UpdateCustomerDto): Promise<Customer> =>
  invoke('update_customer', { id, dto });

export const setCustomerActive = (
  id: number,
  dto: SetCustomerActiveDto,
): Promise<Customer> => invoke('set_customer_active', { id, dto });

export interface CustomerBrief {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  created_by: string;
  created_at: string;
  sales_count: number;
  fiados_count: number;
  is_active: boolean;
}

export interface DuplicateGroup {
  members: number[];
  /** `phone` y/o `name`. */
  reasons: ('phone' | 'name')[];
}

export interface DuplicateReport {
  customers: CustomerBrief[];
  groups: DuplicateGroup[];
}

export interface MergeResult {
  keep_id: number;
  drop_id: number;
  moved: {
    sales: number; fiados: number; visits: number; linked_stores: number;
    route_assignment: number; delivery_stops: number; agenda_items: number;
  };
  filled: string[];
}

export const listNewCustomers = (days: number): Promise<CustomerBrief[]> =>
  invoke('list_new_customers', { days });

export const findDuplicateCustomers = (onlyNewDays: number | null): Promise<DuplicateReport> =>
  invoke('find_duplicate_customers', { onlyNewDays });

export const mergeCustomers = (
  dto: { keep_id: number; drop_id: number; performed_by?: string },
): Promise<MergeResult> => invoke('merge_customers', { dto });

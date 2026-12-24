import { invoke } from '@tauri-apps/api/core';
import type { PaginatedResponse } from '../types';
import type { LinkableFilterDto } from '../types/suppliers';
import type {
  AddItemsDto,
  AddItemsResult,
  AddRecommendedDto,
  CreatePurchaseListDto,
  PartialReceiveResult,
  PendingLine,
  PurchaseReceipt,
  ReceiveLineDto,
  ReceiveListDto,
  ReceiveResult,
  PurchasableIds,
  PurchasablePage,
  PurchaseItem,
  PurchaseList,
  PurchaseListDetail,
  PurchaseListFilterDto,
  PurchaseListSummary,
  SetListStatusDto,
  UpdateItemDto,
  UpdatePurchaseListDto,
} from '../types/purchases';

export const listPurchaseLists = (
  filter: PurchaseListFilterDto = {},
): Promise<PaginatedResponse<PurchaseListSummary>> =>
  invoke('list_purchase_lists', { filter });

export const getPurchaseList = (id: number): Promise<PurchaseListDetail> =>
  invoke('get_purchase_list', { id });

export const createPurchaseList = (dto: CreatePurchaseListDto): Promise<PurchaseList> =>
  invoke('create_purchase_list', { dto });

export const updatePurchaseList = (
  id: number,
  dto: UpdatePurchaseListDto,
): Promise<PurchaseList> => invoke('update_purchase_list', { id, dto });

export const setPurchaseListStatus = (
  id: number,
  dto: SetListStatusDto,
): Promise<PurchaseList> => invoke('set_purchase_list_status', { id, dto });

export const receivePurchaseList = (
  listId: number,
  dto: ReceiveListDto,
): Promise<ReceiveResult> => invoke('receive_purchase_list', { listId, dto });

/** ADM-12: registra una entrega parcial; `close` cierra la lista (lo pendiente no llega). */
export const receivePurchasePartial = (
  listId: number,
  dto: { lines: ReceiveLineDto[]; close: boolean; updated_by?: string },
): Promise<PartialReceiveResult> => invoke('receive_purchase_partial', { listId, dto });

export const getPurchaseReceiving = (listId: number): Promise<[PendingLine[], PurchaseReceipt[]]> =>
  invoke('get_purchase_receiving', { listId });

export const addPurchaseItems = (listId: number, dto: AddItemsDto): Promise<AddItemsResult> =>
  invoke('add_purchase_items', { listId, dto });

export const addRecommendedToList = (
  listId: number,
  dto: AddRecommendedDto,
): Promise<AddItemsResult> => invoke('add_recommended_to_list', { listId, dto });

export const updatePurchaseItem = (
  itemId: number,
  dto: UpdateItemDto,
): Promise<PurchaseItem> => invoke('update_purchase_item', { itemId, dto });

export const removePurchaseItem = (itemId: number): Promise<void> =>
  invoke('remove_purchase_item', { itemId });

export const savePurchasePdf = (filePath: string, bytes: number[]): Promise<void> =>
  invoke('save_purchase_pdf', { filePath, bytes });

export const searchPurchasableVariants = (
  listId: number,
  filter: LinkableFilterDto,
): Promise<PurchasablePage> => invoke('search_purchasable_variants', { listId, filter });

export const listPurchasableVariantIds = (
  listId: number,
  filter: LinkableFilterDto,
): Promise<PurchasableIds> => invoke('list_purchasable_variant_ids', { listId, filter });

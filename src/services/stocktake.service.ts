import { invoke } from '@tauri-apps/api/core';
import type {
  CreateStocktakeDto,
  PaginatedResponse,
  Stocktake,
  StocktakeApplyResultDto,
  StocktakeCountLineDto,
  StocktakeLineFilterDto,
  StocktakeReviewDto,
} from '../types';

export const startStocktake = (dto: CreateStocktakeDto): Promise<Stocktake> => invoke('start_stocktake', { dto });

export const getCurrentStocktake = (): Promise<Stocktake | null> => invoke('get_current_stocktake');

export const listStocktakeLines = (
  stocktakeId: number,
  filter: StocktakeLineFilterDto,
): Promise<PaginatedResponse<StocktakeCountLineDto>> =>
  invoke('list_stocktake_lines', { stocktakeId, filter });

export const findStocktakeLineByCode = (stocktakeId: number, code: string): Promise<StocktakeCountLineDto[]> =>
  invoke('find_stocktake_line_by_code', { stocktakeId, code });

/** `countedStockMilli` manda (1 unidad = 1000); `null` borra el conteo. */
export const setStocktakeCount = (
  stocktakeId: number,
  variantId: number,
  countedStockMilli: number | null,
): Promise<void> =>
  invoke('set_stocktake_count', { stocktakeId, variantId, countedStock: null, countedStockMilli });

export const incrementStocktakeCount = (stocktakeId: number, variantId: number): Promise<number> =>
  invoke('increment_stocktake_count', { stocktakeId, variantId });

export const getStocktakeReview = (stocktakeId: number): Promise<StocktakeReviewDto> =>
  invoke('get_stocktake_review', { stocktakeId });

export const applyStocktake = (stocktakeId: number, createdBy?: string): Promise<StocktakeApplyResultDto> =>
  invoke('apply_stocktake', { stocktakeId, createdBy: createdBy ?? null });

export const cancelStocktake = (stocktakeId: number): Promise<void> => invoke('cancel_stocktake', { stocktakeId });

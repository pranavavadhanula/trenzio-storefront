import type { Product } from '../types';

export function getProductRoutePath(product: Pick<Product, 'id' | 'handle' | 'source'>): string;
export function resolveProductByRoute(products: Product[], routeValue: string | undefined): Product | undefined;
export function isCustomerReadyShopifyProduct(product: Product | null | undefined): boolean;
export function getCatalogRenderState(isLoading: boolean, products: Product[]): 'loading' | 'ready' | 'empty';
export function createSingleFlight<T>(): (task: () => T | Promise<T>) => Promise<T>;

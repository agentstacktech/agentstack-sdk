import type { HTTPClient } from '../../client/http-client';
import { bulkCreateListings } from '../marketplace/bulkClient';
import {
  getProjectCommercePolicy,
  type ProjectCommercePolicy,
} from '../marketplace/getProjectCommercePolicy';
import { getMerchantHubSnapshot } from './getMerchantHubSnapshot';
import { getSellerDashboard } from './getSellerDashboard';
import { getMerchantShelfStats } from './getShelfStats';
import { listIncomingOrders } from './listIncomingOrders';
import { listProjectListings } from './listProjectListings';
import {
  bulkDeactivateListings,
  bulkSyncStalePrices,
  deactivateListing,
  reindexListing,
  syncListingPrice,
  updateMerchantListing,
} from './merchantListingMutations';
import type {
  ListProjectListingsParams,
  UpdateMerchantListingBody,
} from './types';
import { updateMerchantPolicy } from './updateMerchantPolicy';
import {
  deleteMerchantCoupon,
  listCouponRegistry,
  listMerchantCoupons,
  upsertMerchantCoupon,
} from './merchantCoupons';
import { getMerchantFeatured, putMerchantFeatured } from './merchantFeatured';

/** Consolidated merchant REST client — wraps standalone merchant helpers. */
export class MerchantClient {
  constructor(private readonly http: HTTPClient) {}

  async createListing(data: Record<string, unknown>, projectId?: number): Promise<unknown> {
    const path = '/commerce/merchant/listings';
    const response = await this.http.post(projectId ? path + '?project_id=' + encodeURIComponent(projectId) : path, data);
    return response.data?.listing ?? response.data;
  }

  bulkCreate(
    projectId: number,
    body: Parameters<typeof bulkCreateListings>[2],
  ) {
    return bulkCreateListings(this.http, projectId, body);
  }

  getShelfStats(projectId: number) {
    return getMerchantShelfStats(this.http, projectId);
  }

  getDashboard(projectId: number) {
    return getSellerDashboard(this.http, projectId);
  }

  getHubSnapshot(
    projectId: number,
    opts?: { listingsLimit?: number; ordersLimit?: number },
  ) {
    return getMerchantHubSnapshot(this.http, projectId, opts);
  }

  listProjectListings(params: ListProjectListingsParams) {
    return listProjectListings(this.http, params);
  }

  listIncomingOrders(
    projectId: number,
    opts?: { page?: number; limit?: number },
  ) {
    return listIncomingOrders(this.http, projectId, opts);
  }

  updateListing(
    projectId: number,
    listingUuid: string,
    body: UpdateMerchantListingBody,
  ) {
    return updateMerchantListing(this.http, projectId, listingUuid, body);
  }

  deactivateListing(projectId: number, listingUuid: string) {
    return deactivateListing(this.http, projectId, listingUuid);
  }

  syncListingPrice(projectId: number, listingUuid: string) {
    return syncListingPrice(this.http, projectId, listingUuid);
  }

  reindexListing(projectId: number, listingUuid: string) {
    return reindexListing(this.http, projectId, listingUuid);
  }

  bulkDeactivate(projectId: number, uuids: string[]) {
    return bulkDeactivateListings(this.http, projectId, uuids);
  }

  bulkSyncStalePrices(projectId: number) {
    return bulkSyncStalePrices(this.http, projectId);
  }

  getPolicy(projectId: number): Promise<ProjectCommercePolicy> {
    return getProjectCommercePolicy(this.http, projectId);
  }

  updatePolicy(projectId: number, policy: ProjectCommercePolicy) {
    return updateMerchantPolicy(this.http, { projectId, ...policy });
  }

  listCoupons(projectId: number) {
    return listMerchantCoupons(this.http, projectId);
  }

  listCouponRegistry(projectId: number) {
    return listCouponRegistry(this.http, projectId);
  }

  upsertCoupon(projectId: number, payload: Record<string, unknown>, editingCode?: string | null) {
    return upsertMerchantCoupon(this.http, projectId, payload, editingCode);
  }

  deleteCoupon(projectId: number, code: string) {
    return deleteMerchantCoupon(this.http, projectId, code);
  }

  getFeatured(projectId: number) {
    return getMerchantFeatured(this.http, projectId);
  }

  putFeatured(projectId: number, listingUuids: string[]) {
    return putMerchantFeatured(this.http, projectId, listingUuids);
  }
}

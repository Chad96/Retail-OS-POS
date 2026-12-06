import { apiDownload, apiRequest } from './client.js';

/**
 * Typed wrappers for the backend REST API (v1). Business-scoped calls send
 * `X-Business-Id` automatically; the server decides what the caller may do.
 *
 * @typedef {{ id: string, key: string, name: string }} RoleRef
 * @typedef {{
 *   businessId: string, businessName: string, role: RoleRef, permissions: string[],
 *   allBranches: boolean, branchIds: string[],
 * }} Membership
 * @typedef {{ user: { id: string, email: string | null, fullName: string }, memberships: Membership[] }} Me
 * @typedef {{ id: string, name: string, vatNumber: string | null, currencyCode: string, timezone: string }} Business
 * @typedef {{ id: string, name: string, code: string, address: string | null, phone: string | null, isActive: boolean }} Branch
 * @typedef {{
 *   id: string, userId: string, email: string | null, fullName: string, role: RoleRef,
 *   status: 'active' | 'disabled', allBranches: boolean, branchIds: string[], joinedAt: string,
 * }} Member
 * @typedef {{ id: string, key: string, name: string, isSystem: boolean, permissions: string[] }} Role
 * @typedef {{
 *   id: string, email: string, roleId: string, allBranches: boolean, branchIds: string[],
 *   status: 'pending' | 'expired', expiresAt: string, createdAt: string,
 * }} Invitation
 * @typedef {{ id: string, name: string, isActive: boolean }} Category
 * @typedef {{ rateBps: number, effectiveFrom: string }} TaxRate
 * @typedef {{
 *   id: string, name: string, treatment: 'standard' | 'zero_rated' | 'exempt', isActive: boolean,
 *   currentRateBps: number | null, rates: TaxRate[],
 * }} TaxCategory
 * @typedef {{ rateBps: number | null, amountCents: number, exclusiveCents: number }} Vat
 * @typedef {{
 *   id: string, name: string, sku: string, sellingPriceCents: number, costPriceCents: number | null,
 *   isDefault: boolean, isActive: boolean, barcodes: Array<{ id: string, code: string }>, vat: Vat,
 * }} Variant
 * @typedef {{
 *   id: string, name: string, imageUrl: string | null, category: { id: string, name: string } | null,
 *   taxCategory: { id: string, name: string }, unit: string, trackStock: boolean, isActive: boolean,
 *   variantCount: number,
 *   defaultVariant: { id: string, sku: string, sellingPriceCents: number, costPriceCents: number | null } | null,
 *   priceFromCents: number | null, priceToCents: number | null,
 * }} ProductSummary
 * @typedef {{ items: ProductSummary[], total: number, page: number, pageSize: number }} ProductList
 * @typedef {{
 *   id: string, name: string, imageUrl: string | null, description: string | null,
 *   category: { id: string, name: string } | null,
 *   taxCategory: { id: string, name: string, treatment: string, currentRateBps: number | null },
 *   unit: string, trackStock: boolean, isActive: boolean, version: number,
 *   createdAt: string, updatedAt: string, variants: Variant[],
 * }} ProductDetail
 * @typedef {{
 *   variantId: string, productId: string, productName: string, variantName: string, sku: string,
 *   unit: string, quantity: number, reorderLevel: number | null, isLow: boolean,
 *   costPriceCents: number | null, valueCents: number | null,
 * }} StockItem
 * @typedef {{ items: StockItem[], total: number, page: number, pageSize: number }} StockList
 * @typedef {{ created: number, updated: number, skipped: number, categoriesCreated: number, dryRun: boolean }} ProductImportResult
 * @typedef {{ variant: Variant, product: { id: string, name: string, isActive: boolean, unit: string, trackStock: boolean, taxCategory: { id: string, name: string, treatment: string, currentRateBps: number | null } } }} VariantLookup
 * @typedef {{
 *   saleId: string, invoiceNumber: string, totalCents: number, vatCents: number, roundingCents: number,
 *   amountDueCents: number, changeCents: number,
 *   negativeStock: Array<{ variantId: string, description: string, quantityAfter: number }>,
 *   replayed: boolean,
 *   loyalty: { earned: number, redeemed: number, balance: number } | null,
 * }} SaleResult
 * @typedef {{
 *   id: string, invoiceNumber: string, branch: { id: string, name: string },
 *   cashierName: string | null, createdAt: string, itemCount: number,
 *   totalCents: number, amountDueCents: number, vatCents: number, refundedCents: number,
 * }} SaleSummary
 * @typedef {{ items: SaleSummary[], total: number, page: number, pageSize: number }} SaleList
 * @typedef {{
 *   lineNo: number, variantId: string, description: string, sku: string, unit: string,
 *   quantity: number, unitPriceCents: number, grossCents: number, discountCents: number,
 *   totalCents: number, vatCents: number, vatRateBps: number,
 *   taxTreatment: 'standard' | 'zero_rated' | 'exempt', taxCategoryName: string,
 *   refundedQuantity: number,
 * }} SaleItem
 * @typedef {{
 *   method: 'cash' | 'card', amountCents: number, tenderedCents: number | null,
 *   changeCents: number | null, reference: string | null,
 * }} SalePayment
 * @typedef {{
 *   rateBps: number, treatment: 'standard' | 'zero_rated' | 'exempt',
 *   exclusiveCents: number, vatCents: number, inclusiveCents: number,
 * }} VatSummaryLine
 * @typedef {{
 *   id: string, creditNumber: string, kind: 'refund' | 'exchange', createdAt: string,
 *   totalCents: number, paidOutCents: number, reason: string, processedByName: string | null,
 * }} SaleRefund
 * @typedef {SaleSummary & {
 *   customer: { id: string, name: string, anonymised: boolean } | null,
 *   loyalty: { earned: number, redeemed: number, rewardName: string | null, balance: number | null } | null,
 *   refunds: SaleRefund[], refundableCardCents: number,
 *   receipt: {
 *     businessName: string, vatNumber: string | null, branchAddress: string | null,
 *     branchPhone: string | null, timezone: string,
 *   },
 *   status: 'completed', subtotalCents: number, discountCents: number, roundingCents: number,
 *   changeCents: number, discountReason: string | null, note: string | null,
 *   items: SaleItem[], payments: SalePayment[], vatSummary: VatSummaryLine[],
 * }} SaleDetail
 * @typedef {{
 *   id: string, branchId: string, label: string | null, summary: string, itemCount: number,
 *   parkedByName: string | null, createdAt: string,
 * }} ParkedSale
 * @typedef {{
 *   variantId: string, quantity: number,
 *   discount?: { type: 'percent' | 'amount', value: number },
 *   product: null | {
 *     productId: string, name: string, variantName: string, sku: string, unit: string,
 *     unitPriceCents: number, rateBps: number, tracksStock: boolean, imageUrl: string | null,
 *   },
 * }} ResumedLine
 * @typedef {{
 *   id: string, label: string | null,
 *   discount?: { type: 'percent' | 'amount', value: number, reason?: string },
 *   lines: ResumedLine[],
 * }} ResumedSale
 * @typedef {{
 *   itemCount: number, lowCount: number, outCount: number, valueCents: number | null,
 *   uncostedCount: number,
 * }} StockSummary
 * @typedef {{
 *   id: string, variantId: string, productName: string, variantName: string, sku: string,
 *   quantityDelta: number, quantityAfter: number, reason: string, note: string | null,
 *   reversesMovementId: string | null, reversed: boolean, actorName: string | null,
 *   createdAt: string,
 * }} StockMovement
 * @typedef {{ items: StockMovement[], total: number, page: number, pageSize: number }} MovementList
 * @typedef {{
 *   id: string, from: { id: string, name: string }, to: { id: string, name: string },
 *   status: 'in_transit' | 'received' | 'cancelled', note: string | null, itemCount: number,
 *   createdAt: string, receivedAt: string | null, cancelledAt: string | null,
 * }} TransferSummary
 * @typedef {{ items: TransferSummary[], total: number, page: number, pageSize: number }} TransferList
 * @typedef {{
 *   variantId: string, productName: string, variantName: string, sku: string, unit: string,
 *   quantitySent: number, quantityReceived: number | null,
 * }} TransferItem
 * @typedef {TransferSummary & {
 *   createdByName: string | null, receivedByName: string | null, items: TransferItem[],
 * }} TransferDetail
 * @typedef {{
 *   id: string, branch: { id: string, name: string }, name: string,
 *   category: { id: string, name: string } | null, status: 'counting' | 'completed' | 'cancelled',
 *   startedAt: string, startedByName: string | null, completedAt: string | null,
 *   cancelledAt: string | null,
 * }} Stocktake
 * @typedef {{ items: Stocktake[], total: number, page: number, pageSize: number }} StocktakeList
 * @typedef {Stocktake & { progress: { total: number, counted: number, withVariance: number } }} StocktakeDetail
 * @typedef {{
 *   variantId: string, productName: string, variantName: string, sku: string, unit: string,
 *   expected: number | null, counted: number | null, variance: number | null,
 * }} StocktakeLine
 * @typedef {{ items: StocktakeLine[], total: number, page: number, pageSize: number }} StocktakeLines
 */

/** @returns {Promise<Me>} */
export const getMe = () => apiRequest('/v1/me', { auth: true });

/**
 * @param {{ name: string, vatNumber?: string, branchName: string, branchCode: string }} body
 * @returns {Promise<{ businessId: string }>}
 */
export const createBusiness = (body) =>
  apiRequest('/v1/businesses', { method: 'POST', auth: true, json: body });

/** @returns {Promise<Business>} */
export const getBusiness = () => apiRequest('/v1/business', { business: true });

/**
 * @param {{ name?: string, vatNumber?: string | null }} body
 * @returns {Promise<Business>}
 */
export const updateBusiness = (body) =>
  apiRequest('/v1/business', { method: 'PATCH', business: true, json: body });

/** @returns {Promise<Branch[]>} */
export const listBranches = () => apiRequest('/v1/branches', { business: true });

/**
 * @param {{ name: string, code: string, address?: string, phone?: string }} body
 * @returns {Promise<Branch>}
 */
export const createBranch = (body) =>
  apiRequest('/v1/branches', { method: 'POST', business: true, json: body });

/**
 * @param {string} branchId
 * @param {{ name?: string, address?: string | null, phone?: string | null, isActive?: boolean }} body
 * @returns {Promise<Branch>}
 */
export const updateBranch = (branchId, body) =>
  apiRequest(`/v1/branches/${encodeURIComponent(branchId)}`, {
    method: 'PATCH',
    business: true,
    json: body,
  });

/** @returns {Promise<Member[]>} */
export const listEmployees = () => apiRequest('/v1/employees', { business: true });

/**
 * @param {string} membershipId
 * @param {{ roleId?: string, status?: 'active' | 'disabled', allBranches?: boolean, branchIds?: string[] }} body
 */
export const updateEmployee = (membershipId, body) =>
  apiRequest(`/v1/employees/${encodeURIComponent(membershipId)}`, {
    method: 'PATCH',
    business: true,
    json: body,
  });

/** @returns {Promise<Role[]>} */
export const listRoles = () => apiRequest('/v1/roles', { business: true });

/** @returns {Promise<Invitation[]>} */
export const listInvitations = () => apiRequest('/v1/invitations', { business: true });

/**
 * @param {{ email: string, roleId: string, allBranches: boolean, branchIds: string[] }} body
 * @returns {Promise<{ id: string, token: string, expiresAt: string }>}
 */
export const createInvitation = (body) =>
  apiRequest('/v1/invitations', { method: 'POST', business: true, json: body });

/** @param {string} invitationId */
export const revokeInvitation = (invitationId) =>
  apiRequest(`/v1/invitations/${encodeURIComponent(invitationId)}`, {
    method: 'DELETE',
    business: true,
  });

/**
 * @param {string} token
 * @returns {Promise<{ businessId: string }>}
 */
export const acceptInvitation = (token) =>
  apiRequest('/v1/invitations/accept', { method: 'POST', auth: true, json: { token } });

// ---- Catalogue (Phase 3a) ---------------------------------------------------

/**
 * @param {boolean} [includeArchived]
 * @returns {Promise<Category[]>}
 */
export const listCategories = (includeArchived = false) =>
  apiRequest(`/v1/categories?includeArchived=${includeArchived}`, { business: true });

/**
 * @param {string} name
 * @returns {Promise<Category>}
 */
export const createCategory = (name) =>
  apiRequest('/v1/categories', { method: 'POST', business: true, json: { name } });

/**
 * @param {string} categoryId
 * @param {{ name?: string, isActive?: boolean }} body
 * @returns {Promise<Category>}
 */
export const updateCategory = (categoryId, body) =>
  apiRequest(`/v1/categories/${encodeURIComponent(categoryId)}`, {
    method: 'PATCH',
    business: true,
    json: body,
  });

/** @returns {Promise<TaxCategory[]>} */
export const listTaxCategories = () => apiRequest('/v1/tax-categories', { business: true });

/**
 * @param {{ name: string, treatment: 'standard' | 'zero_rated' | 'exempt', rateBps: number, effectiveFrom?: string }} body
 * @returns {Promise<{ id: string }>}
 */
export const createTaxCategory = (body) =>
  apiRequest('/v1/tax-categories', { method: 'POST', business: true, json: body });

/**
 * Adds a NEW dated rate (earlier rates are never changed).
 * @param {string} taxCategoryId
 * @param {{ rateBps: number, effectiveFrom: string }} body
 */
export const addTaxRate = (taxCategoryId, body) =>
  apiRequest(`/v1/tax-categories/${encodeURIComponent(taxCategoryId)}/rates`, {
    method: 'POST',
    business: true,
    json: body,
  });

/**
 * @param {{ query?: string, categoryId?: string, status?: 'active' | 'archived' | 'all', page?: number, pageSize?: number }} [params]
 * @returns {Promise<ProductList>}
 */
export const listProducts = (params = {}) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const suffix = search.size ? `?${search}` : '';
  return apiRequest(`/v1/products${suffix}`, { business: true });
};

/**
 * @param {string} productId
 * @returns {Promise<ProductDetail>}
 */
export const getProduct = (productId) =>
  apiRequest(`/v1/products/${encodeURIComponent(productId)}`, { business: true });

/**
 * @param {{
 *   name: string, description?: string, categoryId?: string | null, taxCategoryId: string,
 *   unit: string, trackStock: boolean, sku: string, variantName?: string,
 *   sellingPriceCents: number, costPriceCents?: number, barcodes?: string[],
 * }} body
 * @returns {Promise<{ productId: string, variantId: string }>}
 */
export const createProduct = (body) =>
  apiRequest('/v1/products', { method: 'POST', business: true, json: body });

/**
 * @param {string} productId
 * @param {{ name?: string, description?: string | null, categoryId?: string | null, taxCategoryId?: string, unit?: string, trackStock?: boolean, isActive?: boolean }} body
 */
export const updateProduct = (productId, body) =>
  apiRequest(`/v1/products/${encodeURIComponent(productId)}`, {
    method: 'PATCH',
    business: true,
    json: body,
  });

/**
 * @param {string} productId
 * @param {{ name?: string, sku: string, sellingPriceCents: number, costPriceCents?: number, barcodes?: string[] }} body
 * @returns {Promise<{ variantId: string }>}
 */
export const addVariant = (productId, body) =>
  apiRequest(`/v1/products/${encodeURIComponent(productId)}/variants`, {
    method: 'POST',
    business: true,
    json: body,
  });

/**
 * @param {string} variantId
 * @param {{ name?: string, sku?: string, sellingPriceCents?: number, costPriceCents?: number, isActive?: boolean }} body
 */
export const updateVariant = (variantId, body) =>
  apiRequest(`/v1/variants/${encodeURIComponent(variantId)}`, {
    method: 'PATCH',
    business: true,
    json: body,
  });

/**
 * @param {string} variantId
 * @param {string} code
 * @returns {Promise<{ id: string, code: string }>}
 */
export const addBarcode = (variantId, code) =>
  apiRequest(`/v1/variants/${encodeURIComponent(variantId)}/barcodes`, {
    method: 'POST',
    business: true,
    json: { code },
  });

/** @param {string} barcodeId */
export const removeBarcode = (barcodeId) =>
  apiRequest(`/v1/barcodes/${encodeURIComponent(barcodeId)}`, {
    method: 'DELETE',
    business: true,
  });

// ---- Stock (Phase 3b) -------------------------------------------------------

/**
 * @param {string} branchId
 * @param {{ query?: string, status?: 'all' | 'low' | 'out', page?: number, pageSize?: number }} [params]
 * @returns {Promise<StockList>}
 */
export const listStock = (branchId, params = {}) => {
  const search = new URLSearchParams({ branchId });
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  return apiRequest(`/v1/stock?${search}`, { business: true });
};

/**
 * @param {string} branchId
 * @returns {Promise<StockSummary>}
 */
export const getStockSummary = (branchId) =>
  apiRequest(`/v1/stock/summary?branchId=${encodeURIComponent(branchId)}`, { business: true });

/**
 * @param {string} branchId
 * @param {{ variantId?: string, page?: number, pageSize?: number }} [params]
 * @returns {Promise<MovementList>}
 */
export const listStockMovements = (branchId, params = {}) => {
  const search = new URLSearchParams({ branchId });
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  return apiRequest(`/v1/stock/movements?${search}`, { business: true });
};

/**
 * Positive quantity adds stock, negative removes it.
 * @param {{ branchId: string, variantId: string, quantity: number, reason: string, note?: string }} body
 * @returns {Promise<{ movementId: string, quantityAfter: number }>}
 */
export const adjustStock = (body) =>
  apiRequest('/v1/stock/adjustments', { method: 'POST', business: true, json: body });

/**
 * @param {string} movementId
 * @param {string} [note]
 * @returns {Promise<{ movementId: string, quantityAfter: number }>}
 */
export const reverseStockMovement = (movementId, note) =>
  apiRequest(`/v1/stock/movements/${encodeURIComponent(movementId)}/reverse`, {
    method: 'POST',
    business: true,
    json: note ? { note } : {},
  });

/**
 * @param {{ branchId: string, variantId: string, reorderLevel: number | null }} body
 */
export const setReorderLevel = (body) =>
  apiRequest('/v1/stock/reorder-level', { method: 'PUT', business: true, json: body });

// ---- Transfers and stocktakes (Phase 3c) ------------------------------------

/**
 * Transfers that send stock from, or deliver stock to, a branch.
 * @param {string} branchId
 * @param {{ status?: 'all' | 'in_transit' | 'received' | 'cancelled', page?: number, pageSize?: number }} [params]
 * @returns {Promise<TransferList>}
 */
export const listTransfers = (branchId, params = {}) => {
  const search = new URLSearchParams({ branchId });
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  return apiRequest(`/v1/transfers?${search}`, { business: true });
};

/**
 * @param {string} transferId
 * @returns {Promise<TransferDetail>}
 */
export const getTransfer = (transferId) =>
  apiRequest(`/v1/transfers/${encodeURIComponent(transferId)}`, { business: true });

/**
 * Sending takes the stock out of the source branch straight away.
 * @param {{ fromBranchId: string, toBranchId: string, note?: string, items: Array<{ variantId: string, quantity: number }> }} body
 * @returns {Promise<{ id: string }>}
 */
export const createTransfer = (body) =>
  apiRequest('/v1/transfers', { method: 'POST', business: true, json: body });

/**
 * Items not listed are taken as received in full.
 * @param {string} transferId
 * @param {Array<{ variantId: string, quantity: number }>} [shortItems]
 * @returns {Promise<{ shortItems: number }>}
 */
export const receiveTransfer = (transferId, shortItems) =>
  apiRequest(`/v1/transfers/${encodeURIComponent(transferId)}/receive`, {
    method: 'POST',
    business: true,
    json: shortItems && shortItems.length > 0 ? { items: shortItems } : {},
  });

/** @param {string} transferId */
export const cancelTransfer = (transferId) =>
  apiRequest(`/v1/transfers/${encodeURIComponent(transferId)}/cancel`, {
    method: 'POST',
    business: true,
  });

/**
 * @param {string} branchId
 * @param {{ status?: 'all' | 'counting' | 'completed' | 'cancelled', page?: number, pageSize?: number }} [params]
 * @returns {Promise<StocktakeList>}
 */
export const listStocktakes = (branchId, params = {}) => {
  const search = new URLSearchParams({ branchId });
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  return apiRequest(`/v1/stocktakes?${search}`, { business: true });
};

/**
 * @param {string} stocktakeId
 * @returns {Promise<StocktakeDetail>}
 */
export const getStocktake = (stocktakeId) =>
  apiRequest(`/v1/stocktakes/${encodeURIComponent(stocktakeId)}`, { business: true });

/**
 * @param {string} stocktakeId
 * @param {{ query?: string, filter?: 'all' | 'uncounted' | 'variance', page?: number, pageSize?: number }} [params]
 * @returns {Promise<StocktakeLines>}
 */
export const listStocktakeLines = (stocktakeId, params = {}) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const suffix = search.size ? `?${search}` : '';
  return apiRequest(`/v1/stocktakes/${encodeURIComponent(stocktakeId)}/lines${suffix}`, {
    business: true,
  });
};

/**
 * @param {{ branchId: string, name: string, categoryId?: string | null }} body
 * @returns {Promise<{ id: string }>}
 */
export const startStocktake = (body) =>
  apiRequest('/v1/stocktakes', { method: 'POST', business: true, json: body });

/**
 * Record what was counted for one item; null clears the count.
 * @param {string} stocktakeId
 * @param {string} variantId
 * @param {number | null} counted
 * @returns {Promise<{ expected: number | null, variance: number | null }>}
 */
export const recordStocktakeCount = (stocktakeId, variantId, counted) =>
  apiRequest(`/v1/stocktakes/${encodeURIComponent(stocktakeId)}/counts`, {
    method: 'PUT',
    business: true,
    json: { variantId, counted },
  });

/**
 * @param {string} stocktakeId
 * @returns {Promise<{ adjusted: number, unchanged: number, uncounted: number }>}
 */
export const completeStocktake = (stocktakeId) =>
  apiRequest(`/v1/stocktakes/${encodeURIComponent(stocktakeId)}/complete`, {
    method: 'POST',
    business: true,
  });

/** @param {string} stocktakeId */
export const cancelStocktake = (stocktakeId) =>
  apiRequest(`/v1/stocktakes/${encodeURIComponent(stocktakeId)}/cancel`, {
    method: 'POST',
    business: true,
  });

// ---- Product CSV (Phase 3c) -------------------------------------------------

/**
 * Downloads the catalogue as a CSV file.
 * @param {{ status?: 'active' | 'archived' | 'all', categoryId?: string }} [params]
 * @returns {Promise<{ blob: Blob, filename: string }>}
 */
export const exportProductsCsv = (params = {}) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const suffix = search.size ? `?${search}` : '';
  return apiDownload(`/v1/products/export${suffix}`, { fallbackName: 'products.csv' });
};

/**
 * With `dryRun` the file is checked and the result reported, but nothing is saved.
 * A bad file fails with an ApiError whose `details.rows` lists each problem.
 *
 * @param {string} csvText
 * @param {{ dryRun: boolean, updateExisting: boolean }} options
 * @returns {Promise<{ created: number, updated: number, skipped: number, categoriesCreated: number, dryRun: boolean }>}
 */
export const importProductsCsv = (csvText, { dryRun, updateExisting }) =>
  apiRequest(`/v1/products/import?dryRun=${dryRun}&updateExisting=${updateExisting}`, {
    method: 'POST',
    business: true,
    body: csvText,
    headers: { 'Content-Type': 'text/csv' },
  });

// ---- Product pictures (Phase 3c) --------------------------------------------

/**
 * Uploads the product's main picture (JPEG, PNG or WebP, up to 5 MB). The
 * server checks it and shrinks it; the file's own type is only a hint.
 *
 * @param {string} productId
 * @param {File} file
 * @returns {Promise<{ imageUrl: string | null }>}
 */
export const uploadProductImage = (productId, file) =>
  apiRequest(`/v1/products/${encodeURIComponent(productId)}/image`, {
    method: 'PUT',
    business: true,
    body: file,
    headers: { 'Content-Type': file.type },
  });

/** @param {string} productId */
export const removeProductImage = (productId) =>
  apiRequest(`/v1/products/${encodeURIComponent(productId)}/image`, {
    method: 'DELETE',
    business: true,
  });

// ---- Checkout (Phase 4) ------------------------------------------------------

/**
 * Finds a sellable item by an exact barcode, or by SKU. Resolves to null when
 * nothing matches (rather than failing), so a scan of an unknown code is a
 * normal, recoverable event at the till.
 *
 * @param {string} code
 * @returns {Promise<VariantLookup | null>}
 */
export const lookupVariant = async (code) => {
  try {
    return await apiRequest(`/v1/variants/lookup?code=${encodeURIComponent(code)}`, {
      business: true,
    });
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 404) return null;
    throw error;
  }
};

/**
 * Rings up a sale. The server prices it: only WHAT is sold and HOW it is paid
 * are sent. Sending the same `idempotencyKey` again returns the first sale
 * instead of charging twice, so a retry after a dropped connection is safe.
 *
 * @param {{
 *   branchId: string,
 *   idempotencyKey: string,
 *   items: Array<{ variantId: string, quantity: number, discount?: { type: 'percent' | 'amount', value: number } }>,
 *   discount?: { type: 'percent' | 'amount', value: number, reason?: string },
 *   payments: Array<{ method: 'cash', tenderedCents: number } | { method: 'card', amountCents: number, reference: string }>,
 *   note?: string,
 *   customerId?: string,
 *   rewardId?: string,
 * }} body
 * @returns {Promise<SaleResult>}
 */
export const createSale = (body) =>
  apiRequest('/v1/sales', { method: 'POST', business: true, json: body });

// ---- Receipts, sales history and parked sales (Phase 4b) -----------------------

/**
 * A branch's completed sales, newest first.
 *
 * @param {string} branchId
 * @param {{ query?: string, from?: string, to?: string, cashierId?: string, page?: number, pageSize?: number }} [options]
 *   `from` and `to` are calendar days (YYYY-MM-DD) in the business's own time zone.
 * @returns {Promise<SaleList>}
 */
export const listSales = (branchId, options = {}) => {
  const params = new URLSearchParams({ branchId });
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined && value !== '') params.set(name, String(value));
  }
  return apiRequest(`/v1/sales?${params}`, { business: true });
};

/**
 * One completed sale with its lines, payments and VAT summary: everything a
 * receipt shows. These are the server's numbers, never recalculated here.
 *
 * @param {string} saleId
 * @returns {Promise<SaleDetail>}
 */
export const getSale = (saleId) => apiRequest(`/v1/sales/${saleId}`, { business: true });

/**
 * The sales set aside at a branch, oldest first.
 *
 * @param {string} branchId
 * @returns {Promise<{ items: ParkedSale[] }>}
 */
export const listParkedSales = (branchId) =>
  apiRequest(`/v1/parked-sales?branchId=${encodeURIComponent(branchId)}`, { business: true });

/**
 * Sets a basket aside. Only WHAT is in it is sent, never a price. Nothing is
 * charged and no stock moves.
 *
 * @param {{
 *   branchId: string,
 *   label?: string,
 *   items: Array<{ variantId: string, quantity: number, discount?: { type: 'percent' | 'amount', value: number } }>,
 *   discount?: { type: 'percent' | 'amount', value: number, reason?: string },
 * }} body
 * @returns {Promise<ParkedSale>}
 */
export const parkSale = (body) =>
  apiRequest('/v1/parked-sales', { method: 'POST', business: true, json: body });

/**
 * Takes a parked sale back to the till, priced as of now. It leaves the list in
 * the same step, so two tills cannot both pick it up.
 *
 * @param {string} parkedId
 * @returns {Promise<ResumedSale>}
 */
export const resumeParkedSale = (parkedId) =>
  apiRequest(`/v1/parked-sales/${parkedId}/resume`, { method: 'POST', business: true });

/** @param {string} parkedId */
export const discardParkedSale = (parkedId) =>
  apiRequest(`/v1/parked-sales/${parkedId}`, { method: 'DELETE', business: true });

// ---- Refunds and exchanges (Phase 4c) --------------------------------------------

/**
 * @typedef {{
 *   refundId: string, creditNumber: string, saleId: string, totalCents: number,
 *   vatCents: number, roundingCents: number, paidOutCents: number, replayed: boolean,
 * }} RefundResult
 * @typedef {{
 *   id: string, creditNumber: string, kind: 'refund' | 'exchange', saleId: string,
 *   invoiceNumber: string, branch: { id: string, name: string }, processedByName: string | null,
 *   createdAt: string, reason: string, note: string | null, itemCount: number,
 *   totalCents: number, vatCents: number, roundingCents: number, paidOutCents: number,
 *   receipt: {
 *     businessName: string, vatNumber: string | null, branchAddress: string | null,
 *     branchPhone: string | null, timezone: string,
 *   },
 *   items: Array<{
 *     lineNo: number, description: string, sku: string, unit: string, quantity: number,
 *     unitPriceCents: number, totalCents: number, vatCents: number, vatRateBps: number,
 *     taxTreatment: 'standard' | 'zero_rated' | 'exempt', restocked: boolean,
 *   }>,
 *   payments: Array<{ method: 'cash' | 'card', amountCents: number, reference: string | null }>,
 *   vatSummary: VatSummaryLine[],
 * }} RefundDetail
 */

/**
 * Refunds some or all of a sale (a credit note). Only WHICH lines and HOW MANY
 * are sent, plus how the money goes back: the server works out every amount
 * from what the customer actually paid. Sending the same `idempotencyKey` again
 * returns the first refund instead of paying out twice.
 *
 * @param {string} saleId
 * @param {{
 *   branchId: string,
 *   idempotencyKey: string,
 *   kind?: 'refund' | 'exchange',
 *   reason: string,
 *   note?: string,
 *   items: Array<{ lineNo: number, quantity: number, restock: boolean }>,
 *   payments: Array<{ method: 'cash' } | { method: 'card', amountCents: number, reference: string }>,
 * }} body
 * @returns {Promise<RefundResult>}
 */
export const createRefund = (saleId, body) =>
  apiRequest(`/v1/sales/${saleId}/refunds`, { method: 'POST', business: true, json: body });

/**
 * A credit note, as it is read or printed.
 *
 * @param {string} refundId
 * @returns {Promise<RefundDetail>}
 */
export const getRefund = (refundId) => apiRequest(`/v1/refunds/${refundId}`, { business: true });

// ---- Registers and shifts (Phase 5a) ---------------------------------------------

/**
 * @typedef {{
 *   id: string, branchId: string, name: string, isActive: boolean, varianceLimitCents: number,
 *   payoutLimitCents: number,
 *   openShift: { id: string, openedByName: string | null, openedAt: string } | null,
 * }} Register
 * @typedef {{
 *   id: string, register: { id: string, name: string }, branch: { id: string, name: string },
 *   openedByName: string | null, openedAt: string, status: 'open' | 'closed',
 *   openingFloatCents: number, closedByName: string | null, closedAt: string | null,
 *   countedCents: number | null, expectedCents: number | null, varianceCents: number | null,
 *   reviewRequired: boolean, reviewedByName: string | null, reviewedAt: string | null,
 *   reviewNote: string | null,
 * }} Shift
 * @typedef {{ items: Shift[], total: number, page: number, pageSize: number }} ShiftList
 * @typedef {Shift & {
 *   varianceReason: string | null, closingNote: string | null,
 *   totals: {
 *     saleCount: number, salesTotalCents: number, refundCount: number,
 *     cashSalesCents: number | null, cardSalesCents: number | null,
 *     refundsPaidOutCents: number | null, cashRefundsCents: number | null,
 *     cardRefundsCents: number | null, cashInCents: number, cashOutCents: number,
 *     expectedCashCents: number | null,
 *   },
 *   movements: CashMovement[],
 *   header: {
 *     businessName: string, vatNumber: string | null, branchAddress: string | null,
 *     branchPhone: string | null, timezone: string,
 *   },
 * }} ShiftDetail
 * @typedef {{
 *   id: string, kind: 'cash_in' | 'cash_out' | 'payout', amountCents: number, reason: string,
 *   recordedByName: string | null, approvedByName: string | null, createdAt: string,
 * }} CashMovement
 * @typedef {{ required: boolean, shift: Shift | null }} CurrentShift
 * @typedef {{
 *   shiftId: string, countedCents: number, expectedCents: number, varianceCents: number,
 *   reviewRequired: boolean, forced: boolean,
 * }} CloseShiftResult
 */

/**
 * The registers (tills) at a branch, with who has each one open.
 *
 * @param {string} branchId
 * @returns {Promise<Register[]>}
 */
export const listRegisters = (branchId) =>
  apiRequest(`/v1/registers?branchId=${encodeURIComponent(branchId)}`, { business: true });

/** @param {{ branchId: string, name: string, varianceLimitCents?: number, payoutLimitCents?: number }} body @returns {Promise<Register>} */
export const createRegister = (body) =>
  apiRequest('/v1/registers', { method: 'POST', business: true, json: body });

/**
 * @param {string} registerId
 * @param {{ name?: string, isActive?: boolean, varianceLimitCents?: number, payoutLimitCents?: number }} body
 */
export const updateRegister = (registerId, body) =>
  apiRequest(`/v1/registers/${registerId}`, { method: 'PATCH', business: true, json: body });

/**
 * The caller's own open shift at a branch, and whether selling there needs one
 * (it does when the branch has an active register).
 *
 * @param {string} branchId
 * @returns {Promise<CurrentShift>}
 */
export const getCurrentShift = (branchId) =>
  apiRequest(`/v1/shifts/current?branchId=${encodeURIComponent(branchId)}`, { business: true });

/**
 * Opens a register with the cash counted into the drawer. The shift is tied to
 * the person by the server; nothing here names a shift or a person.
 *
 * @param {{ registerId: string, openingFloatCents: number }} body
 * @returns {Promise<Shift>}
 */
export const openShift = (body) =>
  apiRequest('/v1/shifts', { method: 'POST', business: true, json: body });

/**
 * Closes a shift with the cash counted. The server works out what SHOULD be there
 * and the difference; a difference needs a reason.
 *
 * @param {string} shiftId
 * @param {{ countedCents: number, reason?: string, note?: string }} body
 * @returns {Promise<CloseShiftResult>}
 */
export const closeShift = (shiftId, body) =>
  apiRequest(`/v1/shifts/${shiftId}/close`, { method: 'POST', business: true, json: body });

/**
 * A branch's shifts, newest first (a cashier sees only their own).
 *
 * @param {string} branchId
 * @param {{ status?: 'open' | 'closed', needsReview?: 'true', page?: number, pageSize?: number }} [options]
 * @returns {Promise<ShiftList>}
 */
export const listShifts = (branchId, options = {}) => {
  const params = new URLSearchParams({ branchId });
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined && value !== '') params.set(name, String(value));
  }
  return apiRequest(`/v1/shifts?${params}`, { business: true });
};

/** @param {string} shiftId @returns {Promise<ShiftDetail>} */
export const getShift = (shiftId) => apiRequest(`/v1/shifts/${shiftId}`, { business: true });

// ---- Cash movements and review (Phase 5b) -----------------------------------------

/**
 * Records cash in, cash out (a safe drop) or a payout (an expense) on an open
 * shift, always with a reason. A cashier may take money out up to the register's
 * payout limit; above it only a manager can record it. The server decides.
 *
 * @param {string} shiftId
 * @param {{ kind: 'cash_in' | 'cash_out' | 'payout', amountCents: number, reason: string }} body
 * @returns {Promise<{ movementId: string, kind: string, amountCents: number }>}
 */
export const recordCashMovement = (shiftId, body) =>
  apiRequest(`/v1/shifts/${shiftId}/movements`, { method: 'POST', business: true, json: body });

/**
 * A manager records that they have looked at a close the server flagged for a
 * large difference. Allowed once per shift.
 *
 * @param {string} shiftId
 * @param {{ note?: string }} body
 * @returns {Promise<{ shiftId: string, ownShift: boolean }>}
 */
export const reviewShift = (shiftId, body) =>
  apiRequest(`/v1/shifts/${shiftId}/review`, { method: 'POST', business: true, json: body });

// ---- Suppliers and purchase orders (Phase 6a) --------------------------------------

/**
 * @typedef {{
 *   id: string, name: string, contactName: string | null, phone: string | null,
 *   email: string | null, vatNumber: string | null, paymentTerms: string | null,
 *   notes: string | null, isActive: boolean, createdAt: string,
 * }} Supplier
 * @typedef {{ items: Supplier[], total: number, page: number, pageSize: number }} SupplierList
 * @typedef {'draft' | 'submitted' | 'approved' | 'partially_received' | 'received' | 'closed' | 'cancelled'} PurchaseOrderStatus
 * @typedef {{
 *   id: string, poNumber: string | null, status: PurchaseOrderStatus,
 *   supplier: { id: string, name: string }, branch: { id: string, name: string },
 *   expectedDate: string | null, totalCents: number, lineCount: number,
 *   createdByName: string | null, createdAt: string,
 * }} PurchaseOrderSummary
 * @typedef {{ items: PurchaseOrderSummary[], total: number, page: number, pageSize: number }} PurchaseOrderList
 * @typedef {{
 *   lineNo: number, variantId: string, description: string, sku: string, unit: string,
 *   quantity: number, unitCostCents: number, lineTotalCents: number, receivedQuantity: number,
 * }} PurchaseOrderLine
 * @typedef {PurchaseOrderSummary & {
 *   version: number, supplierReference: string | null, note: string | null,
 *   lines: PurchaseOrderLine[], submittedByName: string | null, submittedAt: string | null,
 *   approvalRequired: boolean | null, approvedByName: string | null, approvedAt: string | null,
 *   approvedOwn: boolean | null, declinedByName: string | null, declinedAt: string | null,
 *   declineReason: string | null, cancelledByName: string | null, cancelledAt: string | null,
 *   cancelReason: string | null, closedByName: string | null, closedAt: string | null,
 *   closeReason: string | null,
 * }} PurchaseOrderDetail
 * @typedef {{
 *   supplierId: string, branchId: string, expectedDate?: string | null,
 *   supplierReference?: string | null, note?: string | null,
 *   lines: Array<{ variantId: string, quantity: number, unitCostCents: number }>,
 * }} PurchaseOrderInput
 */

/**
 * @param {{ query?: string, status?: 'active' | 'archived' | 'all', page?: number, pageSize?: number }} [options]
 * @returns {Promise<SupplierList>}
 */
export const listSuppliers = (options = {}) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined && value !== '') params.set(name, String(value));
  }
  return apiRequest(`/v1/suppliers?${params}`, { business: true });
};

/** @param {{ name: string, contactName?: string, phone?: string, email?: string, vatNumber?: string, paymentTerms?: string, notes?: string }} body @returns {Promise<Supplier>} */
export const createSupplier = (body) =>
  apiRequest('/v1/suppliers', { method: 'POST', business: true, json: body });

/**
 * A field set to null is cleared.
 *
 * @param {string} supplierId
 * @param {Partial<{ name: string, contactName: string | null, phone: string | null, email: string | null, vatNumber: string | null, paymentTerms: string | null, notes: string | null, isActive: boolean }>} body
 */
export const updateSupplier = (supplierId, body) =>
  apiRequest(`/v1/suppliers/${supplierId}`, { method: 'PATCH', business: true, json: body });

/**
 * A branch's purchase orders, newest first.
 *
 * @param {string} branchId
 * @param {{ status?: PurchaseOrderStatus, supplierId?: string, query?: string, page?: number, pageSize?: number }} [options]
 * @returns {Promise<PurchaseOrderList>}
 */
export const listPurchaseOrders = (branchId, options = {}) => {
  const params = new URLSearchParams({ branchId });
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined && value !== '') params.set(name, String(value));
  }
  return apiRequest(`/v1/purchase-orders?${params}`, { business: true });
};

/** @param {string} purchaseOrderId @returns {Promise<PurchaseOrderDetail>} */
export const getPurchaseOrder = (purchaseOrderId) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}`, { business: true });

/**
 * Saves a new draft. Only WHICH items, how many and the agreed unit cost
 * (excluding VAT) are sent: the server works out the line totals, the order
 * total and, later, the PO number.
 *
 * @param {PurchaseOrderInput} body
 * @returns {Promise<PurchaseOrderDetail>}
 */
export const createPurchaseOrder = (body) =>
  apiRequest('/v1/purchase-orders', { method: 'POST', business: true, json: body });

/**
 * Replaces a draft. `version` is the one that was read, so nobody overwrites
 * someone else's change.
 *
 * @param {string} purchaseOrderId
 * @param {PurchaseOrderInput & { version: number }} body
 * @returns {Promise<PurchaseOrderDetail>}
 */
export const updatePurchaseOrder = (purchaseOrderId, body) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}`, {
    method: 'PUT',
    business: true,
    json: body,
  });

/** @param {string} purchaseOrderId @param {number} version @returns {Promise<PurchaseOrderDetail>} */
export const submitPurchaseOrder = (purchaseOrderId, version) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}/submit`, {
    method: 'POST',
    business: true,
    json: { version },
  });

/** @param {string} purchaseOrderId @returns {Promise<PurchaseOrderDetail>} */
export const approvePurchaseOrder = (purchaseOrderId) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}/approve`, { method: 'POST', business: true });

/** @param {string} purchaseOrderId @param {string} reason @returns {Promise<PurchaseOrderDetail>} */
export const declinePurchaseOrder = (purchaseOrderId, reason) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}/decline`, {
    method: 'POST',
    business: true,
    json: { reason },
  });

/** @param {string} purchaseOrderId @param {string} [reason] @returns {Promise<PurchaseOrderDetail>} */
export const cancelPurchaseOrder = (purchaseOrderId, reason) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}/cancel`, {
    method: 'POST',
    business: true,
    json: reason ? { reason } : {},
  });

/** @returns {Promise<{ approvalThresholdCents: number }>} */
export const getPurchasingSettings = () =>
  apiRequest('/v1/purchasing/settings', { business: true });

/** @param {number} approvalThresholdCents @returns {Promise<{ approvalThresholdCents: number }>} */
export const updatePurchasingSettings = (approvalThresholdCents) =>
  apiRequest('/v1/purchasing/settings', {
    method: 'PUT',
    business: true,
    json: { approvalThresholdCents },
  });

// ---- Receiving goods, and cost history (Phase 6b) ------------------------------------

/**
 * @typedef {'draft' | 'confirmed' | 'discarded'} ReceiptStatus
 * @typedef {{
 *   id: string, grnNumber: string | null, status: ReceiptStatus,
 *   purchaseOrder: { id: string, poNumber: string | null },
 *   supplier: { id: string, name: string }, branch: { id: string, name: string },
 *   supplierInvoiceRef: string | null, receivedOn: string, totalCostCents: number,
 *   lineCount: number, createdByName: string | null, createdAt: string, confirmedAt: string | null,
 * }} ReceiptSummary
 * @typedef {{
 *   lineNo: number, orderLineNo: number, variantId: string, description: string, sku: string,
 *   unit: string, quantity: number, orderedQuantity: number, unitCostCents: number,
 *   lineTotalCents: number, updateCost: boolean,
 * }} ReceiptLine
 * @typedef {ReceiptSummary & {
 *   version: number, supplierInvoiceTotalCents: number | null, note: string | null,
 *   lines: ReceiptLine[], confirmedByName: string | null, discardedByName: string | null,
 *   discardedAt: string | null,
 * }} ReceiptDetail
 * @typedef {{
 *   supplierInvoiceRef?: string | null, supplierInvoiceTotalCents?: number | null,
 *   receivedOn?: string | null, note?: string | null,
 *   lines: Array<{ lineNo: number, quantity: number, unitCostCents?: number, updateCost: boolean }>,
 * }} ReceiptInput
 * @typedef {{
 *   goodsReceiptId: string, grnNumber: string, orderStatus: string, linesReceived: number,
 *   costsUpdated: number,
 * }} ConfirmReceiptResult
 * @typedef {{
 *   id: string, oldCostCents: number | null, newCostCents: number,
 *   source: 'initial' | 'manual' | 'purchase',
 *   goodsReceipt: { id: string, grnNumber: string | null } | null,
 *   changedByName: string | null, createdAt: string,
 * }} CostHistoryItem
 * @typedef {{ items: CostHistoryItem[], total: number, page: number, pageSize: number }} CostHistory
 * @typedef {{
 *   goodsReceiptId: string, grnNumber: string, receivedOn: string,
 *   supplier: { id: string, name: string }, poNumber: string | null, quantity: number,
 *   unitCostCents: number,
 * }} PurchaseHistoryItem
 * @typedef {{ items: PurchaseHistoryItem[], total: number, page: number, pageSize: number }} PurchaseHistory
 */

/** The goods-received notes written against one purchase order, oldest first. @param {string} purchaseOrderId @returns {Promise<ReceiptSummary[]>} */
export const listOrderReceipts = (purchaseOrderId) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}/receipts`, { business: true });

/** @param {string} receiptId @returns {Promise<ReceiptDetail>} */
export const getReceipt = (receiptId) =>
  apiRequest(`/v1/receipts/${receiptId}`, { business: true });

/**
 * Saves a draft COUNT of what arrived. Nothing moves in stock until it is confirmed.
 * Only which order line, how many and the unit cost on the delivery (excluding VAT)
 * are sent: the server works out totals and, on confirmation, the number.
 *
 * @param {string} purchaseOrderId
 * @param {ReceiptInput} body
 * @returns {Promise<ReceiptDetail>}
 */
export const createReceipt = (purchaseOrderId, body) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}/receipts`, {
    method: 'POST',
    business: true,
    json: body,
  });

/** @param {string} receiptId @param {ReceiptInput & { version: number }} body @returns {Promise<ReceiptDetail>} */
export const updateReceipt = (receiptId, body) =>
  apiRequest(`/v1/receipts/${receiptId}`, { method: 'PUT', business: true, json: body });

/**
 * Confirms a count: the goods go into stock, costs may update and the note gets its number.
 *
 * @param {string} receiptId
 * @param {number} version
 * @returns {Promise<ConfirmReceiptResult>}
 */
export const confirmReceipt = (receiptId, version) =>
  apiRequest(`/v1/receipts/${receiptId}/confirm`, {
    method: 'POST',
    business: true,
    json: { version },
  });

/** @param {string} receiptId @returns {Promise<ReceiptDetail>} */
export const discardReceipt = (receiptId) =>
  apiRequest(`/v1/receipts/${receiptId}/discard`, { method: 'POST', business: true });

/** The rest of a part-received order will not arrive: close it, with a reason. @param {string} purchaseOrderId @param {string} reason @returns {Promise<PurchaseOrderDetail>} */
export const closePurchaseOrder = (purchaseOrderId, reason) =>
  apiRequest(`/v1/purchase-orders/${purchaseOrderId}/close`, {
    method: 'POST',
    business: true,
    json: { reason },
  });

/** Every change to a product's cost price, newest first. Needs permission to see costs. @param {string} variantId @param {{ page?: number, pageSize?: number }} [options] @returns {Promise<CostHistory>} */
export const getCostHistory = (variantId, options = {}) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined) params.set(name, String(value));
  }
  return apiRequest(`/v1/variants/${variantId}/cost-history?${params}`, { business: true });
};

/** What has been bought of a product (confirmed deliveries), newest first. @param {string} variantId @param {{ page?: number, pageSize?: number }} [options] @returns {Promise<PurchaseHistory>} */
export const getPurchaseHistory = (variantId, options = {}) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined) params.set(name, String(value));
  }
  return apiRequest(`/v1/variants/${variantId}/purchases?${params}`, { business: true });
};

// ---- Customers (Phase 7a) ------------------------------------------------------------

/**
 * @typedef {{
 *   id: string, name: string, phone: string | null, isActive: boolean, anonymised: boolean,
 *   loyaltyEnrolled: boolean, loyaltyPoints: number, createdAt: string,
 * }} Customer
 * @typedef {{ visits: number, spentCents: number, refundedCents: number, lastVisitAt: string | null }} CustomerSummary
 * @typedef {Customer & {
 *   version: number, email: string | null, vatNumber: string | null, address: string | null,
 *   notes: string | null, marketingConsent: boolean, marketingConsentAt: string | null,
 *   summary: CustomerSummary | null,
 * }} CustomerDetail
 * @typedef {{ items: Customer[], total: number, page: number, pageSize: number }} CustomerList
 * @typedef {{
 *   saleId: string, invoiceNumber: string, branch: { id: string, name: string },
 *   createdAt: string, itemCount: number, totalCents: number,
 * }} CustomerPurchase
 * @typedef {{ items: CustomerPurchase[], total: number, page: number, pageSize: number }} CustomerHistory
 */

/** @param {{ query?: string, status?: 'active' | 'archived' | 'all', page?: number, pageSize?: number }} [options] @returns {Promise<CustomerList>} */
export const listCustomers = (options = {}) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined && value !== '') params.set(name, String(value));
  }
  return apiRequest(`/v1/customers?${params}`, { business: true });
};

/** Details, notes and spend only come back for people who may manage customers. @param {string} customerId @returns {Promise<CustomerDetail>} */
export const getCustomer = (customerId) =>
  apiRequest(`/v1/customers/${customerId}`, { business: true });

/**
 * Only a name is needed. A cashier can send name, phone and marketing consent; the rest
 * is for owners and managers.
 *
 * @param {{ name: string, phone?: string, email?: string, vatNumber?: string, address?: string, notes?: string, marketingConsent?: boolean }} body
 * @returns {Promise<CustomerDetail>}
 */
export const createCustomer = (body) =>
  apiRequest('/v1/customers', { method: 'POST', business: true, json: body });

/**
 * `version` is the one you loaded, so two people cannot overwrite each other. A field set
 * to null is cleared.
 *
 * @param {string} customerId
 * @param {{ version: number } & Partial<{ name: string, phone: string | null, email: string | null, vatNumber: string | null, address: string | null, notes: string | null, marketingConsent: boolean, isActive: boolean }>} body
 * @returns {Promise<CustomerDetail>}
 */
export const updateCustomer = (customerId, body) =>
  apiRequest(`/v1/customers/${customerId}`, { method: 'PUT', business: true, json: body });

/** Blanks every personal field (POPIA erasure). Sales and totals stay. @param {string} customerId @returns {Promise<CustomerDetail>} */
export const anonymiseCustomer = (customerId) =>
  apiRequest(`/v1/customers/${customerId}/anonymise`, { method: 'POST', business: true });

/** @param {string} customerId @param {{ page?: number, pageSize?: number }} [options] @returns {Promise<CustomerHistory>} */
export const getCustomerPurchases = (customerId, options = {}) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined) params.set(name, String(value));
  }
  return apiRequest(`/v1/customers/${customerId}/purchases?${params}`, { business: true });
};

// ---- Loyalty (Phase 7b) --------------------------------------------------------------

/**
 * @typedef {{ id: string, name: string, pointsCost: number, discountCents: number, isActive: boolean }} LoyaltyReward
 * @typedef {{ enabled: boolean, pointsPerRand: number, rewards: LoyaltyReward[] }} Loyalty
 * @typedef {{
 *   id: string, points: number, reason: 'earn' | 'redeem' | 'refund' | 'adjustment',
 *   note: string | null, invoiceNumber: string | null, createdByName: string | null, createdAt: string,
 * }} LoyaltyLedgerItem
 * @typedef {{ items: LoyaltyLedgerItem[], total: number, page: number, pageSize: number }} LoyaltyLedger
 */

/** Whether loyalty is on, the earning rate and the rewards. @returns {Promise<Loyalty>} */
export const getLoyalty = () => apiRequest('/v1/loyalty', { business: true });

/** @param {{ enabled: boolean, pointsPerRand: number }} body @returns {Promise<Loyalty>} */
export const updateLoyaltySettings = (body) =>
  apiRequest('/v1/loyalty/settings', { method: 'PUT', business: true, json: body });

/** @param {{ name: string, pointsCost: number, discountCents: number }} body @returns {Promise<LoyaltyReward>} */
export const createLoyaltyReward = (body) =>
  apiRequest('/v1/loyalty/rewards', { method: 'POST', business: true, json: body });

/** @param {string} rewardId @param {Partial<{ name: string, pointsCost: number, discountCents: number, isActive: boolean }>} body @returns {Promise<LoyaltyReward>} */
export const updateLoyaltyReward = (rewardId, body) =>
  apiRequest(`/v1/loyalty/rewards/${rewardId}`, { method: 'PATCH', business: true, json: body });

/** The customer joins the programme. Their consent is recorded. @param {string} customerId @returns {Promise<CustomerDetail>} */
export const enrolCustomerInLoyalty = (customerId) =>
  apiRequest(`/v1/customers/${customerId}/loyalty/enrol`, {
    method: 'POST',
    business: true,
    json: { consent: true },
  });

/** Leaving forfeits any points. @param {string} customerId @returns {Promise<CustomerDetail>} */
export const removeCustomerFromLoyalty = (customerId) =>
  apiRequest(`/v1/customers/${customerId}/loyalty/leave`, { method: 'POST', business: true });

/** @param {string} customerId @param {number} points @param {string} reason @returns {Promise<CustomerDetail>} */
export const adjustLoyaltyPoints = (customerId, points, reason) =>
  apiRequest(`/v1/customers/${customerId}/loyalty/adjust`, {
    method: 'POST',
    business: true,
    json: { points, reason },
  });

/** @param {string} customerId @param {{ page?: number, pageSize?: number }} [options] @returns {Promise<LoyaltyLedger>} */
export const getLoyaltyLedger = (customerId, options = {}) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined) params.set(name, String(value));
  }
  return apiRequest(`/v1/customers/${customerId}/loyalty?${params}`, { business: true });
};

// ---- Sales reports (Phase 8a) --------------------------------------------------------

/**
 * Money is whole cents. Cost and profit fields are null for people without permission to see costs.
 * @typedef {{
 *   salesCount: number, refundCount: number, grossSalesCents: number, refundsCents: number,
 *   netSalesCents: number, vatCents: number, netExVatCents: number, unitsSold: number,
 *   discountsCents: number, cashRoundingCents: number, averageSaleCents: number,
 *   cogsCents: number | null, grossProfitCents: number | null, marginBps: number | null,
 *   zeroCostLines: number | null,
 * }} ReportTotals
 * @typedef {{ start: string, salesCount: number, netSalesCents: number, netExVatCents: number, grossProfitCents: number | null }} ReportPoint
 * @typedef {{ method: 'cash' | 'card', receivedCents: number, refundedCents: number, netCents: number }} ReportPayment
 * @typedef {{ categoryId: string | null, name: string, units: number, netSalesCents: number, netExVatCents: number, grossProfitCents: number | null }} ReportCategory
 * @typedef {{ userId: string, name: string, salesCount: number, netSalesCents: number }} ReportEmployee
 * @typedef {{ branchId: string, name: string, salesCount: number, netSalesCents: number, netExVatCents: number, grossProfitCents: number | null }} ReportBranch
 * @typedef {{ variantId: string, description: string, sku: string, category: string, units: number, netSalesCents: number, netExVatCents: number, grossProfitCents: number | null }} ReportProduct
 * @typedef {{
 *   period: { from: string, to: string, group: 'day' | 'week' | 'month', timezone: string, branchId: string | null },
 *   canSeeCosts: boolean, totals: ReportTotals, series: ReportPoint[], byPayment: ReportPayment[],
 *   byCategory: ReportCategory[], byEmployee: ReportEmployee[], byBranch: ReportBranch[],
 *   bestProducts: ReportProduct[], slowProducts: ReportProduct[],
 * }} SalesReport
 * @typedef {{ from: string, to: string, branchId?: string, group?: 'day' | 'week' | 'month' }} SalesReportParams
 */

/** @param {Record<string, string | undefined>} params */
const query = (params) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, value);
  }
  return search.toString();
};

/**
 * The figures are worked out by the server from the sales, refunds and recorded costs; nothing
 * is calculated in the browser.
 *
 * @param {SalesReportParams} params
 * @returns {Promise<SalesReport>}
 */
export const getSalesReport = (params) =>
  apiRequest(`/v1/reports/sales?${query({ ...params })}`, { business: true });

/**
 * One section of the report as a CSV file.
 *
 * @param {'summary' | 'series' | 'products' | 'categories' | 'employees' | 'branches' | 'payments'} section
 * @param {SalesReportParams} params
 * @returns {Promise<{ blob: Blob, filename: string }>}
 */
export const exportSalesReport = (section, params) =>
  apiDownload(`/v1/reports/sales/export?${query({ ...params, section })}`, {
    fallbackName: `sales-${section}.csv`,
  });

/**
 * Stock valuation, the VAT report and register reconciliation (Phase 8b). Cost values are
 * null for people without permission to see costs.
 *
 * @typedef {{ units: number, costValueCents: number | null, retailValueCents: number }} StockValue
 * @typedef {{
 *   asOf: string, canSeeCosts: boolean,
 *   totals: StockValue & { linesInStock: number, negativeLines: number, negativeUnits: number, noCostLines: number | null },
 *   byBranch: Array<StockValue & { branchId: string, name: string }>,
 *   byCategory: Array<StockValue & { categoryId: string | null, name: string }>,
 *   topLines: Array<StockValue & { variantId: string, description: string, sku: string, category: string, noCost: boolean | null }>,
 * }} StockReport
 * @typedef {{ salesInclCents: number, salesVatCents: number, refundsInclCents: number, refundsVatCents: number, netInclCents: number, netVatCents: number, netExclCents: number }} VatAmounts
 * @typedef {{
 *   period: { from: string, to: string, timezone: string, branchId: string | null },
 *   totals: VatAmounts,
 *   byRate: Array<VatAmounts & { category: string, treatment: 'standard' | 'zero_rated' | 'exempt', rateBps: number }>,
 * }} VatReport
 * @typedef {{
 *   shiftId: string, registerId: string, registerName: string, branchId: string, branchName: string,
 *   openedBy: string, openedAt: string, closedBy: string, closedAt: string | null, status: 'open' | 'closed',
 *   openingFloatCents: number, cashSalesCents: number, cardSalesCents: number, cashRefundsCents: number,
 *   cardRefundsCents: number, cashInCents: number, cashOutCents: number, expectedCents: number,
 *   countedCents: number | null, varianceCents: number | null, varianceReason: string | null,
 *   reviewRequired: boolean, reviewed: boolean, reviewedBy: string,
 * }} ReconciliationShift
 * @typedef {{
 *   period: { from: string, to: string, timezone: string, branchId: string | null },
 *   totals: { shifts: number, openShifts: number, closedShifts: number, balancedShifts: number, overCents: number, shortCents: number, netVarianceCents: number, flaggedShifts: number, awaitingReview: number },
 *   shifts: ReconciliationShift[], truncated: boolean,
 * }} Reconciliation
 * @typedef {{ from: string, to: string, branchId?: string }} PeriodReportParams
 */

/** @param {{ branchId?: string }} params @returns {Promise<StockReport>} */
export const getStockReport = (params) =>
  apiRequest(`/v1/reports/stock?${query({ ...params })}`, { business: true });

/**
 * @param {'summary' | 'branches' | 'categories' | 'products'} section
 * @param {{ branchId?: string }} params
 */
export const exportStockReport = (section, params) =>
  apiDownload(`/v1/reports/stock/export?${query({ ...params, section })}`, {
    fallbackName: `stock-${section}.csv`,
  });

/** @param {PeriodReportParams} params @returns {Promise<VatReport>} */
export const getVatReport = (params) =>
  apiRequest(`/v1/reports/vat?${query({ ...params })}`, { business: true });

/** @param {PeriodReportParams} params */
export const exportVatReport = (params) =>
  apiDownload(`/v1/reports/vat/export?${query({ ...params })}`, { fallbackName: 'vat.csv' });

/** @param {PeriodReportParams} params @returns {Promise<Reconciliation>} */
export const getRegisterReconciliation = (params) =>
  apiRequest(`/v1/reports/registers?${query({ ...params })}`, { business: true });

/** @param {PeriodReportParams} params */
export const exportRegisterReconciliation = (params) =>
  apiDownload(`/v1/reports/registers/export?${query({ ...params })}`, {
    fallbackName: 'registers.csv',
  });

/**
 * Offline selling (Phase 9). The setting is the owner's decision; the snapshot is the
 * catalogue a till keeps on the device. It never includes cost prices or stock.
 *
 * @typedef {{ enabled: boolean, maxAgeDays: number }} OfflineSettings
 */

/** @returns {Promise<OfflineSettings>} */
export const getOfflineSettings = () => apiRequest('/v1/offline/settings', { business: true });

/** @param {OfflineSettings} body @returns {Promise<OfflineSettings>} */
export const setOfflineSettings = (body) =>
  apiRequest('/v1/offline/settings', { method: 'PUT', json: body, business: true });

/** @returns {Promise<import('../offline/catalogue-cache.js').Snapshot>} */
export const getOfflineSnapshot = () => apiRequest('/v1/offline/snapshot', { business: true });

/**
 * Sends one queued offline sale. Only what was sold and the cash handed over go up: the
 * server prices the sale from the catalogue the till used and works out every total.
 *
 * @param {import('../offline/offline-queue.js').QueueRecord} record
 * @returns {Promise<import('../offline/offline-queue.js').SyncResult & { replayed: boolean }>}
 */
export const sendOfflineSale = (record) =>
  apiRequest('/v1/offline/sales', {
    method: 'POST',
    business: true,
    json: {
      idempotencyKey: record.idempotencyKey,
      branchId: record.branchId,
      snapshotId: record.snapshotId,
      soldAt: record.soldAt,
      deviceId: record.deviceId,
      localRef: record.localRef,
      items: record.items,
      cashTenderedCents: record.cashTenderedCents,
    },
  });

/**
 * A manager's review of offline sales the server flagged (Phase 9c).
 *
 * @typedef {{ kind: 'price_changed', variantId: string, description: string, soldCents: number, currentCents: number }
 *   | { kind: 'rate_changed', variantId: string, description: string, soldBps: number, currentBps: number }
 *   | { kind: 'no_longer_for_sale', variantId: string, description: string }
 *   | { kind: 'stock_recount', variantId: string, description: string, quantityAfter: number }} OfflineConflict
 * @typedef {{
 *   saleId: string, invoiceNumber: string, branchId: string, branchName: string, cashierName: string,
 *   totalCents: number, soldAt: string, syncedAt: string, deviceId: string, localRef: string,
 *   status: 'synced' | 'needs_review' | 'reviewed', conflicts: OfflineConflict[],
 *   reviewedByName: string, reviewedAt: string | null, reviewNote: string | null,
 * }} OfflineReviewItem
 * @typedef {{ items: OfflineReviewItem[], total: number, awaitingReview: number }} OfflineReviewList
 */

/**
 * @param {{ status?: 'needs_review' | 'reviewed' | 'all', branchId?: string, page?: number, pageSize?: number }} [params]
 * @returns {Promise<OfflineReviewList>}
 */
export const listOfflineReview = (params = {}) =>
  apiRequest(
    `/v1/offline/review?${query({ ...params, page: params.page?.toString(), pageSize: params.pageSize?.toString() })}`,
    {
      business: true,
    },
  );

/** @param {string} saleId @param {{ note?: string }} body */
export const reviewOfflineSale = (saleId, body) =>
  apiRequest(`/v1/offline/sales/${encodeURIComponent(saleId)}/review`, {
    method: 'POST',
    business: true,
    json: body,
  });

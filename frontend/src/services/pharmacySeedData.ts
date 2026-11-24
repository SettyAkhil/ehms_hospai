/**
 * Clean Hospital Pharmacy Dataset Configuration.
 * All demo and seed records are permanently removed so the hospital operates
 * entirely from scratch on genuine hospital data (CSV imports, GRNs, clinical prescriptions).
 */

import type {
  AppCategory,
  AppSupplier,
  AppMedicine,
  AppBatch,
  AppPrescription,
  AppPharmacyBill,
  AppPurchaseOrder,
  AppGRN,
  AppPharmacyReturn,
  AppAuditLog,
  AppNotification,
} from "./pharmacyDb"

// ── Categories ─────────────────────────────────────────────────────────────
export const SEED_CATEGORIES: AppCategory[] = []

// ── Suppliers ──────────────────────────────────────────────────────────────
export const SEED_SUPPLIERS: AppSupplier[] = []

// ── Clean Empty Formulary Stores (0 Demo / 0 Mock Data) ─────────────────────
export const SEED_MEDICINES: AppMedicine[] = []
export const SEED_BATCHES: AppBatch[] = []
export const SEED_PRESCRIPTIONS: AppPrescription[] = []
export const SEED_BILLS: AppPharmacyBill[] = []
export const SEED_PURCHASE_ORDERS: AppPurchaseOrder[] = []
export const SEED_GRNS: AppGRN[] = []
export const SEED_RETURNS: AppPharmacyReturn[] = []
export const SEED_AUDIT_LOGS: AppAuditLog[] = []
export const SEED_NOTIFICATIONS: AppNotification[] = []

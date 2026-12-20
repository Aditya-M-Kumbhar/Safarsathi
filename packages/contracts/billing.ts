export const membershipAmount = 3000;
export const membershipCurrency = 'INR';
export const membershipCycles = 120;

export interface BillingStatus {
  enabled: boolean;
  entitled: boolean;
  paidUntil: string | null;
  subscription: { state: string; cancellationRequested: boolean } | null;
  admin?: { configured: boolean; canManage: boolean; pendingCancellations: number };
}

export interface BillingReceipt {
  invoiceId: string;
  paymentId: string;
  amountMinor: number;
  currency: string;
  paidAt: string;
  periodStart: string;
  periodEnd: string;
  refunded: boolean;
}

export interface BillingCheckout { keyId: string; subscriptionId: string }

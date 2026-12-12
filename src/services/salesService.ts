import { apiRequest } from "./api";

export type SaleItem = {
  id: string;
  saleId: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  total: number;
};

export type Sale = {
  id: string;
  marketId: string;
  userId: string;
  cashSessionId?: string | null;
  customerName?: string | null;
  customerId?: string | null;
  fiscalDocumentType: "NONE" | "NFCE" | "NFE";
  fiscalStatus: "NOT_REQUESTED" | "AWAITING_INTEGRATION" | string;
  recipientTaxId?: string | null;
  paymentMethod: string;
  terminalRuleId?: string | null;
  terminalProviderName?: string | null;
  paymentConfirmationMode?: string;
  discount: number;
  cashbackUsedCents?: number;
  subtotal: number;
  total: number;
  status: "COMPLETED" | "CANCELLED";
  createdAt: string;
  updatedAt: string;
  items: SaleItem[];
};

export type CreateSaleData = {
  cashSessionId: string;
  idempotencyKey: string;
  customerName?: string;
  customerId?: string;
  fiscalDocumentType?: "NONE" | "NFCE" | "NFE";
  recipientTaxId?: string;
  paymentMethod: string;
  terminalRuleId?: string;
  manualPaymentConfirmed?: boolean;
  cashbackUsedCents?: number;
  discount: number;
  items: {
    productId: string;
    quantity: number;
  }[];
};

type SalesResponse = {
  sales: Sale[];
};

type SaleResponse = {
  sale: Sale;
};

function getToken() {
  return localStorage.getItem("pdv_facil_token");
}

export function listSalesRequest() {
  return apiRequest<SalesResponse>("/sales", {
    method: "GET",
    token: getToken(),
  });
}

export function createSaleRequest(data: CreateSaleData) {
  return apiRequest<SaleResponse>("/sales", {
    method: "POST",
    token: getToken(),
    headers: { "Idempotency-Key": data.idempotencyKey },
    body: data,
  });
}

export function setSaleFiscalChoiceRequest(id: string, data: {
  fiscalDocumentType: "NONE" | "NFCE" | "NFE";
  customerName?: string; recipientTaxId?: string;
}) {
  return apiRequest<SaleResponse>(`/sales/${encodeURIComponent(id)}/fiscal-choice`, {
    method: "PATCH", token: getToken(), body: data
  });
}

export function getSaleRequest(id: string) {
  return apiRequest<SaleResponse>(`/sales/${id}`, {
    method: "GET",
    token: getToken(),
  });
}

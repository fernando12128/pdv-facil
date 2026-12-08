/**
 * Transporte de homologação Focus NFe. Nunca contém token em código, banco, frontend ou logs.
 * É APENAS infraestrutura: o fluxo de emissão precisa de payload fiscal completo revisado.
 * Não existe rota pública que chame issueFocusDocument nesta etapa.
 */
export type FocusModel = "NFE" | "NFCE";
export type FocusResponse = { httpStatus: number; data: Record<string, unknown> };

const BASE_URL = "https://homologacao.focusnfe.com.br/v2";

export class FocusIntegrationError extends Error {
  constructor(public readonly httpStatus: number, message: string) { super(message); }
}

function tokenForCompany(cnpj: string): string {
  const normalized = cnpj.replace(/\D/g, "");
  if (!/^\d{14}$/.test(normalized)) throw new FocusIntegrationError(400, "CNPJ do emitente inválido.");
  let credentials: Record<string, unknown>;
  try { credentials = JSON.parse(process.env.FOCUS_HOMOLOGATION_TOKENS_JSON || "{}"); }
  catch { throw new FocusIntegrationError(503, "Credenciais fiscais do servidor inválidas."); }
  const token = credentials[normalized];
  if (typeof token !== "string" || !token.trim()) {
    throw new FocusIntegrationError(503, "Empresa sem token Focus de homologação configurado no servidor.");
  }
  return token;
}

async function requestFocus(
  cnpj: string, model: FocusModel, reference: string, method: "GET" | "POST" | "DELETE",
  payload?: Record<string, unknown>
): Promise<FocusResponse> {
  if (!/^[a-zA-Z0-9]{1,80}$/.test(reference)) {
    throw new FocusIntegrationError(400, "Referência fiscal inválida.");
  }
  if (method !== "GET" && process.env.FOCUS_HOMOLOGATION_WRITES_ENABLED !== "true") {
    throw new FocusIntegrationError(403, "Envio/cancelamento fiscal bloqueado. Homologação escrita não autorizada.");
  }
  const credential = tokenForCompany(cnpj);
  const endpoint = model === "NFCE" ? "nfce" : "nfe";
  const url = new URL(`${BASE_URL}/${endpoint}/${reference}`);
  if (method === "POST") {
    url.pathname = `/v2/${endpoint}`;
    url.searchParams.set("ref", reference);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new FocusIntegrationError(400, "Payload fiscal ausente.");
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      method, signal: controller.signal,
      headers: {
        Authorization: `Basic ${Buffer.from(credential + ":").toString("base64")}`,
        Accept: "application/json",
        ...(method !== "GET" ? { "Content-Type": "application/json" } : {})
      },
      ...(method !== "GET" ? { body: JSON.stringify(payload || {}) } : {})
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      // O corpo retornado pode conter dados sensíveis: nunca salvar ou imprimir sem sanitizar.
      throw new FocusIntegrationError(response.status, "Focus NFe retornou erro HTTP " + response.status + ".");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new FocusIntegrationError(502, "Resposta da Focus NFe fora do formato esperado.");
    }
    return { httpStatus: response.status, data: body as Record<string, unknown> };
  } catch (error) {
    if (error instanceof FocusIntegrationError) throw error;
    throw new FocusIntegrationError(502, "Falha de comunicação com a Focus NFe em homologação.");
  } finally { clearTimeout(timer); }
}

export function consultFocusDocument(cnpj: string, model: FocusModel, reference: string) {
  return requestFocus(cnpj, model, reference, "GET");
}
// NÃO invocar estas funções com payload incompleto. A flag padrão impede transmissão.
export function issueFocusDocument(cnpj: string, model: FocusModel, reference: string, payload: Record<string, unknown>) {
  return requestFocus(cnpj, model, reference, "POST", payload);
}
export function cancelFocusDocument(cnpj: string, model: FocusModel, reference: string, justification: string) {
  if (justification.length < 15 || justification.length > 255) {
    throw new FocusIntegrationError(400, "Justificativa de cancelamento deve ter entre 15 e 255 caracteres.");
  }
  return requestFocus(cnpj, model, reference, "DELETE", { justificativa: justification });
}

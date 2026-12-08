import { Router } from "express";
import { prisma } from "../lib/prisma";
import { authMiddleware, type AuthenticatedRequest } from "../middlewares/authMiddleware";

export const fiscalRoutes = Router();
fiscalRoutes.use(authMiddleware);

const allowedRoles = ["OWNER", "MANAGER"];
const fields = [
  "legalName", "tradeName", "cnpj", "stateRegistration", "taxRegime", "stateCode",
  "cityName", "cityIbgeCode", "postalCode", "street", "streetNumber", "district",
  "complementaryAddress"
] as const;
const digits = (value: string) => value.replace(/\D/g, "");
function validCnpj(cnpj: string) {
  if (!/^\d{14}$/.test(cnpj) || /^(\d)\1+$/.test(cnpj)) return false;
  const check = (length: number) => {
    const weights = length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((total, weight, index) => total + Number(cnpj[index]) * weight, 0);
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  return check(12) === Number(cnpj[12]) && check(13) === Number(cnpj[13]);
}
function canManage(req: AuthenticatedRequest) {
  return !!req.user && allowedRoles.includes(req.user.role);
}

fiscalRoutes.get("/settings", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const settings = await prisma.fiscalSettings.findUnique({ where: { marketId } });
  return res.json({
    settings: settings || {
      legalName: "", tradeName: "", cnpj: "", stateRegistration: "", taxRegime: "",
      stateCode: "", cityName: "", cityIbgeCode: "", postalCode: "", street: "",
      streetNumber: "", district: "", complementaryAddress: "",
      fiscalProvider: "FOCUS_NFE", environment: "HOMOLOGATION", issuanceEnabled: false, receiptWidth: 80
    },
    integration: {
      provider: "FOCUS_NFE", status: "NOT_CONFIGURED",
      apiCallsEnabled: false, mode: "PREPARATION_ONLY",
      message: "Emissão NFC-e/NF-e indisponível nesta etapa. Nenhuma nota é transmitida."
    }
  });
});

fiscalRoutes.put("/settings", async (req: AuthenticatedRequest, res) => {
  if (!canManage(req)) return res.status(403).json({ message: "Sem permissão para alterar configurações fiscais." });
  const input = req.body || {};
  if (typeof input !== "object" || Array.isArray(input))
    return res.status(400).json({ message: "Dados inválidos." });
  const clean: Record<string, string | null> = {};
  for (const field of fields) {
    const value = input[field];
    if (value !== undefined && value !== null && typeof value !== "string")
      return res.status(400).json({ message: `Campo ${field} deve ser texto.` });
    const str = typeof value === "string" ? value.trim() : "";
    if (str.length > 180) return res.status(400).json({ message: `Campo ${field} é muito longo.` });
    clean[field] = str || null;
  }
  if (clean.cnpj) {
    clean.cnpj = digits(clean.cnpj);
    if (!validCnpj(clean.cnpj)) return res.status(400).json({ message: "CNPJ inválido (dígitos verificadores)." });
  }
  if (clean.cityIbgeCode && !/^\d{7}$/.test(clean.cityIbgeCode))
    return res.status(400).json({ message: "Código IBGE deve conter 7 dígitos." });
  if (clean.postalCode) {
    clean.postalCode = digits(clean.postalCode);
    if (!/^\d{8}$/.test(clean.postalCode)) return res.status(400).json({ message: "CEP deve conter 8 dígitos." });
  }
  if (clean.stateCode) {
    clean.stateCode = clean.stateCode.toUpperCase();
    if (!/^[A-Z]{2}$/.test(clean.stateCode)) return res.status(400).json({ message: "UF inválida." });
  }
  if (clean.taxRegime && !["SIMPLES_NACIONAL", "SIMPLES_EXCESSO", "REGIME_NORMAL"].includes(clean.taxRegime))
    return res.status(400).json({ message: "Regime tributário inválido." });
  const width = input.receiptWidth ?? 80;
  if (![58, 80].includes(width)) return res.status(400).json({ message: "Largura do cupom deve ser 58 ou 80 mm." });
  // Homologação e integração desligada são propositalmente fixas até a implantação segura do conector.
  const marketId = req.user!.marketId;
  const settings = await prisma.fiscalSettings.upsert({
    where: { marketId },
    create: {
      marketId, ...(clean as any),
      receiptWidth: width, environment: "HOMOLOGATION", issuanceEnabled: false,
      fiscalProvider: "FOCUS_NFE"
    },
    update: { ...(clean as any), receiptWidth: width, environment: "HOMOLOGATION", issuanceEnabled: false }
  });
  return res.json({ settings, message: "Dados fiscais preparados. Nenhuma emissão está habilitada." });
});


// Diagnóstico de prontidão fiscal, sem qualquer emissão à Focus ou à SEFAZ.
fiscalRoutes.get("/readiness", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const [settings, products, pending] = await Promise.all([
    prisma.fiscalSettings.findUnique({ where: { marketId } }),
    prisma.product.findMany({
      where: { marketId, isActive: true },
      select: {
        id: true, name: true, ncm: true, cfop: true, taxSituation: true,
        fiscalUnit: true, originCode: true
      }
    }),
    prisma.fiscalDocument.count({ where: { marketId, status: "PREPARING" } })
  ]);
  const requirements = [
    ["cnpj", "CNPJ do estabelecimento"], ["legalName", "Razão social"],
    ["stateRegistration", "Inscrição estadual"], ["taxRegime", "Regime tributário"],
    ["stateCode", "UF"], ["cityName", "Município"],
    ["cityIbgeCode", "Código IBGE"], ["postalCode", "CEP"],
    ["street", "Logradouro"], ["streetNumber", "Número"], ["district", "Bairro"]
  ] as const;
  const companyMissing = requirements.filter(([key]) => !settings?.[key]).map(([, label]) => label);
  const productsMissing = products.flatMap(product => {
    const fields = ([
      ["ncm", "NCM"], ["cfop", "CFOP"], ["taxSituation", "CST/CSOSN"],
      ["fiscalUnit", "Unidade fiscal"], ["originCode", "Origem"]
    ] as const).filter(([key]) => !product[key]).map(([, label]) => label);
    return fields.length ? [{ id: product.id, name: product.name, missing: fields }] : [];
  });
  return res.json({
    provider: "FOCUS_NFE",
    environment: "HOMOLOGATION",
    issuanceEnabled: false,
    companyMissing,
    productsMissing,
    activeProducts: products.length,
    pendingDocuments: pending,
    operationalRequirements: [
      "Conta Focus NFe com CNPJ real e certificado digital A1",
      "Token de homologação exclusivo por emitente, configurado apenas no servidor",
      "Credenciamento estadual, CSC/ID CSC para NFC-e quando exigidos e série fiscal",
      "Regras tributárias (ICMS, PIS, COFINS, CFOP, descontos, impostos e totais) revisadas pela contabilidade",
      "Integração segura de envio e consulta, armazenamento de XML/DANFE, cancelamento e contingência",
      "Homologação ponta a ponta com testes de rejeição e transmissão antes da produção"
    ],
    readyToIssue: false,
    notice: "Dados cadastrais não equivalem a autorização fiscal. Emissão bloqueada até homologação."
  });
});

fiscalRoutes.get("/documents", async (req: AuthenticatedRequest, res) => {
  if (!canManage(req)) return res.status(403).json({ message: "Sem permissão para consultar documentos fiscais." });
  const docs = await prisma.fiscalDocument.findMany({
    where: { marketId: req.user!.marketId },
    select: {
      id: true, saleId: true, reference: true, model: true, status: true,
      providerStatus: true, accessKey: true, lastError: true, createdAt: true, updatedAt: true
    },
    orderBy: { createdAt: "desc" },
    take: 100
  });
  return res.json({ documents: docs, notice: "Documentos em PREPARING não foram enviados à SEFAZ." });
});

fiscalRoutes.get("/documents/:saleId", async (req: AuthenticatedRequest, res) => {
  const document = await prisma.fiscalDocument.findFirst({
    where: { marketId: req.user!.marketId, saleId: req.params.saleId },
    select: {
      id: true, saleId: true, reference: true, model: true, status: true,
      providerStatus: true, accessKey: true, lastError: true, createdAt: true, updatedAt: true
    }
  });
  if (!document) return res.status(404).json({ message: "Documento fiscal não localizado para esta venda." });
  return res.json({ document });
});

// Prévia não fiscal de uma venda já concluída. A configuração ainda não habilita transmissão à SEFAZ.
fiscalRoutes.get("/sales/:saleId/preview", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const sale = await prisma.productSale.findFirst({
    where: { id: req.params.saleId, marketId },
    include: { items: true }
  });
  if (!sale) return res.status(404).json({ message: "Venda não encontrada." });
  const [market, settings, products] = await Promise.all([
    prisma.market.findUnique({ where: { id: marketId }, select: { name: true, address: true } }),
    prisma.fiscalSettings.findUnique({ where: { marketId } }),
    prisma.product.findMany({
      where: { marketId, id: { in: sale.items.map(item => item.productId) } },
      select: { id: true, ncm: true, cfop: true, cest: true, fiscalUnit: true, taxSituation: true, originCode: true }
    })
  ]);
  const lookup = new Map(products.map(product => [product.id, product]));
  const missing = sale.items.flatMap(item => {
    const product = lookup.get(item.productId);
    const fields = [];
    if (!product?.ncm) fields.push("NCM");
    if (!product?.cfop) fields.push("CFOP");
    if (!product?.taxSituation) fields.push("CST/CSOSN");
    return fields.length ? [{ productName: item.productName, missing: fields }] : [];
  });
  const sellerMissing = [
    !settings?.cnpj && "CNPJ",
    !settings?.legalName && "Razão social",
    !settings?.stateCode && "UF",
    !settings?.cityIbgeCode && "Município IBGE",
    !settings?.taxRegime && "Regime tributário"
  ].filter(Boolean);
  return res.json({
    documentType: "NON_FISCAL_PREVIEW",
    fiscalEmissionEnabled: false,
    warning: "PRÉVIA NÃO FISCAL. Não é NFC-e, NF-e, DANFE ou documento autorizado pela SEFAZ.",
    seller: {
      name: settings?.tradeName || market?.name || "Estabelecimento",
      legalName: settings?.legalName || null, cnpj: settings?.cnpj || null,
      address: [settings?.street, settings?.streetNumber, settings?.district, settings?.cityName, settings?.stateCode]
        .filter(Boolean).join(", ") || market?.address || null
    },
    sale: {
      id: sale.id, createdAt: sale.createdAt, paymentMethod: sale.paymentMethod,
      customerName: sale.customerName, subtotal: sale.subtotal, discount: sale.discount,
      total: sale.total, status: sale.status,
      items: sale.items.map(item => ({
        name: item.productName, quantity: item.quantity, unitPrice: item.unitPrice, total: item.total,
        ncm: lookup.get(item.productId)?.ncm || null
      }))
    },
    readiness: { companyMissing: sellerMissing, productsMissing: missing },
    receiptWidth: settings?.receiptWidth || 80
  });
});

// Pré-homologação local NF-e (modelo 55). Não assina, não transmite e não cria uma NF-e.
// Permite validar o cadastro e inspecionar um rascunho de dados antes de contratar a Focus.
fiscalRoutes.post("/nfe/simulate", async (req: AuthenticatedRequest, res) => {
  if (!canManage(req)) return res.status(403).json({ message: "Apenas administradores podem simular NF-e." });
  const marketId = req.user!.marketId;
  const saleId = req.body?.saleId;
  const recipient = req.body?.recipient;
  if (typeof saleId !== "string" || !saleId || !recipient ||
      typeof recipient !== "object" || Array.isArray(recipient)) {
    return res.status(400).json({ message: "Informe uma venda e os dados do destinatário." });
  }
  const recipientFields = ["name", "taxId", "street", "number", "district", "city", "state", "postalCode", "cityIbgeCode"] as const;
  for (const key of recipientFields) {
    if (recipient[key] !== undefined && (typeof recipient[key] !== "string" || recipient[key].length > 160)) {
      return res.status(400).json({ message: "Campo do destinatário inválido: " + key });
    }
  }
  const sale = await prisma.productSale.findFirst({
    where: { id: saleId, marketId, status: "COMPLETED" }, include: { items: true }
  });
  if (!sale) return res.status(404).json({ message: "Venda concluída não encontrada nesta empresa." });
  const [settings, products] = await Promise.all([
    prisma.fiscalSettings.findUnique({ where: { marketId } }),
    prisma.product.findMany({ where: { marketId, id: { in: sale.items.map(i => i.productId) } },
      select: { id: true, ncm: true, cfop: true, cest: true, fiscalUnit: true, originCode: true, taxSituation: true } })
  ]);
  const errors: string[] = [];
  for (const [key, label] of [
    ["cnpj", "CNPJ do emitente"], ["legalName", "razão social do emitente"],
    ["stateRegistration", "inscrição estadual"], ["taxRegime", "regime tributário"],
    ["stateCode", "UF do emitente"], ["cityIbgeCode", "IBGE do emitente"],
    ["street", "logradouro do emitente"], ["streetNumber", "número do emitente"],
    ["district", "bairro do emitente"], ["postalCode", "CEP do emitente"]
  ] as const) if (!settings?.[key]) errors.push("Falta " + label + ".");
  const taxId = digits(String(recipient.taxId || ""));
  if (![11, 14].includes(taxId.length)) errors.push("Destinatário: informe CPF (11 dígitos) ou CNPJ (14 dígitos).");
  for (const key of recipientFields) if (key !== "taxId" && !recipient[key]?.trim())
    errors.push("Destinatário: falta " + key + ".");
  if (recipient.state && !/^[A-Z]{2}$/.test(recipient.state.toUpperCase()))
    errors.push("Destinatário: UF inválida.");
  if (recipient.cityIbgeCode && !/^\d{7}$/.test(recipient.cityIbgeCode))
    errors.push("Destinatário: código IBGE deve ter 7 dígitos.");
  if (recipient.postalCode && !/^\d{8}$/.test(digits(recipient.postalCode)))
    errors.push("Destinatário: CEP inválido.");
  const byId = new Map(products.map(item => [item.id, item]));
  for (const item of sale.items) {
    const product = byId.get(item.productId);
    for (const [key, label] of [
      ["ncm", "NCM"], ["cfop", "CFOP"], ["taxSituation", "CST/CSOSN"],
      ["originCode", "origem"], ["fiscalUnit", "unidade"]
    ] as const) if (!product?.[key]) errors.push(item.productName + ": falta " + label + ".");
  }
  // O JSON abaixo é deliberadamente parcial. Tributação e regras NF-e são complexas;
  // não enviar esta prévia para a Focus sem validação do contador e montagem completa.
  const preview = {
    natureza_operacao: "Venda de mercadorias (rascunho)",
    tipo_documento: 1,
    finalidade_emissao: 1,
    cnpj_emitente: settings?.cnpj || null,
    nome_emitente: settings?.legalName || null,
    uf_emitente: settings?.stateCode || null,
    nome_destinatario: recipient.name || null,
    ...(taxId.length === 11 ? { cpf_destinatario: taxId } : { cnpj_destinatario: taxId }),
    valor_produtos: sale.subtotal,
    valor_desconto: sale.discount,
    valor_total: sale.total,
    items: sale.items.map((item, index) => ({
      numero_item: index + 1, nome_produto: item.productName,
      quantidade_comercial: item.quantity, valor_unitario_comercial: item.unitPrice,
      valor_bruto: item.total,
      codigo_ncm: byId.get(item.productId)?.ncm || null,
      cfop: byId.get(item.productId)?.cfop || null,
      codigo_situacao_tributaria: byId.get(item.productId)?.taxSituation || null
    }))
  };
  return res.json({
    mode: "LOCAL_MOCK", documentType: "NFE_55_DRAFT",
    canTransmit: false, validBasicData: errors.length === 0, errors, preview,
    notice: "SIMULAÇÃO LOCAL, SEM VALIDADE FISCAL. Não testa assinatura, impostos, Focus NFe ou autorização SEFAZ. Dados parciais; validação contábil e integração A1 obrigatórias."
  });
});

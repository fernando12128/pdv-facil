import { Router } from "express";
import { createHash } from "node:crypto";
import { prisma } from "../lib/prisma";
import {
  authMiddleware,
  AuthenticatedRequest,
} from "../middlewares/authMiddleware";

export const salesRoutes = Router();

salesRoutes.use(authMiddleware);

class HttpError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

type SaleItemInput = {
  productId: string;
  quantity: number;
};

salesRoutes.get("/", async (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        message: "Não autenticado.",
      });
    }

    const sales = await prisma.productSale.findMany({
      where: {
        marketId: req.user.marketId,
      },
      include: {
        items: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return res.json({
      sales,
    });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      message: "Erro ao listar vendas.",
    });
  }
});

salesRoutes.get("/:id", async (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        message: "Não autenticado.",
      });
    }

    const { id } = req.params;

    const sale = await prisma.productSale.findFirst({
      where: {
        id,
        marketId: req.user.marketId,
      },
      include: {
        items: true,
      },
    });

    if (!sale) {
      return res.status(404).json({
        message: "Venda não encontrada.",
      });
    }

    return res.json({
      sale,
    });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      message: "Erro ao buscar venda.",
    });
  }
});

salesRoutes.post("/", async (req: AuthenticatedRequest, res) => {
  let idempotencyKey = "";
  let idempotencyHash = "";
  try {
    if (!req.user) {
      return res.status(401).json({
        message: "Não autenticado.",
      });
    }

    const { customerName, paymentMethod, discount, items } = req.body;
    const customerId = req.body.customerId ?? null;
    if (customerId !== null && (typeof customerId !== "string" || !customerId.trim() || customerId.length > 128)) {
      throw new HttpError(400, "Identificação do cliente inválida.");
    }
    // Escolha fiscal é registrada nesta fase, mas NÃO gera, assina ou envia notas.
    const fiscalDocumentType = req.body.fiscalDocumentType ?? "NONE";
    const recipientTaxId = String(req.body.recipientTaxId ?? "").replace(/\D/g, "");
    if (!["NONE", "NFCE", "NFE"].includes(fiscalDocumentType)) {
      throw new HttpError(400, "Documento fiscal inválido.");
    }
    if (recipientTaxId && ![11, 14].includes(recipientTaxId.length)) {
      throw new HttpError(400, "CPF/CNPJ do destinatário precisa ter 11 ou 14 dígitos.");
    }
    if (fiscalDocumentType === "NFE" && (!(customerId || String(customerName || "").trim()) || !recipientTaxId)) {
      throw new HttpError(400, "Para preparar NF-e, informe nome e CPF/CNPJ do destinatário.");
    }
    if (String(customerName ?? "").length > 160) {
      throw new HttpError(400, "Nome do cliente muito longo.");
    }

    if (!paymentMethod) {
      return res.status(400).json({
        message: "Forma de pagamento é obrigatória.",
      });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        message: "A venda precisa ter pelo menos um item.",
      });
    }

    const hasInvalidItem = items.some((item) => {
      const productId = String(item?.productId || "").trim();
      const quantity = Number(item?.quantity);
      return !productId || !Number.isSafeInteger(quantity) || quantity <= 0;
    });
    if (hasInvalidItem) {
      throw new HttpError(400, "Cada item precisa ter um produto e uma quantidade inteira positiva.");
    }

    const normalizedItems = normalizeItems(items);

    if (normalizedItems.length === 0) {
      return res.status(400).json({
        message: "Itens inválidos.",
      });
    }

    const cashbackUsedCents = req.body.cashbackUsedCents ?? 0;
    if (!Number.isSafeInteger(cashbackUsedCents) || cashbackUsedCents < 0) {
      throw new HttpError(400, "Valor de cashback inválido. Informe centavos inteiros.");
    }
    if (cashbackUsedCents > 0 && !customerId) {
      throw new HttpError(400, "Selecione um cliente cadastrado para usar cashback.");
    }
    const parsedDiscount = Number(discount || 0);

    if (Number.isNaN(parsedDiscount) || parsedDiscount < 0) {
      return res.status(400).json({
        message: "Desconto inválido.",
      });
    }

    if (!Number.isFinite(parsedDiscount) || Math.round(parsedDiscount * 100) !== parsedDiscount * 100) {
      throw new HttpError(400, "O desconto deve ter no máximo duas casas decimais.");
    }

    // O nome enviado pelo navegador não é suficiente para identificar um cliente.
    // Buscamos o cadastro da empresa e usamos seu nome confirmado como snapshot.
    const customer = customerId
      ? await prisma.customer.findFirst({ where: { id: customerId, marketId: req.user.marketId } })
      : null;
    if (customerId && !customer) throw new HttpError(404, "Cliente não encontrado nesta empresa.");
    if (customer) {
      const registeredTaxId = String(customer.document || "").replace(/\D/g, "");
      if (recipientTaxId && registeredTaxId && registeredTaxId !== recipientTaxId) {
        throw new HttpError(400, "CPF/CNPJ informado não corresponde ao cliente selecionado.");
      }
    }
    const selectedCustomerName = customer ? customer.name : customerName ? String(customerName).trim() : null;

    const terminalRuleId = req.body.terminalRuleId ?? null;
    if (terminalRuleId !== null && (typeof terminalRuleId !== "string" || !terminalRuleId.trim() || terminalRuleId.length > 128)) {
      throw new HttpError(400, "Maquininha inválida.");
    }
    if (req.body.manualPaymentConfirmed !== undefined && typeof req.body.manualPaymentConfirmed !== "boolean") {
      throw new HttpError(400, "Confirmação manual inválida.");
    }
    const normalizedPaymentMethod = normalizePaymentMethod(paymentMethod);
    if (!normalizedPaymentMethod) {
      throw new HttpError(400, "Forma de pagamento inválida.");
    }

    if (terminalRuleId && normalizedPaymentMethod === "CASH") {
      throw new HttpError(400, "Pagamento em dinheiro não utiliza maquininha.");
    }
    const terminalRule = terminalRuleId ? await prisma.cardFeeRule.findFirst({
      where: { id: terminalRuleId, marketId: req.user.marketId,
        paymentMethod: normalizedPaymentMethod, active: true }
    }) : null;
    if (terminalRuleId && !terminalRule) throw new HttpError(404, "Maquininha não disponível para esta modalidade.");
    const cashSessionId = String(req.body.cashSessionId || "").trim();
    if (!cashSessionId) {
      throw new HttpError(400, "Informe o caixa aberto que receberá a venda.");
    }

    idempotencyKey = String(req.get("Idempotency-Key") || req.body.idempotencyKey || "").trim();
    if (!idempotencyKey) {
      throw new HttpError(400, "Chave de repetição da venda obrigatória.");
    }
    if (idempotencyKey && (idempotencyKey.length > 128 || !/^[\w:.-]+$/.test(idempotencyKey))) {
      throw new HttpError(400, "Chave de repetição inválida.");
    }
    idempotencyHash = createHash("sha256").update(JSON.stringify({
      customerName: selectedCustomerName,
      ...(customerId ? { customerId } : {}),
      paymentMethod: normalizedPaymentMethod,
      ...(terminalRuleId ? { terminalRuleId } : {}),
      ...(req.body.manualPaymentConfirmed === true ? { manualPaymentConfirmed: true } : {}),
      ...(fiscalDocumentType !== "NONE" || recipientTaxId ? {
        fiscalDocumentType,
        recipientTaxId: recipientTaxId || null
      } : {}),
      discount: Math.round(parsedDiscount * 100),
      ...(cashbackUsedCents > 0 ? { cashbackUsedCents } : {}),
      cashSessionId,
      items: normalizedItems,
    })).digest("hex");

    if (idempotencyKey) {
      const previous = await prisma.productSale.findFirst({
        where: { marketId: req.user?.marketId, idempotencyKey },
        include: { items: true },
      });
      if (previous) {
        if (previous.idempotencyHash !== idempotencyHash) {
          throw new HttpError(409, "A chave de repetição já foi usada em outra venda.");
        }
        return res.status(200).json({ sale: previous });
      }
    }

    const paymentSettings = await prisma.paymentSetting.findMany({
      where: { marketId: req.user.marketId },
      select: { type: true, isEnabled: true },
    });
    const cashSetting = paymentSettings.find(({ type }) => normalizePaymentMethod(type) === "CASH");
    const enabledPayments = [
      ...(!cashSetting || cashSetting.isEnabled ? ["CASH"] : []),
      ...paymentSettings.filter(({ isEnabled }) => isEnabled)
        .map(({ type }) => normalizePaymentMethod(type)).filter(Boolean),
    ];
    if (!enabledPayments.includes(normalizedPaymentMethod)) {
      throw new HttpError(400, "Esta forma de pagamento está desativada para a empresa.");
    }

    const sale = await prisma.$transaction(async (tx) => {
      const activeSession = await tx.cashSession.findFirst({
        where: {
          id: cashSessionId,
          marketId: req.user!.marketId,
          status: "OPEN",
        },
        orderBy: { openedAt: "desc" },
      });

      if (!activeSession) {
        throw new HttpError(400, "Abra o caixa antes de finalizar uma venda.");
      }

      const productIds = normalizedItems.map((item) => item.productId);

      const products = await tx.product.findMany({
        where: {
          marketId: req.user!.marketId,
          id: {
            in: productIds,
          },
        },
      });

      if (products.length !== productIds.length) {
        throw new HttpError(404, "Um ou mais produtos não foram encontrados.");
      }

      const productsMap = new Map(
        products.map((product) => [product.id, product])
      );

      let subtotal = 0;

      for (const item of normalizedItems) {
        const product = productsMap.get(item.productId);

        if (!product) {
          throw new HttpError(404, "Produto não encontrado.");
        }

        if (!Number.isFinite(product.salePrice) || Math.round(product.salePrice * 100) !== product.salePrice * 100) {
          throw new HttpError(400, `O preço do produto "${product.name}" precisa ter no máximo duas casas decimais.`);
        }

        if (item.quantity <= 0) {
          throw new HttpError(400, "Quantidade inválida.");
        }

        if (!product.allowBackorder && product.stock < item.quantity) {
          throw new HttpError(
            400,
            `Estoque insuficiente para o produto "${product.name}".`
          );
        }

        subtotal = roundMoney(subtotal + product.salePrice * item.quantity);
      }

      if (parsedDiscount > subtotal) {
        throw new HttpError(
          400,
          "O desconto não pode ser maior que o subtotal da venda."
        );
      }

      const beforeCashbackCents = Math.round(roundMoney(subtotal - parsedDiscount) * 100);
      if (cashbackUsedCents > 0 && cashbackUsedCents >= beforeCashbackCents) {
        throw new HttpError(400, "O cashback precisa deixar pelo menos R$ 0,01 para pagamento.");
      }
      // Cashback funciona como desconto comercial nesta etapa, não como cartão nem dinheiro.
      const total = (beforeCashbackCents - cashbackUsedCents) / 100;
      if (total <= 0) throw new HttpError(400, "Valor final inválido.");

      const credits = cashbackUsedCents > 0 ? await tx.cashbackCredit.findMany({
        where: {
          marketId: req.user!.marketId, customerId: customer!.id, status: "EARNED",
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }) : [];
      // Prioridade para créditos que vencem primeiro; sem vencimento vai por último.
      // SQLite ordena NULL antes de datas em ASC, então a ordem é explícita.
      credits.sort((a, b) =>
        (a.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY) -
          (b.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY) ||
        a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
      );
      if (cashbackUsedCents > 0) {
        const available = credits.reduce((sum, c) => sum + c.amountCents - c.redeemedCents, 0);
        const rules = await tx.market.findUnique({
          where: { id: req.user!.marketId },
          select: { cashbackMaxRedemptionBps: true }
        });
        if (!rules) throw new HttpError(404, "Estabelecimento não encontrado.");
        // O percentual de resgate incide sobre a COMPRA antes do cashback,
        // nunca sobre o saldo acumulado. O saldo é apenas outro teto absoluto.
        const maximumAllowed = Math.floor(beforeCashbackCents * rules.cashbackMaxRedemptionBps / 10000);
        if (cashbackUsedCents > maximumAllowed) {
          throw new HttpError(409, `O cashback excede o limite de ${(rules.cashbackMaxRedemptionBps / 100).toLocaleString("pt-BR")}% do valor desta compra.`);
        }
        if (available < cashbackUsedCents) {
          throw new HttpError(409, "Saldo de cashback insuficiente ou alterado. Consulte o saldo novamente.");
        }
      }

      const createdSale = await tx.productSale.create({
        data: {
          marketId: req.user!.marketId,
          userId: req.user!.userId,
          cashSessionId: activeSession.id,
          customerName: selectedCustomerName,
          customerId: customer?.id || null,
          fiscalDocumentType,
          fiscalStatus: fiscalDocumentType === "NONE" ? "NOT_REQUESTED" : "AWAITING_INTEGRATION",
          recipientTaxId: recipientTaxId || null,
          paymentMethod: normalizedPaymentMethod,
          terminalRuleId: terminalRule?.id || null,
          terminalProviderName: terminalRule?.providerName || null,
          paymentConfirmationMode: req.body.manualPaymentConfirmed === true
            ? (normalizedPaymentMethod === "CASH" ? "CASH_CONFIRMED_BY_OPERATOR" : "TERMINAL_CONFIRMED_BY_OPERATOR")
            : "LEGACY_UNVERIFIED",
          idempotencyKey,
          idempotencyHash,
          discount: roundMoney(parsedDiscount + cashbackUsedCents / 100),
          cashbackUsedCents,
          subtotal,
          total,
        },
      });

      if (cashbackUsedCents > 0) {
        let toConsume = cashbackUsedCents;
        for (const credit of credits) {
          if (!toConsume) break;
          const consume = Math.min(toConsume, credit.amountCents - credit.redeemedCents);
          if (!consume) continue;
          const updated = await tx.cashbackCredit.updateMany({
            where: {
              id: credit.id, marketId: req.user!.marketId, customerId: customer!.id,
              status: "EARNED", redeemedCents: { lte: credit.amountCents - consume }
            },
            data: { redeemedCents: { increment: consume } }
          });
          if (updated.count !== 1) throw new HttpError(409, "Saldo foi alterado. Refaça a operação.");
          await tx.cashbackUsage.create({
            data: {
              marketId: req.user!.marketId, customerId: customer!.id, saleId: createdSale.id,
              creditId: credit.id, amountCents: consume
            }
          });
          toConsume -= consume;
        }
        if (toConsume !== 0) throw new HttpError(409, "Saldo de cashback insuficiente.");
      }

      // Fidelidade da loja: crédito uma única vez, no mesmo commit da venda.
      // Valores em centavos evitam arredondamentos acumulados.
      if (customer?.id) {
        const store = await tx.market.findUnique({
          where: { id: req.user!.marketId },
          select: { cashbackEnabled: true, cashbackRateBps: true, cashbackExpirationDays: true }
        });
        if (store?.cashbackEnabled && store.cashbackRateBps > 0) {
          const earnedCents = Math.round(Math.round(total * 100) * store.cashbackRateBps / 10000);
          if (earnedCents > 0) await tx.cashbackCredit.create({
            data: {
              marketId: req.user!.marketId, customerId: customer.id,
              saleId: createdSale.id, amountCents: earnedCents,
              rateBps: store.cashbackRateBps,
              // Política fixada no nascimento do crédito. Alterar prazo da loja
              // não encurta créditos existentes nem reativa os que venceram.
              expiresAt: store.cashbackExpirationDays === null ? null
                : new Date(Date.now() + store.cashbackExpirationDays * 86400000),
              status: "EARNED"
            }
          });
        }
      }

      for (const item of normalizedItems) {
        const product = productsMap.get(item.productId);

        if (!product) {
          throw new HttpError(404, "Produto não encontrado.");
        }

        await tx.saleItem.create({
          data: {
            saleId: createdSale.id,
            productId: product.id,
            productName: product.name,
            quantity: item.quantity,
            unitPrice: product.salePrice,
            costAtSale: product.cost,
            total: roundMoney(product.salePrice * item.quantity),
          },
        });

        const stockUpdate = await tx.product.updateMany({
          where: {
            id: product.id,
            marketId: req.user!.marketId,
            isActive: true,
            ...(product.allowBackorder ? {} : { stock: { gte: item.quantity } }),
          },
          data: { stock: { decrement: item.quantity } },
        });
        if (stockUpdate.count !== 1) {
          throw new HttpError(400, `Estoque insuficiente para o produto "${product.name}".`);
        }
      }

      const saleWithItems = await tx.productSale.findUnique({
        where: {
          id: createdSale.id,
        },
        include: {
          items: true,
        },
      });

      return saleWithItems;
    });

    return res.status(201).json({
      sale,
    });
  } catch (error) {
    console.error(error);

    if (error instanceof HttpError) {
      return res.status(error.statusCode).json({
        message: error.message,
      });
    }

    if ((error as { code?: string }).code === "P2002" && idempotencyKey) {
      const previous = await prisma.productSale.findFirst({
        where: { marketId: req.user?.marketId, idempotencyKey },
        include: { items: true },
      });
      if (previous?.idempotencyHash === idempotencyHash) {
        return res.status(200).json({ sale: previous });
      }
      return res.status(409).json({ message: "A chave de repetição já foi usada em outra venda." });
    }

    return res.status(500).json({
      message: "Erro ao finalizar venda.",
    });
  }
});

// Escolha fiscal após a finalização financeira. Ainda não há emissão/SEFAZ.
salesRoutes.patch("/:id/fiscal-choice", async (req: AuthenticatedRequest, res) => {
  if (!req.user) return res.status(401).json({ message: "Não autenticado." });
  const fiscalDocumentType = req.body?.fiscalDocumentType;
  const recipientTaxId = String(req.body?.recipientTaxId ?? "").replace(/\D/g, "");
  const customerName = req.body?.customerName;
  if (!["NONE", "NFCE", "NFE"].includes(fiscalDocumentType) ||
      (recipientTaxId && ![11, 14].includes(recipientTaxId.length)) ||
      (customerName != null && (typeof customerName !== "string" || customerName.length > 160)) ||
      (fiscalDocumentType === "NFE" && !recipientTaxId)) {
    return res.status(400).json({ message: "Documento fiscal ou identificação do destinatário inválidos." });
  }
  try {
    const updated = await prisma.$transaction(async tx => {
      const current = await tx.productSale.findFirst({
        where: { id: req.params.id, marketId: req.user!.marketId }
      });
      if (!current) return { status: 404, message: "Venda não encontrada." };
      if (current.status !== "COMPLETED") return { status: 409, message: "Venda cancelada não permite alterar documento." };
      const recipientName = typeof customerName === "string" ? customerName.trim() : current.customerName;
      if (fiscalDocumentType === "NFE" && (!recipientName || !recipientTaxId)) {
        return { status: 400, message: "Nota fiscal exige nome e CPF/CNPJ do destinatário." };
      }
      if (!["NOT_REQUESTED", "AWAITING_INTEGRATION"].includes(current.fiscalStatus)) {
        return { status: 409, message: "Documento fiscal já processado não pode ser alterado." };
      }
      const customer = current.customerId
        ? await tx.customer.findFirst({ where: { id: current.customerId, marketId: req.user!.marketId } })
        : null;
      const registered = String(customer?.document || "").replace(/\D/g, "");
      if (registered && recipientTaxId && registered !== recipientTaxId)
        return { status: 400, message: "Documento diferente do cliente cadastrado." };
      const claimed = await tx.productSale.updateMany({
        where: { id: current.id, marketId: req.user!.marketId, status: "COMPLETED",
          fiscalStatus: { in: ["NOT_REQUESTED", "AWAITING_INTEGRATION"] } },
        data: {
          fiscalDocumentType,
          fiscalStatus: fiscalDocumentType === "NONE" ? "NOT_REQUESTED" : "AWAITING_INTEGRATION",
          recipientTaxId: recipientTaxId || null,
          customerName: customer?.name || (typeof customerName === "string" ? customerName.trim() || null : current.customerName)
        }
      });
      if (claimed.count !== 1) return { status: 409, message: "Documento fiscal alterado simultaneamente." };
      const existingDoc = await tx.fiscalDocument.findUnique({ where: { saleId: current.id } });
      if (existingDoc && existingDoc.status !== "PREPARING") {
        throw new HttpError(409, "Documento fiscal já em processamento. Consulte o status antes de alterar.");
      }
      if (fiscalDocumentType === "NONE") {
        if (existingDoc) await tx.fiscalDocument.delete({ where: { id: existingDoc.id } });
      } else {
        // A referência não muda após tentativas futuras de emissão: evita notas duplicadas.
        const reference = "pdv" + current.id.replace(/[^a-zA-Z0-9]/g, "");
        await tx.fiscalDocument.upsert({
          where: { saleId: current.id },
          create: {
            marketId: req.user!.marketId, saleId: current.id, reference,
            model: fiscalDocumentType, status: "PREPARING"
          },
          update: { model: fiscalDocumentType }
        });
      }
      return { status: 200, sale: await tx.productSale.findFirst({
        where: { id: current.id, marketId: req.user!.marketId },
        include: { items: true }
      }) };
    });
    if (updated.status !== 200) return res.status(updated.status).json({ message: updated.message });
    return res.json({ sale: updated.sale, message: "Preferência fiscal registrada sem emissão." });
  } catch (error) {
    if (error instanceof HttpError) return res.status(error.statusCode).json({ message: error.message });
    console.error(error);
    return res.status(500).json({ message: "Erro ao registrar a preferência fiscal." });
  }
});

salesRoutes.patch("/:id/cancel", async (req: AuthenticatedRequest, res) => {
  if (!req.user) return res.status(401).json({ message: "Não autenticado." });
  const reason = String(req.body.reason || "").trim();
  if (!reason || reason.length > 500) {
    return res.status(400).json({ message: "Informe o motivo do cancelamento (até 500 caracteres)." });
  }

  try {
    const sale = await prisma.$transaction(async (tx) => {
      const current = await tx.productSale.findFirst({
        where: { id: req.params.id, marketId: req.user!.marketId },
        include: { items: true },
      });
      if (!current) throw new HttpError(404, "Venda não encontrada.");
      if (current.status !== "COMPLETED") throw new HttpError(409, "A venda já foi cancelada.");
      // Um cashback já utilizado em outra venda não pode ser simplesmente
      // removido. É necessário estornar primeiro a venda que o consumiu.
      const earnedCredit = await tx.cashbackCredit.findUnique({ where: { saleId: current.id } });
      if (earnedCredit && earnedCredit.redeemedCents > 0) {
        throw new HttpError(409, "O cashback desta venda já foi utilizado. Cancele primeiro a venda que consumiu o saldo.");
      }
      const fiscalDoc = await tx.fiscalDocument.findUnique({ where: { saleId: current.id } });
      if (fiscalDoc && fiscalDoc.status !== "PREPARING" && fiscalDoc.status !== "CANCELLED_UNSENT") {
        throw new HttpError(409, "Documento fiscal em processamento ou autorizado. Realize o cancelamento fiscal correspondente antes de cancelar a venda.");
      }

      const changed = await tx.productSale.updateMany({
        where: { id: current.id, marketId: req.user!.marketId, status: "COMPLETED" },
        data: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: reason,
          ...(current.fiscalStatus === "AWAITING_INTEGRATION" ? { fiscalStatus: "CANCELLED_NOT_EMITTED" } : {}) },
      });
      if (changed.count !== 1) throw new HttpError(409, "A venda já foi cancelada.");
      if (fiscalDoc && fiscalDoc.status === "PREPARING") {
        await tx.fiscalDocument.update({
          where: { id: fiscalDoc.id },
          data: { status: "CANCELLED_UNSENT", lastError: null }
        });
      }

      // Devolução de créditos consumidos, na mesma transação do cancelamento.
      const activeUsages = await tx.cashbackUsage.findMany({
        where: { marketId: req.user!.marketId, saleId: current.id, status: "APPLIED" }
      });
      for (const usage of activeUsages) {
        await tx.cashbackCredit.update({
          where: { id: usage.creditId },
          data: { redeemedCents: { decrement: usage.amountCents } }
        });
        await tx.cashbackUsage.update({
          where: { id: usage.id }, data: { status: "REVERSED" }
        });
      }

      // Cancelamento estorna o benefício da venda, sem apagar histórico.
      await tx.cashbackCredit.updateMany({
        where: { saleId: current.id, marketId: req.user!.marketId, status: "EARNED" },
        data: { status: "REVERSED" }
      });

      for (const item of current.items) {
        await tx.product.updateMany({
          where: { id: item.productId, marketId: req.user!.marketId },
          data: { stock: { increment: item.quantity } },
        });
      }
      return tx.productSale.findFirst({
        where: { id: current.id, marketId: req.user!.marketId },
        include: { items: true },
      });
    });
    return res.json({ sale });
  } catch (error) {
    if (error instanceof HttpError) return res.status(error.statusCode).json({ message: error.message });
    console.error(error);
    return res.status(500).json({ message: "Erro ao cancelar venda." });
  }
});

function normalizePaymentMethod(value: unknown): string | null {
  const normalized = String(value || "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
  const aliases: Record<string, string> = {
    CASH: "CASH", DINHEIRO: "CASH", PIX: "PIX", CREDIT: "CREDIT",
    CREDITO: "CREDIT", "CARTAO DE CREDITO": "CREDIT", DEBIT: "DEBIT",
    DEBITO: "DEBIT", "CARTAO DE DEBITO": "DEBIT",
  };
  return aliases[normalized] || null;
}

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normalizeItems(items: SaleItemInput[]) {
  const map = new Map<string, number>();

  for (const item of items) {
    const productId = String(item.productId || "").trim();
    const quantity = Number(item.quantity);

    if (!productId || !Number.isInteger(quantity) || quantity <= 0) {
      continue;
    }

    const currentQuantity = map.get(productId) || 0;

    map.set(productId, currentQuantity + quantity);
  }

  return Array.from(map.entries()).map(([productId, quantity]) => ({
    productId,
    quantity,
  }));
}

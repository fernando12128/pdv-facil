import { Router } from "express";
import { createHash } from "node:crypto";
import { prisma } from "../lib/prisma";
import { authMiddleware, type AuthenticatedRequest } from "../middlewares/authMiddleware";

export const financialOperationsRoutes = Router();
financialOperationsRoutes.use(authMiddleware);
financialOperationsRoutes.use((req: AuthenticatedRequest, res, next) =>
  ["OWNER", "MANAGER"].includes(req.user?.role || "") ? next() : res.status(403).json({ message: "Acesso restrito à administração." })
);

const fromDate = (value: unknown) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + "T12:00:00.000Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
};
const cents = (value: unknown) => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const c = Math.round(value * 100);
  return Math.abs(value * 100 - c) < 1e-6 && Number.isSafeInteger(c) && c > 0 && c <= 2147483647 ? c : null;
};
const money = (value: number) => Math.round(value) / 100;
const nextMonth = (date: Date, targetDay: number) => {
  const year = date.getUTCFullYear(), month = date.getUTCMonth() + 1;
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(days, targetDay), 12));
};
async function audit(tx: any, marketId: string, userId: string, action: string, targetType: string, targetId: string, details?: string) {
  await tx.financeAuditLog.create({ data: { marketId, userId, action, targetType, targetId, details: details || null } });
}

type FeeRule = { paymentMethod: string; feeBps: number; settlementDays: number; providerName: string; isDefault: boolean; active: boolean };
function defaultFeeByMethod(rules: FeeRule[]) {
  const byMethod = new Map<string, FeeRule>();
  for (const rule of rules) {
    if (rule.active && rule.isDefault) byMethod.set(rule.paymentMethod, rule);
  }
  return byMethod;
}

financialOperationsRoutes.get("/accounts", async (req: AuthenticatedRequest, res) => {
  const accounts = await prisma.bankAccount.findMany({ where: { marketId: req.user!.marketId }, orderBy: { createdAt: "desc" } });
  return res.json({ accounts });
});
financialOperationsRoutes.post("/accounts", async (req: AuthenticatedRequest, res) => {
  const { name, bankName, accountType, lastFour } = req.body || {};
  if (typeof name !== "string" || !name.trim() || name.length > 100 ||
      typeof bankName !== "string" || !bankName.trim() || bankName.length > 100 ||
      (lastFour && !/^\d{4}$/.test(String(lastFour))) ||
      !["CHECKING", "SAVINGS", "PAYMENT"].includes(accountType || "CHECKING")) {
    return res.status(400).json({ message: "Nome, banco, tipo ou últimos quatro dígitos inválidos." });
  }
  const marketId = req.user!.marketId;
  const account = await prisma.$transaction(async tx => {
    const created = await tx.bankAccount.create({ data: {
      marketId, name: name.trim(), bankName: bankName.trim(),
      accountType: accountType || "CHECKING", lastFour: lastFour || null
    } });
    await audit(tx, marketId, req.user!.userId, "CREATE", "BANK_ACCOUNT", created.id);
    return created;
  });
  return res.status(201).json({ account });
});
financialOperationsRoutes.get("/transactions", async (req: AuthenticatedRequest, res) => {
  const transactions = await prisma.bankTransaction.findMany({
    where: { marketId: req.user!.marketId },
    include: { bankAccount: { select: { name: true, bankName: true } }, financialEntry: { select: { id: true, description: true } } },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 1000
  });
  return res.json({ transactions: transactions.map(t => ({ ...t, amount: money(t.amountCents) })) });
});

// A interface faz parsing local de CSV/OFX. O backend recebe somente registros estruturados, nunca credenciais bancárias.
financialOperationsRoutes.post("/transactions/import", async (req: AuthenticatedRequest, res) => {
  const { bankAccountId, transactions } = req.body || {};
  const marketId = req.user!.marketId;
  if (typeof bankAccountId !== "string" || !Array.isArray(transactions) || !transactions.length || transactions.length > 1000)
    return res.status(400).json({ message: "Conta e extrato são obrigatórios (máximo 1000 linhas)." });
  const account = await prisma.bankAccount.findFirst({ where: { id: bankAccountId, marketId, active: true } });
  if (!account) return res.status(404).json({ message: "Conta não encontrada." });
  const rows: Array<{ externalId: string; description: string; amountCents: number; date: Date }> = [];
  const repeatedRows = new Map<string, number>();
  for (const [index, row] of transactions.entries()) {
    const date = fromDate(row?.date), value = Number(row?.amount);
    const absoluteCents = cents(Math.abs(value));
    const description = typeof row?.description === "string" ? row.description.trim() : "";
    if (!date || !absoluteCents || !description || description.length > 300 || !Number.isFinite(value) ||
        (row.externalId != null && (typeof row.externalId !== "string" || row.externalId.length > 160)))
      return res.status(400).json({ message: `Linha ${index + 1}: data, descrição ou valor inválido.` });
    const amountCents = value < 0 ? -absoluteCents : absoluteCents;
    // Arquivos sem FITID podem conter dois pagamentos idênticos no mesmo dia.
    // A ocorrência preserva ambos e mantém deduplicação em reimportação do mesmo arquivo.
    const fingerprint = JSON.stringify({ bankAccountId, date: row.date, amountCents, description });
    const occurrence = (repeatedRows.get(fingerprint) || 0) + 1;
    repeatedRows.set(fingerprint, occurrence);
    const externalId = String(row.externalId || "").trim() ||
      createHash("sha256").update(JSON.stringify({ fingerprint, occurrence })).digest("hex");
    rows.push({ date, amountCents, description, externalId });
  }
  try {
    const result = await prisma.$transaction(async tx => {
      let added = 0;
      for (const row of rows) {
        const existing = await tx.bankTransaction.findUnique({
          where: { bankAccountId_externalId: { bankAccountId, externalId: row.externalId } },
          select: { id: true }
        });
        if (existing) continue;
        await tx.bankTransaction.create({ data: { marketId, bankAccountId, ...row } });
        added++;
      }
      await audit(tx, marketId, req.user!.userId, "IMPORT", "BANK_ACCOUNT", bankAccountId, JSON.stringify({ submitted: rows.length, added }));
      return added;
    });
    return res.status(201).json({ added: result, duplicates: rows.length - result });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Não foi possível importar o extrato." });
  }
});
financialOperationsRoutes.get("/transactions/:id/suggestions", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const movement = await prisma.bankTransaction.findFirst({ where: { id: req.params.id, marketId, status: "UNMATCHED" } });
  if (!movement) return res.status(404).json({ message: "Movimentação não encontrada ou já conciliada." });
  const entries = await prisma.financialEntry.findMany({ where: {
    marketId, status: { in: ["OPEN", "SETTLED"] }, bankTransactionId: null,
    type: movement.amountCents < 0 ? "PAYABLE" : "RECEIVABLE",
    amountCents: Math.abs(movement.amountCents),
    dueDate: { gte: new Date(movement.date.getTime() - 30 * 86400000), lte: new Date(movement.date.getTime() + 30 * 86400000) }
  }, orderBy: { dueDate: "asc" }, take: 20 });
  return res.json({ suggestions: entries.map(e => ({ ...e, amount: money(e.amountCents) })) });
});
financialOperationsRoutes.post("/transactions/:id/reconcile", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId, entryId = req.body?.entryId;
  if (typeof entryId !== "string") return res.status(400).json({ message: "Selecione um lançamento." });
  try {
    const result = await prisma.$transaction(async tx => {
      const movement = await tx.bankTransaction.findFirst({ where: { id: req.params.id, marketId, status: "UNMATCHED" } });
      const entry = await tx.financialEntry.findFirst({ where: { id: entryId, marketId, status: { in: ["OPEN", "SETTLED"] }, bankTransactionId: null } });
      if (!movement || !entry) return "NOT_FOUND";
      if (entry.amountCents !== Math.abs(movement.amountCents) ||
          entry.type !== (movement.amountCents < 0 ? "PAYABLE" : "RECEIVABLE")) return "MISMATCH";
      const claimed = await tx.bankTransaction.updateMany({
        where: { id: movement.id, marketId, status: "UNMATCHED" }, data: { status: "MATCHED" }
      });
      if (claimed.count !== 1) return "NOT_FOUND";
      const claimedEntry = await tx.financialEntry.updateMany({
        where: { id: entryId, marketId, status: "OPEN", bankTransactionId: null },
        data: { bankTransactionId: movement.id, status: "SETTLED", settledAt: movement.date }
      });
      if (claimedEntry.count !== 1) throw new Error("Lançamento alterado durante conciliação.");
      await audit(tx, marketId, req.user!.userId, "RECONCILE", "BANK_TRANSACTION", movement.id, entry.id);
      return "OK";
    });
    if (result === "NOT_FOUND") return res.status(409).json({ message: "Movimentação ou lançamento indisponível." });
    if (result === "MISMATCH") return res.status(400).json({ message: "O valor ou o tipo não coincide." });
    return res.json({ message: "Conciliação registrada." });
  } catch (err) { console.error(err); return res.status(500).json({ message: "Falha ao conciliar." }); }
});
// Concilia um crédito bancário com UMA venda do PDV, sem gerar nova receita financeira.
financialOperationsRoutes.get("/transactions/:id/sale-suggestions", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const movement = await prisma.bankTransaction.findFirst({ where: {
    id: req.params.id, marketId, status: "UNMATCHED", amountCents: { gt: 0 }
  } });
  if (!movement) return res.status(404).json({ message: "Crédito não encontrado ou já conciliado." });
  const [sales, rules, market] = await Promise.all([
    prisma.productSale.findMany({ where: {
      marketId, status: "COMPLETED", paymentMethod: { in: ["PIX", "DEBIT", "CREDIT"] },
      bankSettlement: null,
      createdAt: { gte: new Date(movement.date.getTime() - 30 * 86400000), lte: new Date(movement.date.getTime() + 30 * 86400000) }
    }, take: 100, orderBy: { createdAt: "desc" } }),
    prisma.cardFeeRule.findMany({ where: { marketId, active: true, isDefault: true } }),
    prisma.market.findUnique({ where: { id: marketId }, select: { cardFeeEstimatesEnabled: true } })
  ]);
  if (market?.cardFeeEstimatesEnabled === false) return res.json({ suggestions: [], notice: "Estimativas desligadas." });
  const byMethod = defaultFeeByMethod(rules);
  const suggestions = sales.flatMap(sale => {
    const gross = Math.round(sale.total * 100);
    const rule = byMethod.get(sale.paymentMethod);
    if (sale.paymentMethod !== "PIX" && !rule) return [];
    const fee = rule ? Math.round(gross * rule.feeBps / 10000) : 0;
    const expected = gross - fee;
    if (movement.amountCents !== expected) return [];
    return [{ id: sale.id, createdAt: sale.createdAt, paymentMethod: sale.paymentMethod, gross: money(gross), net: money(expected), fee: money(fee) }];
  });
  return res.json({ suggestions });
});
financialOperationsRoutes.post("/transactions/:id/reconcile-sale", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId, saleId = req.body?.saleId;
  const market = await prisma.market.findUnique({ where: { id: marketId }, select: { cardFeeEstimatesEnabled: true } });
  if (market?.cardFeeEstimatesEnabled === false) return res.status(409).json({ message: "Estimativas desativadas. Conciliação automática de vendas por taxa indisponível." });
  if (typeof saleId !== "string") return res.status(400).json({ message: "Selecione uma venda." });
  try {
    const result = await prisma.$transaction(async tx => {
      const movement = await tx.bankTransaction.findFirst({ where: { id: req.params.id, marketId, status: "UNMATCHED", amountCents: { gt: 0 } } });
      const sale = await tx.productSale.findFirst({ where: { id: saleId, marketId, status: "COMPLETED",
        paymentMethod: { in: ["PIX","DEBIT","CREDIT"] }, bankSettlement: null } });
      if (!movement || !sale) return "NOT_FOUND";
      const gross = Math.round(sale.total * 100);
      const rule = await tx.cardFeeRule.findFirst({
        where: { marketId, paymentMethod: sale.paymentMethod, active: true, isDefault: true }
      });
      if (sale.paymentMethod !== "PIX" && !rule) return "FEE_MISSING";
      const fee = rule ? Math.round(gross * rule.feeBps / 10000) : 0;
      if (movement.amountCents !== gross - fee) return "MISMATCH";
      const claim = await tx.bankTransaction.updateMany({ where: { id: movement.id, marketId, status: "UNMATCHED" },
        data: { status: "MATCHED" } });
      if (!claim.count) return "NOT_FOUND";
      await tx.bankTransactionSale.create({ data: { marketId, bankTransactionId: movement.id, saleId: sale.id } });
      await audit(tx, marketId, req.user!.userId, "RECONCILE_SALE", "BANK_TRANSACTION", movement.id, sale.id);
      return "OK";
    });
    if (result === "NOT_FOUND") return res.status(409).json({ message: "Venda ou movimentação indisponível." });
    if (result === "FEE_MISSING") return res.status(400).json({ message: "Configure a taxa da modalidade em Configurações." });
    if (result === "MISMATCH") return res.status(400).json({ message: "Valor líquido da venda não corresponde ao crédito bancário." });
    return res.json({ message: "Venda conciliada sem duplicar a receita." });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return res.status(409).json({ message: "Esta venda já foi conciliada." });
    console.error(error);
    return res.status(500).json({ message: "Não foi possível conciliar a venda." });
  }
});

// Classifica movimentações que não possuem lançamento prévio (ex.: tarifa bancária).
financialOperationsRoutes.post("/transactions/:id/classify", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const category = typeof req.body?.category === "string" ? req.body.category.trim() : "";
  if (!category || category.length > 100)
    return res.status(400).json({ message: "Informe uma categoria (até 100 caracteres)." });
  try {
    const entry = await prisma.$transaction(async tx => {
      const movement = await tx.bankTransaction.findFirst({ where: { id: req.params.id, marketId, status: "UNMATCHED" } });
      if (!movement) return null;
      const claimed = await tx.bankTransaction.updateMany({
        where: { id: movement.id, marketId, status: "UNMATCHED" }, data: { status: "MATCHED" }
      });
      if (!claimed.count) return null;
      const created = await tx.financialEntry.create({ data: {
        marketId, bankTransactionId: movement.id,
        type: movement.amountCents < 0 ? "PAYABLE" : "RECEIVABLE",
        category, description: movement.description,
        amountCents: Math.abs(movement.amountCents), dueDate: movement.date,
        settledAt: movement.date, status: "SETTLED",
        notes: "Gerado por classificação manual de extrato bancário."
      } });
      await audit(tx, marketId, req.user!.userId, "CLASSIFY", "BANK_TRANSACTION", movement.id, created.id);
      return created;
    });
    return entry ? res.status(201).json({ entry }) : res.status(409).json({ message: "Movimentação já conciliada ou inexistente." });
  } catch (error) { console.error(error); return res.status(500).json({ message: "Falha ao classificar." }); }
});

financialOperationsRoutes.get("/recurrences", async (req: AuthenticatedRequest, res) => {
  return res.json({ rules: await prisma.recurringRule.findMany({ where: { marketId: req.user!.marketId }, orderBy: { createdAt: "desc" } }) });
});
financialOperationsRoutes.post("/recurrences", async (req: AuthenticatedRequest, res) => {
  const { type, description, category, amount, nextDueDate } = req.body || {};
  const amountCents = cents(amount), date = fromDate(nextDueDate);
  if (!["PAYABLE","RECEIVABLE"].includes(type) || !description?.trim() || !category?.trim() ||
      typeof description !== "string" || typeof category !== "string" || description.length > 160 || category.length > 100 ||
      !amountCents || !date) return res.status(400).json({ message: "Dados da recorrência inválidos." });
  const marketId = req.user!.marketId;
  const rule = await prisma.$transaction(async tx => {
    const created = await tx.recurringRule.create({ data: {
      marketId, type, description: description.trim(), category: category.trim(), amountCents,
      dayOfMonth: date.getUTCDate(), nextDueDate: date
    } });
    await audit(tx, marketId, req.user!.userId, "CREATE", "RECURRENCE", created.id);
    return created;
  });
  return res.status(201).json({ rule });
});
financialOperationsRoutes.post("/recurrences/generate", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  // Gera até o fim do próximo mês; não é um agendador de segundo plano.
  const now = new Date();
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 0, 23, 59));
  try {
    const count = await prisma.$transaction(async tx => {
      const rules = await tx.recurringRule.findMany({ where: { marketId, active: true, nextDueDate: { lte: cutoff } } });
      let count = 0;
      for (const rule of rules) {
        let due = rule.nextDueDate;
        for (let i = 0; i < 120 && due <= cutoff; i++) {
          await tx.financialEntry.create({ data: {
            marketId, recurrenceId: rule.id, type: rule.type, category: rule.category,
            description: rule.description, amountCents: rule.amountCents, dueDate: due
          } });
          count++;
          due = nextMonth(due, rule.dayOfMonth);
        }
        await tx.recurringRule.update({ where: { id: rule.id }, data: { nextDueDate: due } });
      }
      if (count) await audit(tx, marketId, req.user!.userId, "GENERATE", "RECURRENCES", marketId, String(count));
      return count;
    });
    return res.json({ generated: count });
  } catch (err) { console.error(err); return res.status(500).json({ message: "Falha ao gerar recorrências." }); }
});
financialOperationsRoutes.patch("/recurrences/:id/disable", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const updated = await prisma.recurringRule.updateMany({ where: { id: req.params.id, marketId }, data: { active: false } });
  return updated.count ? res.json({ message: "Recorrência desativada." }) : res.status(404).json({ message: "Recorrência não encontrada." });
});
financialOperationsRoutes.get("/audit", async (req: AuthenticatedRequest, res) => {
  const logs = await prisma.financeAuditLog.findMany({ where: { marketId: req.user!.marketId }, orderBy: { createdAt: "desc" }, take: 100 });
  return res.json({ logs });
});
financialOperationsRoutes.get("/card-fees", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const [rules, market] = await Promise.all([
    prisma.cardFeeRule.findMany({ where: { marketId }, orderBy: [{ paymentMethod: "asc" }, { providerName: "asc" }] }),
    prisma.market.findUnique({ where: { id: marketId }, select: { cardFeeEstimatesEnabled: true } })
  ]);
  return res.json({ rules, estimatesEnabled: market?.cardFeeEstimatesEnabled ?? true });
});
financialOperationsRoutes.patch("/card-fees/settings", async (req: AuthenticatedRequest, res) => {
  if (typeof req.body?.enabled !== "boolean")
    return res.status(400).json({ message: "Informe enabled como verdadeiro ou falso." });
  const marketId = req.user!.marketId;
  await prisma.$transaction(async tx => {
    await tx.market.update({ where: { id: marketId }, data: { cardFeeEstimatesEnabled: req.body.enabled } });
    await audit(tx, marketId, req.user!.userId, "TOGGLE_ESTIMATES", "CARD_FEES", marketId, String(req.body.enabled));
  });
  return res.json({ estimatesEnabled: req.body.enabled });
});
financialOperationsRoutes.put("/card-fees", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const { paymentMethod, providerName, feePercent, settlementDays, isDefault } = req.body || {};
  if (!["CREDIT", "DEBIT", "PIX"].includes(paymentMethod) ||
      typeof providerName !== "string" || !providerName.trim() || providerName.trim().length > 120 ||
      typeof feePercent !== "number" || !Number.isFinite(feePercent) || feePercent < 0 || feePercent > 30 ||
      !Number.isSafeInteger(settlementDays) || settlementDays < 0 || settlementDays > 90 ||
      (isDefault !== undefined && typeof isDefault !== "boolean")) {
    return res.status(400).json({ message: "Informe modalidade (crédito, débito ou Pix), adquirente, percentual (0–30) e prazo (0–90 dias)." });
  }
  const name = providerName.trim();
  const feeBps = Math.round(feePercent * 100);
  const saved = await prisma.$transaction(async tx => {
    const oldDefault = await tx.cardFeeRule.findFirst({ where: { marketId, paymentMethod, active: true, isDefault: true } });
    const makeDefault = isDefault === true || (!oldDefault && isDefault !== false);
    if (makeDefault) await tx.cardFeeRule.updateMany({ where: { marketId, paymentMethod }, data: { isDefault: false } });
    const rule = await tx.cardFeeRule.upsert({
      where: { marketId_paymentMethod_providerName: { marketId, paymentMethod, providerName: name } },
      create: { marketId, paymentMethod, providerName: name, feeBps, settlementDays, active: true, isDefault: makeDefault },
      update: { feeBps, settlementDays, active: true, ...(makeDefault ? { isDefault: true } : {}) }
    });
    await audit(tx, marketId, req.user!.userId, "CONFIGURE", "CARD_FEE", rule.id, paymentMethod + " " + name);
    return rule;
  });
  return res.json({ rule: saved });
});
// Salva uma maquininha com até três modalidades numa única transação.
// Mantém compatibilidade com as regras antigas separadas por modalidade.
financialOperationsRoutes.put("/card-machines", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const name = req.body?.providerName;
  const modalities = req.body?.modalities;
  const makeDefault = req.body?.makeDefault === true;
  const replaceModalities = req.body?.replaceModalities === true;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 120 ||
      !Array.isArray(modalities) || modalities.length < 1 || modalities.length > 3 ||
      (req.body?.makeDefault !== undefined && typeof req.body.makeDefault !== "boolean") ||
      (req.body?.replaceModalities !== undefined && typeof req.body.replaceModalities !== "boolean")) {
    return res.status(400).json({ message: "Informe a maquininha e ao menos uma modalidade." });
  }
  const seen = new Set<string>();
  for (const item of modalities) {
    if (!item || !["CREDIT", "DEBIT", "PIX"].includes(item.paymentMethod) ||
        seen.has(item.paymentMethod) || typeof item.feePercent !== "number" ||
        !Number.isFinite(item.feePercent) || item.feePercent < 0 || item.feePercent > 30 ||
        !Number.isSafeInteger(item.settlementDays) || item.settlementDays < 0 || item.settlementDays > 90) {
      return res.status(400).json({ message: "Taxas, prazos ou modalidades inválidos." });
    }
    seen.add(item.paymentMethod);
  }
  try {
    const rules = await prisma.$transaction(async tx => {
      const saved = [];
      for (const item of modalities) {
        const oldDefault = await tx.cardFeeRule.findFirst({
          where: { marketId, paymentMethod: item.paymentMethod, active: true, isDefault: true }
        });
        const isDefault = makeDefault || !oldDefault || oldDefault.providerName === name.trim();
        if (isDefault) {
          await tx.cardFeeRule.updateMany({
            where: { marketId, paymentMethod: item.paymentMethod }, data: { isDefault: false }
          });
        }
        const rule = await tx.cardFeeRule.upsert({
          where: { marketId_paymentMethod_providerName: {
            marketId, paymentMethod: item.paymentMethod, providerName: name.trim()
          } },
          create: {
            marketId, paymentMethod: item.paymentMethod, providerName: name.trim(),
            feeBps: Math.round(item.feePercent * 100), settlementDays: item.settlementDays,
            active: true, isDefault
          },
          update: {
            feeBps: Math.round(item.feePercent * 100), settlementDays: item.settlementDays,
            active: true, isDefault
          }
        });
        saved.push(rule);
      }
      if (replaceModalities) {
        // Uma edição substitui as modalidades habilitadas da mesma maquininha.
        // Regras antigas ficam inativas, preservando o histórico.
        const removed = await tx.cardFeeRule.findMany({
          where: { marketId, providerName: name.trim(), paymentMethod: { notIn: [...seen] }, active: true }
        });
        for (const outdated of removed) {
          await tx.cardFeeRule.update({
            where: { id: outdated.id }, data: { active: false, isDefault: false }
          });
          if (outdated.isDefault) {
            const replacement = await tx.cardFeeRule.findFirst({
              where: { marketId, paymentMethod: outdated.paymentMethod, active: true, id: { not: outdated.id } },
              orderBy: { createdAt: "asc" }
            });
            if (replacement) await tx.cardFeeRule.update({
              where: { id: replacement.id }, data: { isDefault: true }
            });
          }
        }
      }
      await audit(tx, marketId, req.user!.userId, "CONFIGURE_MACHINE", "CARD_FEE", marketId,
        name.trim() + " [" + [...seen].join(",") + "]");
      return saved;
    });
    return res.json({ rules, message: "Maquininha e modalidades salvas." });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: "Não foi possível salvar a maquininha." });
  }
});

financialOperationsRoutes.patch("/card-fees/:id/default", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const rule = await prisma.cardFeeRule.findFirst({ where: { id: req.params.id, marketId } });
  if (!rule || !rule.active) return res.status(404).json({ message: "Maquininha ativa não encontrada." });
  await prisma.$transaction(async tx => {
    await tx.cardFeeRule.updateMany({ where: { marketId, paymentMethod: rule.paymentMethod }, data: { isDefault: false } });
    await tx.cardFeeRule.update({ where: { id: rule.id }, data: { isDefault: true } });
    await audit(tx, marketId, req.user!.userId, "SET_DEFAULT", "CARD_FEE", rule.id);
  });
  return res.json({ message: "Maquininha padrão definida para esta modalidade." });
});
financialOperationsRoutes.patch("/card-fees/:id/status", async (req: AuthenticatedRequest, res) => {
  const marketId = req.user!.marketId;
  const rule = await prisma.cardFeeRule.findFirst({ where: { id: req.params.id, marketId } });
  if (!rule) return res.status(404).json({ message: "Maquininha não encontrada." });
  const enabled = !rule.active;
  await prisma.$transaction(async tx => {
    await tx.cardFeeRule.update({ where: { id: rule.id }, data: {
      active: enabled, isDefault: enabled ? rule.isDefault : false
    } });
    if (!enabled && rule.isDefault) {
      const next = await tx.cardFeeRule.findFirst({ where: {
        marketId, paymentMethod: rule.paymentMethod, active: true, id: { not: rule.id }
      }, orderBy: { createdAt: "asc" } });
      if (next) await tx.cardFeeRule.update({ where: { id: next.id }, data: { isDefault: true } });
    }
    if (enabled) {
      const current = await tx.cardFeeRule.findFirst({ where: { marketId, paymentMethod: rule.paymentMethod, active: true, isDefault: true } });
      if (!current) await tx.cardFeeRule.update({ where: { id: rule.id }, data: { isDefault: true } });
    }
    await audit(tx, marketId, req.user!.userId, enabled ? "ACTIVATE" : "DISABLE", "CARD_FEE", rule.id);
  });
  return res.json({ message: enabled ? "Maquininha ativada." : "Maquininha desativada." });
});
financialOperationsRoutes.get("/card-forecast", async (req: AuthenticatedRequest, res) => {
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ message: "Mês inválido." });
  const from = new Date(month + "-01T00:00:00.000Z");
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  const marketId = req.user!.marketId;
  const [sales, rules, market] = await Promise.all([
    prisma.productSale.findMany({ where: { marketId, status: "COMPLETED", createdAt: { gte: from, lt: to }, paymentMethod: { in: ["CREDIT", "DEBIT", "PIX"] } },
      select: { id: true, createdAt: true, paymentMethod: true, total: true } }),
    prisma.cardFeeRule.findMany({ where: { marketId, active: true, isDefault: true } }),
    prisma.market.findUnique({ where: { id: marketId }, select: { cardFeeEstimatesEnabled: true } })
  ]);
  const enabled = market?.cardFeeEstimatesEnabled ?? true;
  const byMethod = defaultFeeByMethod(rules);
  const forecast = enabled ? sales.filter(sale => sale.paymentMethod !== "PIX" || byMethod.has("PIX")).map(sale => {
    const rule = byMethod.get(sale.paymentMethod);
    const grossCents = Math.round(sale.total * 100);
    const feeCents = rule ? Math.round(grossCents * rule.feeBps / 10000) : null;
    const expected = rule ? new Date(sale.createdAt.getTime() + rule.settlementDays * 86400000) : null;
    return {
      saleId: sale.id, paymentMethod: sale.paymentMethod,
      provider: rule?.providerName || null,
      gross: money(grossCents),
      fee: feeCents === null ? null : money(feeCents),
      net: feeCents === null ? null : money(grossCents - feeCents),
      expectedAt: expected?.toISOString() || null
    };
  }) : [];
  return res.json({ month, estimatesEnabled: enabled, forecast, notice: enabled
    ? "Previsão gerencial pela maquininha padrão da modalidade, sem identificar a maquininha usada na venda. Pode divergir das taxas reais."
    : "Estimativas de taxas desativadas por este estabelecimento. Nenhum valor é calculado." });
});
financialOperationsRoutes.get("/connectors", async (_req, res) => {
  return res.json({ providers: [
    { id: "OPEN_FINANCE", label: "Open Finance", status: "NOT_CONFIGURED" },
    { id: "CARD_ACQUIRERS", label: "Adquirentes / maquininhas", status: "NOT_CONFIGURED" }
  ], mode: "MANUAL_ONLY" });
});

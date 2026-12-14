import { Router } from "express";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/prisma";
import { getStockRotation } from "../lib/stockRotation";
import {
  authMiddleware,
  AuthenticatedRequest,
} from "../middlewares/authMiddleware";

export const managementRoutes = Router();

managementRoutes.use(authMiddleware);

function marketId(req: AuthenticatedRequest) {
  return req.user?.marketId || "";
}

managementRoutes.get("/categories", async (req: AuthenticatedRequest, res) => {
  const categories = await prisma.category.findMany({
    where: { marketId: marketId(req) },
    orderBy: { name: "asc" },
  });
  return res.json({ categories });
});

managementRoutes.post("/categories", async (req: AuthenticatedRequest, res) => {
  const name = String(req.body.name || "").trim();
  const color = String(req.body.color || "#3b82f6").trim();

  if (!name) {
    return res.status(400).json({ message: "Nome obrigatório." });
  }

  try {
    const category = await prisma.category.create({
      data: { marketId: marketId(req), name, color },
    });
    return res.status(201).json({ category });
  } catch {
    return res.status(409).json({ message: "Esta categoria já existe." });
  }
});

managementRoutes.delete(
  "/categories/:id",
  async (req: AuthenticatedRequest, res) => {
    const result = await prisma.category.deleteMany({
      where: { id: req.params.id, marketId: marketId(req) },
    });
    if (!result.count) {
      return res.status(404).json({ message: "Categoria não encontrada." });
    }
    return res.json({ message: "Categoria excluída." });
  }
);

managementRoutes.get("/customers", async (req: AuthenticatedRequest, res) => {
  const customers = await prisma.customer.findMany({
    where: { marketId: marketId(req) },
    orderBy: { createdAt: "desc" },
  });
  return res.json({ customers });
});

managementRoutes.post("/customers", async (req: AuthenticatedRequest, res) => {
  const name = String(req.body.name || "").trim();
  if (!name) {
    return res.status(400).json({ message: "Nome obrigatório." });
  }

  const customer = await prisma.customer.create({
    data: {
      marketId: marketId(req),
      name,
      phone: req.body.phone ? String(req.body.phone).trim() : null,
      email: req.body.email ? String(req.body.email).trim() : null,
      document: req.body.document ? String(req.body.document).trim() : null,
    },
  });
  return res.status(201).json({ customer });
});

managementRoutes.delete(
  "/customers/:id",
  async (req: AuthenticatedRequest, res) => {
    // Não apague créditos e trilha financeira por exclusão acidental do cadastro.
    const credits = await prisma.cashbackCredit.count({
      where: { customerId: req.params.id, marketId: marketId(req) }
    });
    if (credits > 0) {
      return res.status(409).json({
        message: "Cliente possui histórico de cashback. Mantenha o cadastro para preservar os créditos e a auditoria."
      });
    }
    const result = await prisma.customer.deleteMany({
      where: { id: req.params.id, marketId: marketId(req) },
    });
    if (!result.count) {
      return res.status(404).json({ message: "Cliente não encontrado." });
    }
    return res.json({ message: "Cliente excluído." });
  }
);

managementRoutes.get("/employees", async (req: AuthenticatedRequest, res) => {
  const employees = await prisma.employee.findMany({
    where: { marketId: marketId(req) },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      role: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return res.json({ employees });
});

managementRoutes.post("/employees", async (req: AuthenticatedRequest, res) => {
  const name = String(req.body.name || "").trim();
  const role = req.body.role === "MANAGER" ? "MANAGER" : "CASHIER";
  const pin = req.body.pin ? String(req.body.pin).trim() : null;

  if (!name) {
    return res.status(400).json({ message: "Nome obrigatório." });
  }

  if (pin && !/^\d{4}$/.test(pin)) {
    return res.status(400).json({ message: "O PIN deve ter 4 dígitos." });
  }

  const employee = await prisma.employee.create({
    data: {
      marketId: marketId(req),
      name,
      role,
      pin: pin ? await bcrypt.hash(pin, 10) : null,
      isActive: req.body.isActive !== false,
    },
    select: {
      id: true,
      name: true,
      role: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return res.status(201).json({ employee });
});

managementRoutes.patch(
  "/employees/:id/status",
  async (req: AuthenticatedRequest, res) => {
    const current = await prisma.employee.findFirst({
      where: { id: req.params.id, marketId: marketId(req) },
    });
    if (!current) {
      return res.status(404).json({ message: "Funcionário não encontrado." });
    }
    const employee = await prisma.employee.update({
      where: { id: current.id },
      data: { isActive: !current.isActive },
      select: {
        id: true,
        name: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return res.json({ employee });
  }
);

managementRoutes.delete(
  "/employees/:id",
  async (req: AuthenticatedRequest, res) => {
    const result = await prisma.employee.deleteMany({
      where: { id: req.params.id, marketId: marketId(req) },
    });
    if (!result.count) {
      return res.status(404).json({ message: "Funcionário não encontrado." });
    }
    return res.json({ message: "Funcionário excluído." });
  }
);

const defaultPayments = ["CASH", "PIX", "CREDIT", "DEBIT"];

managementRoutes.get(
  "/payment-settings",
  async (req: AuthenticatedRequest, res) => {
    await Promise.all(
      defaultPayments.map((type) =>
        prisma.paymentSetting.upsert({
          where: {
            marketId_type: { marketId: marketId(req), type },
          },
          update: {},
          create: { marketId: marketId(req), type, isEnabled: true },
        })
      )
    );

    const paymentSettings = await prisma.paymentSetting.findMany({
      where: { marketId: marketId(req) },
      orderBy: { type: "asc" },
    });
    return res.json({ paymentSettings });
  }
);

managementRoutes.patch(
  "/payment-settings/:type",
  async (req: AuthenticatedRequest, res) => {
    const type = String(req.params.type || "").toUpperCase();
    if (!defaultPayments.includes(type)) {
      return res.status(400).json({ message: "Forma de pagamento inválida." });
    }

    const paymentSetting = await prisma.paymentSetting.upsert({
      where: {
        marketId_type: { marketId: marketId(req), type },
      },
      update: { isEnabled: Boolean(req.body.isEnabled) },
      create: {
        marketId: marketId(req),
        type,
        isEnabled: Boolean(req.body.isEnabled),
      },
    });
    return res.json({ paymentSetting });
  }
);

// Programa privado da loja: apenas OWNER/MANAGER configuram; não é crédito da Nota Fiscal Paulista.
managementRoutes.get("/cashback", async (req: AuthenticatedRequest, res) => {
  const market = await prisma.market.findUnique({
    where: { id: marketId(req) },
    select: { cashbackEnabled: true, cashbackRateBps: true, cashbackMaxRedemptionBps: true, cashbackExpirationDays: true }
  });
  if (!market) return res.status(404).json({ message: "Empresa não encontrada." });
  return res.json({ enabled: market.cashbackEnabled, percent: market.cashbackRateBps / 100, maxRedemptionPercent: market.cashbackMaxRedemptionBps / 100, expirationDays: market.cashbackExpirationDays });
});
managementRoutes.put("/cashback", async (req: AuthenticatedRequest, res) => {
  if (!req.user || !["OWNER", "MANAGER"].includes(req.user.role)) {
    return res.status(403).json({ message: "Sem permissão para alterar o cashback." });
  }
  const { enabled, percent, maxRedemptionPercent, expirationDays } = req.body || {};
  if (typeof enabled !== "boolean" || typeof percent !== "number" ||
      !Number.isFinite(percent) || percent < 0 || percent > 100 ||
      !Number.isInteger(Math.round(percent * 100)) ||
      Math.abs(percent * 100 - Math.round(percent * 100)) > 0.000001) {
    return res.status(400).json({ message: "Informe ativação e percentual de cashback entre 0 e 100." });
  }
  if (typeof maxRedemptionPercent !== "number" || !Number.isFinite(maxRedemptionPercent) ||
      maxRedemptionPercent < 0 || maxRedemptionPercent > 100 ||
      Math.abs(maxRedemptionPercent * 100 - Math.round(maxRedemptionPercent * 100)) > 0.000001) {
    return res.status(400).json({ message: "O limite de utilização deve estar entre 0% e 100%, com até duas casas decimais." });
  }
  if (expirationDays !== undefined && expirationDays !== null && (!Number.isSafeInteger(expirationDays) || expirationDays < 1 || expirationDays > 3650)) {
    return res.status(400).json({ message: "A validade deve estar desligada ou ser entre 1 e 3650 dias inteiros." });
  }
  const market = await prisma.market.update({
    where: { id: marketId(req) },
    data: { cashbackEnabled: enabled, cashbackRateBps: Math.round(percent * 100), cashbackMaxRedemptionBps: Math.round(maxRedemptionPercent * 100), ...(expirationDays !== undefined ? { cashbackExpirationDays: expirationDays } : {}) },
    select: { cashbackEnabled: true, cashbackRateBps: true, cashbackMaxRedemptionBps: true, cashbackExpirationDays: true }
  });
  return res.json({ enabled: market.cashbackEnabled, percent: market.cashbackRateBps / 100, maxRedemptionPercent: market.cashbackMaxRedemptionBps / 100, expirationDays: market.cashbackExpirationDays });
});
managementRoutes.get("/customers/:id/cashback", async (req: AuthenticatedRequest, res) => {
  const customer = await prisma.customer.findFirst({
    where: { id: req.params.id, marketId: marketId(req) },
    select: { id: true, name: true }
  });
  if (!customer) return res.status(404).json({ message: "Cliente não encontrado nesta empresa." });
  const now = new Date();
  const credits = await prisma.cashbackCredit.findMany({
    where: { customerId: customer.id, marketId: marketId(req), status: "EARNED" },
    select: { amountCents: true, redeemedCents: true, expiresAt: true }
  });
  const validCredits = credits.filter(c => !c.expiresAt || c.expiresAt > now);
  const earnedCents = credits.reduce((sum, c) => sum + c.amountCents, 0);
  const redeemedCents = credits.reduce((sum, c) => sum + c.redeemedCents, 0);
  const availableCents = validCredits.reduce((sum, c) => sum + Math.max(0, c.amountCents - c.redeemedCents), 0);
  const expiredCents = credits.filter(c => c.expiresAt && c.expiresAt <= now)
    .reduce((sum, c) => sum + Math.max(0, c.amountCents - c.redeemedCents), 0);
  const nextExpiration = validCredits.filter(c => c.expiresAt && c.amountCents > c.redeemedCents)
    .map(c => c.expiresAt!.getTime()).sort((a, b) => a - b)[0];
  return res.json({
    customerId: customer.id, earnedCents, redeemedCents, availableCents, expiredCents,
    nextExpirationAt: nextExpiration === undefined ? null : new Date(nextExpiration).toISOString(),
    notice: "A validade é definida quando o crédito é concedido. Cashback vencido não pode ser utilizado."
  });
});

managementRoutes.get("/market", async (req: AuthenticatedRequest, res) => {
  const market = await prisma.market.findUnique({
    where: { id: marketId(req) },
    include: { owner: { select: { name: true, email: true } } },
  });
  return res.json({ market });
});

managementRoutes.put("/market", async (req: AuthenticatedRequest, res) => {
  const name = String(req.body.name || "").trim();
  if (!name) {
    return res.status(400).json({ message: "Nome do mercado é obrigatório." });
  }

  const market = await prisma.market.update({
    where: { id: marketId(req) },
    data: {
      name,
      phone: req.body.phone ? String(req.body.phone).trim() : null,
      address: req.body.address ? String(req.body.address).trim() : null,
    },
  });

  if (req.body.ownerName) {
    await prisma.user.update({
      where: { id: req.user!.userId },
      data: { name: String(req.body.ownerName).trim() },
    });
  }

  return res.json({ market });
});

managementRoutes.get("/stock/rotation", async (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Não autenticado." });
    return res.json(await getStockRotation(req.user.marketId));
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: "Erro ao consultar giro de estoque." });
  }
});

managementRoutes.patch(
  "/stock/:productId",
  async (req: AuthenticatedRequest, res) => {
    const product = await prisma.product.findFirst({
      where: { id: req.params.productId, marketId: marketId(req) },
    });
    if (!product) {
      return res.status(404).json({ message: "Produto não encontrado." });
    }

    const adjustment = Number(req.body.adjustment);
    if (!Number.isInteger(adjustment)) {
      return res.status(400).json({ message: "Ajuste inválido." });
    }

    const updatedProduct = await prisma.product.update({
      where: { id: product.id },
      data: { stock: Math.max(0, product.stock + adjustment) },
    });
    return res.json({ product: updatedProduct });
  }
);

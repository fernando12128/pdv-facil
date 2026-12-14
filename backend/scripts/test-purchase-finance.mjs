import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, readdirSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";

const backendDir = process.cwd();
const temp = mkdtempSync(join(tmpdir(), "pdv-compra-financeiro-"));
const dbPath = join(temp, "test.sqlite").replaceAll("\\", "/");
const dbUrl = `file:${dbPath}`;
const db = new Database(dbPath);
db.pragma("foreign_keys=ON");
const migrations = readdirSync(join(backendDir, "prisma/migrations"))
  .filter(name => existsSync(join(backendDir, "prisma/migrations", name, "migration.sql"))).sort();
for (const migration of migrations) {
  db.exec(readFileSync(join(backendDir, "prisma/migrations", migration, "migration.sql"), "utf8"));
}
db.close();

const port = await new Promise((resolve, reject) => {
  const server = createServer();
  server.on("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = address && typeof address !== "string" ? address.port : 0;
    server.close(() => resolve(port));
  });
});
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
  cwd: backendDir,
  env: { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: "chave-teste-compra-financeiro", ACCOUNT_EMAIL_MODE: "mock", NODE_ENV: "test", PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"]
});
let serverLogs = "";
server.stdout.on("data", chunk => { serverLogs += chunk; });
server.stderr.on("data", chunk => { serverLogs += chunk; });

async function request(path, { token, method = "GET", body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}
function assert(condition, description, details = "") {
  if (!condition) throw new Error(`FAIL ${description} ${details}`);
  console.log(`PASS ${description}`);
}
async function register(tag) {
  const email = `test-${tag}@example.test`;
  const signup = await request("/auth/register", { method: "POST", body: { email, password: "senha-de-teste-123", marketName: `Empresa ${tag}` } });
  assert(signup.status === 201 && signup.data.developmentToken, "Cadastro em mock");
  const verified = await request("/auth/verify-email", { method: "POST", body: { email, token: signup.data.developmentToken } });
  assert(verified.status === 200, "Confirmação da conta");
  const login = await request("/auth/login", { method: "POST", body: { email, password: "senha-de-teste-123" } });
  assert(login.status === 200, "Login");
  return login.data.token;
}

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error(serverLogs);
    try { if ((await fetch(base + "/")).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert(ready, "API iniciada", serverLogs);
  const tokenA = await register("a");
  const tokenB = await register("b");
  const readinessInitial = await request("/fiscal/readiness", { token: tokenA });
  assert(readinessInitial.status === 200 && readinessInitial.data.readyToIssue === false &&
    readinessInitial.data.issuanceEnabled === false,
    "Diagnóstico fiscal nunca indica emissão habilitada sem credenciamento");
  const initialDocuments = await request("/fiscal/documents", { token: tokenA });
  assert(initialDocuments.status === 200 && initialDocuments.data.documents.length === 0,
    "Fila de documentos fiscais inicia vazia");

  const product = await request("/products", { token: tokenA, method: "POST", body: {
    name: "Produto Teste", salePrice: 20, cost: 10, stock: 5
  } });
  assert(product.status === 201, "Produto criado");

  const favoriteOn = await request(`/products/${product.data.product.id}/pdv-favorite`, {
    token: tokenA, method: "PATCH", body: { isFavorite: true }
  });
  assert(favoriteOn.status === 200 && favoriteOn.data.product.isPdvFavorite === true &&
    favoriteOn.data.product.isFeatured === false, "Favorito do PDV sem alterar destaques da loja online");
  const favoriteList = await request("/products", { token: tokenA });
  assert(favoriteList.data.products.find(item => item.id === product.data.product.id)?.isPdvFavorite === true,
    "Favoritos persistem na listagem após atualização");
  const foreignFavorite = await request(`/products/${product.data.product.id}/pdv-favorite`, {
    token: tokenB, method: "PATCH", body: { isFavorite: false }
  });
  assert(foreignFavorite.status === 404, "Empresa diferente não altera favorito do PDV");
  const invalidFavorite = await request(`/products/${product.data.product.id}/pdv-favorite`, {
    token: tokenA, method: "PATCH", body: { isFavorite: "sim" }
  });
  assert(invalidFavorite.status === 400, "Favorito exige valor booleano");
  const favoriteOff = await request(`/products/${product.data.product.id}/pdv-favorite`, {
    token: tokenA, method: "PATCH", body: { isFavorite: false }
  });
  assert(favoriteOff.status === 200 && favoriteOff.data.product.isPdvFavorite === false,
    "Remover favorito mantém produto disponível");

  const withStock = await request(`/products/${product.data.product.id}`, { token: tokenA, method: "DELETE" });
  assert(withStock.status === 409, "Exclusão de produto com estoque é bloqueada");
  const disposable = await request("/products", { token: tokenA, method: "POST", body: {
    name: "Produto descartável", salePrice: 5, cost: 2, stock: 0
  } });
  assert(disposable.status === 201, "Produto sem histórico criado");
  const disposableId = disposable.data.product.id;
  const foreignDelete = await request(`/products/${disposableId}`, { token: tokenB, method: "DELETE" });
  assert(foreignDelete.status === 404, "Outra empresa não pode excluir produto");
  const removed = await request(`/products/${disposableId}`, { token: tokenA, method: "DELETE" });
  assert(removed.status === 200, "Exclusão definitiva de produto sem histórico funciona");

  const oldProduct = await request("/products", { token: tokenA, method: "POST", body: {
    name: "Produto sem giro", salePrice: 21, cost: 8, stock: 7
  } });
  assert(oldProduct.status === 201, "Produto de baixo giro criado");
  // Simula produto antigo com estoque, sem nunca vender. O banco é descartável.
  const ageDb = new Database(dbPath);
  ageDb.prepare('UPDATE "Product" SET "createdAt" = ? WHERE "id" = ?')
    .run(Date.now() - 40 * 86400000, oldProduct.data.product.id);
  ageDb.close();
  const rotation = await request("/management/stock/rotation", { token: tokenA });
  const stalled = rotation.data?.items?.find(item => item.id === oldProduct.data.product.id);
  assert(rotation.status === 200 && stalled?.neverSold && stalled.daysWithoutSales >= 30 &&
    stalled.capitalCents === 5600, "Estoque parado identifica produto antigo sem venda e custo do saldo");
  const young = rotation.data.items.find(item => item.id === product.data.product.id);
  assert(young?.status === "NEW", "Produto recém-cadastrado não gera alerta de 14 dias");
  const dashboardSlow = await request("/dashboard", { token: tokenA });
  assert(dashboardSlow.status === 200 && dashboardSlow.data.slowStockCount >= 1 &&
    dashboardSlow.data.slowStockCapitalCents >= 5600, "Dashboard sinaliza estoque sem giro");
  const tenantRotation = await request("/management/stock/rotation", { token: tokenB });
  assert(tenantRotation.status === 200 && !tenantRotation.data.items.some(item => item.id === oldProduct.data.product.id),
    "Produtos sem giro isolados entre empresas");
  const fiscalBefore = await request("/fiscal/settings", { token: tokenA });
  assert(fiscalBefore.status === 200 && fiscalBefore.data.settings.issuanceEnabled === false &&
    fiscalBefore.data.integration.apiCallsEnabled === false, "Emissão fiscal inicia completamente desativada");
  const invalidFiscal = await request("/fiscal/settings", { token: tokenA, method: "PUT", body: {
    legalName: "Comércio Teste", cnpj: "11111111111111", receiptWidth: 80
  } });
  assert(invalidFiscal.status === 400, "CNPJ inválido bloqueado");
  const configured = await request("/fiscal/settings", { token: tokenA, method: "PUT", body: {
    legalName: "Loja Homologação", tradeName: "Loja de Teste", cnpj: "11222333000181",
    stateCode: "SP", cityName: "São Paulo", cityIbgeCode: "3550308",
    taxRegime: "SIMPLES_NACIONAL", street: "Rua Teste", streetNumber: "10",
    receiptWidth: 58, issuanceEnabled: true, environment: "PRODUCTION"
  } });
  assert(configured.status === 200 && configured.data.settings.issuanceEnabled === false &&
    configured.data.settings.environment === "HOMOLOGATION", "Configurações impedem ativação fiscal por requisição");
  const fiscalOtherTenant = await request("/fiscal/settings", { token: tokenB });
  assert(fiscalOtherTenant.status === 200 && !fiscalOtherTenant.data.settings.cnpj,
    "Configurações fiscais isoladas entre empresas");
  const fiscalProductResult = await request(`/products/${product.data.product.id}`, { token: tokenA, method: "PUT", body: {
    name: "Produto Teste", sku: "", barcode: "", category: "", brand: "",
    isActive: true, salePrice: 20, cost: 10, useSameOnlinePrice: true, onlinePrice: 20,
    stock: 5, minStock: 0, allowBackorder: false, isVisibleOnline: false,
    description: "", imageUrl: "", isFeatured: false, allowPickup: true, allowDelivery: true,
    ncm: "22021000", cest: "", cfop: "5102", fiscalUnit: "UN", originCode: "0", taxSituation: "102"
  } });
  assert(fiscalProductResult.status === 200 && fiscalProductResult.data.product.ncm === "22021000", "Classificação fiscal do produto atualizada");
  const supplier = await request("/purchases/suppliers", { token: tokenA, method: "POST", body: { name: "Distribuidora Teste" } });
  assert(supplier.status === 201, "Fornecedor criado");
  const dueDate = "2026-12-10";
  const purchase = await request("/purchases", { token: tokenA, method: "POST", body: {
    supplierId: supplier.data.supplier.id, reference: "ROM-TESTE-001", dueDate,
    items: [{ productId: product.data.product.id, quantity: 4, unitCost: 12.5 }]
  } });
  assert(purchase.status === 201 && purchase.data.purchase.total === 50, "Romaneio criado");
  const historicalDelete = await request(`/products/${product.data.product.id}`, { token: tokenA, method: "DELETE" });
  assert(historicalDelete.status === 409, "Produto usado em compra continua protegido");
  const id = purchase.data.purchase.id;
  const ledger = await request("/finance/entries", { token: tokenA });
  const linked = ledger.data.entries.filter(item => item.purchaseId === id);
  assert(ledger.status === 200 && linked.length === 1, "Existe exatamente uma conta a pagar para o romaneio");
  assert(linked[0].amountCents === 5000 && linked[0].type === "PAYABLE" && linked[0].status === "OPEN" &&
    linked[0].dueDate.startsWith(dueDate), "Conta a pagar com valor, vencimento e status corretos");
  const foreign = await request("/finance/entries", { token: tokenB });
  assert(foreign.status === 200 && foreign.data.entries.every(item => item.purchaseId !== id), "Outra empresa não visualiza lançamento");
  const forbiddenDelete = await request(`/finance/entries/${linked[0].id}`, { token: tokenA, method: "DELETE" });
  assert(forbiddenDelete.status === 409, "Exclusão manual da conta vinculada é bloqueada");
  const edited = await request(`/purchases/${id}`, { token: tokenA, method: "PUT", body: {
    supplierId: supplier.data.supplier.id, reference: "ROM-EDITADO-001", dueDate: "2026-12-15", installmentCount: 2,
    items: [{ productId: product.data.product.id, quantity: 4, unitCost: 15 }]
  } });
  assert(edited.status === 200 && edited.data.purchase.total === 60, "Romaneio pendente editado");
  const editedLedger = await request("/finance/entries", { token: tokenA });
  const editedEntries = editedLedger.data.entries.filter(entry => entry.purchaseId === id);
  assert(editedEntries.length === 2 && editedEntries.reduce((sum, entry) => sum + entry.amountCents, 0) === 6000 &&
    editedEntries.every(entry => entry.status === "OPEN") &&
    editedEntries[0].description.includes("ROM-EDITADO-001"),
    "Editar romaneio atualiza parcelas financeiras sem duplicar valores");
  const otherCompanyEdit = await request(`/purchases/${id}`, { token: tokenB, method: "PUT", body: {
    supplierId: supplier.data.supplier.id, reference: "INVASAO", dueDate: "2026-12-15", installmentCount: 1,
    items: [{ productId: product.data.product.id, quantity: 1, unitCost: 20 }]
  } });
  assert(otherCompanyEdit.status === 404, "Outra empresa não edita romaneio");
  const receiving = await request(`/purchases/${id}/receive`, { token: tokenA, method: "POST" });
  assert(receiving.status === 200, "Entrada de estoque registrada");
  const duplicate = await request(`/purchases/${id}/receive`, { token: tokenA, method: "POST" });
  assert(duplicate.status === 409, "Recebimento duplicado bloqueado");
  const after = await request("/finance/entries", { token: tokenA });
  assert(after.data.entries.filter(item => item.purchaseId === id).length === 2, "Recebimento não duplica o financeiro");
  const editReceived = await request(`/purchases/${id}`, { token: tokenA, method: "PUT", body: {
    supplierId: supplier.data.supplier.id, reference: "TENTATIVA", dueDate: "2026-12-15", installmentCount: 1,
    items: [{ productId: product.data.product.id, quantity: 1, unitCost: 20 }]
  } });
  assert(editReceived.status === 409, "Romaneio recebido não permite edição");
  const paid = await request(`/finance/entries/${editedEntries[0].id}/settle`, { token: tokenA, method: "PATCH" });
  assert(paid.status === 200 && paid.data.entry.status === "SETTLED", "Conta pode ser liquidada no Financeiro");
  const parcelled = await request("/purchases", { token: tokenA, method: "POST", body: {
    supplierId: supplier.data.supplier.id, reference: "ROM-PARCELADO", dueDate: "2026-12-10", installmentCount: 3,
    items: [{ productId: product.data.product.id, quantity: 4, unitCost: 12.5 }]
  } });
  assert(parcelled.status === 201, "Romaneio parcelado criado");
  const installmentEntries = (await request("/finance/entries", { token: tokenA })).data.entries
    .filter(entry => entry.purchaseId === parcelled.data.purchase.id);
  assert(installmentEntries.length === 3 && installmentEntries.reduce((sum,e) => sum + e.amountCents,0) === 5000,
    "Parcelas totalizam o romaneio sem perder centavos");
  const account = await request("/finance-ops/accounts", { token: tokenA, method: "POST", body: {
    name: "Conta de teste", bankName: "Banco fictício", accountType: "CHECKING", lastFour: "1234"
  } });
  assert(account.status === 201, "Conta bancária de teste criada");
  const foreignAccounts = await request("/finance-ops/accounts", { token: tokenB });
  assert(foreignAccounts.status === 200 && foreignAccounts.data.accounts.length === 0, "Contas bancárias isoladas");
  const idBank = account.data.account.id;
  const extractPayload = { bankAccountId: idBank, transactions: [
    { date: "2026-12-10", description: "Pagamento fornecedor", amount: -16.67, externalId: "OFX-TESTE-001" }
  ] };
  const imported = await request("/finance-ops/transactions/import", { token: tokenA, method: "POST", body: extractPayload });
  assert(imported.status === 201 && imported.data.added === 1, "Movimentação bancária importada");
  const repeated = await request("/finance-ops/transactions/import", { token: tokenA, method: "POST", body: extractPayload });
  assert(repeated.status === 201 && repeated.data.added === 0 && repeated.data.duplicates === 1, "Reimportação ignora duplicata");
  const statement = await request("/finance-ops/transactions", { token: tokenA });
  const movementId = statement.data.transactions[0].id;
  const suggestions = await request(`/finance-ops/transactions/${movementId}/suggestions`, { token: tokenA });
  assert(suggestions.status === 200 && suggestions.data.suggestions.some(e => e.purchaseId === undefined || e.id === installmentEntries[0].id),
    "Sugestão de conciliação encontra valor correspondente");
  const matched = await request(`/finance-ops/transactions/${movementId}/reconcile`, { token: tokenA, method: "POST",
    body: { entryId: installmentEntries.find(e => e.amountCents === 1667).id } });
  assert(matched.status === 200, "Conciliação manual liquida parcela");
  const repeatMatch = await request(`/finance-ops/transactions/${movementId}/reconcile`, { token: tokenA, method: "POST",
    body: { entryId: installmentEntries[1].id } });
  assert(repeatMatch.status === 409, "Conciliação duplicada bloqueada");
  const recurrence = await request("/finance-ops/recurrences", { token: tokenA, method: "POST", body: {
    type: "PAYABLE", description: "Aluguel", category: "Despesas fixas", amount: 150,
    nextDueDate: "2026-12-05"
  } });
  assert(recurrence.status === 201, "Recorrência cadastrada");
  const generated = await request("/finance-ops/recurrences/generate", { token: tokenA, method: "POST" });
  assert(generated.status === 200 && generated.data.generated > 0, "Vencimentos gerados");
  const generatedAgain = await request("/finance-ops/recurrences/generate", { token: tokenA, method: "POST" });
  assert(generatedAgain.status === 200 && generatedAgain.data.generated === 0, "Geração não duplica vencimentos");
  const audit = await request("/finance-ops/audit", { token: tokenA });
  assert(audit.status === 200 && audit.data.logs.some(l => l.action === "RECONCILE"), "Auditoria da conciliação registrada");

  const unmatchedImport = await request("/finance-ops/transactions/import", { token: tokenA, method: "POST", body: {
    bankAccountId: idBank, transactions: [{ date: "2026-12-11", description: "Tarifa teste", amount: -3.25, externalId: "FEE-TEST-001" }]
  } });
  assert(unmatchedImport.status === 201 && unmatchedImport.data.added === 1, "Tarifa bancária importada");
  const allMovements = await request("/finance-ops/transactions", { token: tokenA });
  const feeMovement = allMovements.data.transactions.find(m => m.externalId === "FEE-TEST-001");
  const classified = await request(`/finance-ops/transactions/${feeMovement.id}/classify`, {
    token: tokenA, method: "POST", body: { category: "Tarifas bancárias" }
  });
  assert(classified.status === 201 && classified.data.entry.amountCents === 325, "Tarifa classificada como despesa liquidada");
  const cardRule = await request("/finance-ops/card-fees", { token: tokenA, method: "PUT", body: {
    paymentMethod: "DEBIT", providerName: "Maquininha fictícia", feePercent: 1.75, settlementDays: 1
  } });
  assert(cardRule.status === 200 && cardRule.data.rule.feeBps === 175, "Taxa de cartão salva por empresa");
  const secondMachine = await request("/finance-ops/card-fees", { token: tokenA, method: "PUT", body: {
    paymentMethod: "DEBIT", providerName: "Maquininha alternativa", feePercent: 0.9, settlementDays: 2, isDefault: false
  } });
  assert(secondMachine.status === 200, "Segunda maquininha na mesma modalidade cadastrada");
  const pixTerminal = await request("/finance-ops/card-fees", { token: tokenA, method: "PUT", body: {
    paymentMethod: "PIX", providerName: "Pix maquininha", feePercent: 0, settlementDays: 0, isDefault: true
  } });
  assert(pixTerminal.status === 200 && pixTerminal.data.rule.paymentMethod === "PIX", "Pix tem maquininha própria");
  const terminalList = await request("/finance-ops/card-fees", { token: tokenA });
  assert(terminalList.data.rules.filter(r => r.paymentMethod === "DEBIT").length === 2 &&
    terminalList.data.rules.find(r => r.providerName === "Maquininha fictícia")?.isDefault === true,
    "Regras para várias maquininhas coexistem sem substituir a padrão");
  const newDefault = await request(`/finance-ops/card-fees/${secondMachine.data.rule.id}/default`, {
    token: tokenA, method: "PATCH"
  });
  assert(newDefault.status === 200, "Alternativa pode tornar-se padrão");
  const afterDefault = await request("/finance-ops/card-fees", { token: tokenA });
  assert(afterDefault.data.rules.find(r => r.id === secondMachine.data.rule.id)?.isDefault === true &&
    afterDefault.data.rules.find(r => r.id === cardRule.data.rule.id)?.isDefault === false,
    "Somente uma maquininha padrão por modalidade");
  const alternateDisabled = await request(`/finance-ops/card-fees/${secondMachine.data.rule.id}/status`, {
    token: tokenA, method: "PATCH"
  });
  assert(alternateDisabled.status === 200, "Maquininha pode ser desativada");
  const afterDisable = await request("/finance-ops/card-fees", { token: tokenA });
  assert(afterDisable.data.rules.find(r => r.id === cardRule.data.rule.id)?.isDefault === true &&
    afterDisable.data.rules.find(r => r.id === secondMachine.data.rule.id)?.active === false,
    "Ao desativar padrão, alternativa ativa assume");
  const forbiddenChange = await request(`/finance-ops/card-fees/${cardRule.data.rule.id}/default`, {
    token: tokenB, method: "PATCH"
  });
  assert(forbiddenChange.status === 404, "Outra empresa não altera maquininha");
  const disableEstimates = await request("/finance-ops/card-fees/settings", {
    token: tokenA, method: "PATCH", body: { enabled: false }
  });
  assert(disableEstimates.status === 200 && disableEstimates.data.estimatesEnabled === false,
    "Empresa pode desligar cálculo de taxas");
  const disabledForecast = await request("/finance-ops/card-forecast?month=2026-12", { token: tokenA });
  assert(disabledForecast.status === 200 && disabledForecast.data.estimatesEnabled === false &&
    disabledForecast.data.forecast.length === 0, "Previsão realmente desativada");
  const otherFeeSettings = await request("/finance-ops/card-fees", { token: tokenB });
  assert(otherFeeSettings.data.estimatesEnabled === true, "Desativação de estimativas não afeta outra empresa");
  const enableEstimates = await request("/finance-ops/card-fees/settings", {
    token: tokenA, method: "PATCH", body: { enabled: true }
  });
  assert(enableEstimates.status === 200, "Reativação de estimativas funciona");
  const jointMachine = await request("/finance-ops/card-machines", {
    token: tokenA, method: "PUT", body: {
      providerName: "Maquininha três funções", makeDefault: false,
      modalities: [
        { paymentMethod: "CREDIT", feePercent: 2.6, settlementDays: 30 },
        { paymentMethod: "DEBIT", feePercent: 1.25, settlementDays: 1 },
        { paymentMethod: "PIX", feePercent: 0, settlementDays: 0 }
      ]
    }
  });
  assert(jointMachine.status === 200 && jointMachine.data.rules.length === 3,
    "Cadastro único com crédito, débito e Pix");
  const jointList = await request("/finance-ops/card-fees", { token: tokenA });
  assert(jointList.data.rules.filter(rule => rule.providerName === "Maquininha três funções").length === 3 &&
    jointList.data.rules.filter(rule => rule.paymentMethod === "DEBIT" && rule.isDefault).length === 1,
    "Uma maquininha é agrupada sem substituir padrão de outra");
  const changedMachine = await request("/finance-ops/card-machines", {
    token: tokenA, method: "PUT", body: {
      providerName: "Maquininha três funções", replaceModalities: true, makeDefault: false,
      modalities: [
        { paymentMethod: "CREDIT", feePercent: 2.1, settlementDays: 15 },
        { paymentMethod: "PIX", feePercent: 0.5, settlementDays: 0 }
      ]
    }
  });
  assert(changedMachine.status === 200 && changedMachine.data.rules.length === 2,
    "Edição aceita apenas modalidades selecionadas");
  const afterMachineEdit = await request("/finance-ops/card-fees", { token: tokenA });
  const editedRates = afterMachineEdit.data.rules.filter(rule => rule.providerName === "Maquininha três funções");
  assert(editedRates.length === 3 &&
    editedRates.find(rule => rule.paymentMethod === "CREDIT")?.feeBps === 210 &&
    editedRates.find(rule => rule.paymentMethod === "CREDIT")?.settlementDays === 15 &&
    editedRates.find(rule => rule.paymentMethod === "PIX")?.feeBps === 50 &&
    editedRates.find(rule => rule.paymentMethod === "DEBIT")?.active === false,
    "Edição atualiza as taxas e desativa a modalidade desmarcada sem excluir histórico");
  assert(afterMachineEdit.data.rules.filter(rule => rule.paymentMethod === "DEBIT" && rule.active && rule.isDefault).length === 1,
    "Desativar modalidade não deixa duas maquininhas padrão");
  const reenableMachine = await request("/finance-ops/card-machines", {
    token: tokenA, method: "PUT", body: {
      providerName: "Maquininha três funções", replaceModalities: true,
      modalities: [
        { paymentMethod: "CREDIT", feePercent: 2.1, settlementDays: 15 },
        { paymentMethod: "DEBIT", feePercent: 1.15, settlementDays: 1 },
        { paymentMethod: "PIX", feePercent: 0.5, settlementDays: 0 }
      ]
    }
  });
  assert(reenableMachine.status === 200, "Edição pode reativar modalidade");
  const afterReenable = await request("/finance-ops/card-fees", { token: tokenA });
  assert(afterReenable.data.rules.find(rule =>
    rule.providerName === "Maquininha três funções" && rule.paymentMethod === "DEBIT")?.active === true,
    "Reativação de modalidade persiste");
  const badJoint = await request("/finance-ops/card-machines", {
    token: tokenA, method: "PUT", body: {
      providerName: "Inválida", modalities: [
        { paymentMethod: "CREDIT", feePercent: 1, settlementDays: 1 },
        { paymentMethod: "CREDIT", feePercent: 2, settlementDays: 1 }
      ]
    }
  });
  assert(badJoint.status === 400, "Não permite modalidade duplicada na mesma maquininha");
  const foreignJoint = await request("/finance-ops/card-fees", { token: tokenB });
  assert(foreignJoint.data.rules.length === 0, "Maquininhas agrupadas isoladas entre empresas");
  const otherRules = await request("/finance-ops/card-fees", { token: tokenB });
  assert(otherRules.status === 200 && otherRules.data.rules.length === 0, "Configuração de cartão não vaza entre empresas");
  const forecast = await request("/finance-ops/card-forecast?month=2026-12", { token: tokenA });
  assert(forecast.status === 200 && Array.isArray(forecast.data.forecast), "Previsão de recebíveis disponível");
  const profile = await request("/auth/me", { token: tokenA });
  const tenantId = profile.data.market.id;
  const seed = new Database(dbPath);
  seed.prepare('INSERT INTO "PaymentSetting" ("id","marketId","type","isEnabled","createdAt","updatedAt") VALUES (?,?,?,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)')
    .run("payment-pix-test", tenantId, "PIX");
  seed.prepare('INSERT INTO "PaymentSetting" ("id","marketId","type","isEnabled","createdAt","updatedAt") VALUES (?,?,?,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)')
    .run("payment-debit-test", tenantId, "DEBIT");
  seed.close();
  const cashSession = await request("/cash-sessions/open", { token: tokenA, method: "POST", body: {
    registerKey: "PIX-TEST", openingAmount: 0
  } });
  assert(cashSession.status === 201, "Caixa de teste aberto");
  const registeredCustomer = await request("/management/customers", {
    token: tokenA, method: "POST", body: {
      name: "Ana Compradora", phone: "11999991111",
      email: "ana@example.test", document: "123.456.789-09"
    }
  });
  assert(registeredCustomer.status === 201, "Cliente pode ser cadastrado na área administrativa");
  const customerId = registeredCustomer.data.customer.id;
  const foreignCustomerSale = await request("/sales", {
    token: tokenB, method: "POST", body: {
      paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
      idempotencyKey: "customer-from-another-tenant",
      customerId, items: [{ productId: product.data.product.id, quantity: 1 }]
    }
  });
  assert(foreignCustomerSale.status === 404, "Outra empresa não pode vincular cliente alheio");
  const wrongRecipient = await request("/sales", {
    token: tokenA, method: "POST", body: {
      paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
      idempotencyKey: "customer-wrong-tax-id", customerId,
      fiscalDocumentType: "NFE", recipientTaxId: "12345678000190",
      items: [{ productId: product.data.product.id, quantity: 1 }]
    }
  });
  assert(wrongRecipient.status === 400, "Documento fiscal divergente do cliente selecionado é bloqueado");
  const cashbackBefore = await request("/management/cashback", { token: tokenA });
  assert(cashbackBefore.status === 200 && cashbackBefore.data.enabled === false, "Cashback padrão desativado");
  const invalidCashback = await request("/management/cashback", { token: tokenA, method: "PUT", body: { enabled: true, percent: 120, maxRedemptionPercent: 100 } });
  assert(invalidCashback.status === 400, "Rejeita percentual acima de 100");
  const setCashback = await request("/management/cashback", { token: tokenA, method: "PUT", body: { enabled: true, percent: 5, maxRedemptionPercent: 100 } });
  assert(setCashback.status === 200 && setCashback.data.percent === 5, "Loja configura cashback de cinco por cento");
  const linkedCustomerSale = await request("/sales", {
    token: tokenA, method: "POST", body: {
      paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
      idempotencyKey: "customer-linked-checkout", customerId,
      customerName: "Nome falsificado pelo navegador",
      items: [{ productId: product.data.product.id, quantity: 1 }]
    }
  });
  assert(linkedCustomerSale.status === 201 &&
    linkedCustomerSale.data.sale.customerId === customerId &&
    linkedCustomerSale.data.sale.customerName === "Ana Compradora",
    "Venda utiliza ID e nome do cadastro do cliente, ignorando nome falso enviado");
  const blockedDeleteLoyalCustomer = await request(`/management/customers/${customerId}`, { token: tokenA, method: "DELETE" });
  assert(blockedDeleteLoyalCustomer.status === 409, "Cliente com histórico de cashback não é excluído");
  const balanceAfterEarn = await request(`/management/customers/${customerId}/cashback`, { token: tokenA });
  assert(balanceAfterEarn.status === 200 && balanceAfterEarn.data.availableCents === 100, "Venda de 20 reais gera um real com cashback de cinco por cento");
  const balanceForeignTenant = await request(`/management/customers/${customerId}/cashback`, { token: tokenB });
  assert(balanceForeignTenant.status === 404, "Saldo não pode ser consultado por outra empresa");
  const previousCustomerSale = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "customer-linked-checkout", customerId,
    customerName: "Nome falsificado pelo navegador",
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(previousCustomerSale.status === 200 &&
    previousCustomerSale.data.sale.id === linkedCustomerSale.data.sale.id,
    "Reenvio de venda com cliente continua idempotente");
  const cashbackAfterRetry = await request(`/management/customers/${customerId}/cashback`, { token: tokenA });
  assert(cashbackAfterRetry.status === 200 && cashbackAfterRetry.data.availableCents === 100, "Reenvio idempotente não duplica créditos");
  const invalidLimit = await request("/management/cashback", {
    token: tokenA, method: "PUT",
    body: { enabled: true, percent: 5, maxRedemptionPercent: 101 }
  });
  assert(invalidLimit.status === 400, "Empresa não pode configurar limite acima de 100%");
  const thirtyThreeLimit = await request("/management/cashback", {
    token: tokenA, method: "PUT",
    body: { enabled: true, percent: 5, maxRedemptionPercent: 33 }
  });
  assert(thirtyThreeLimit.status === 200 && thirtyThreeLimit.data.maxRedemptionPercent === 33,
    "Empresa configura teto de 33 por cento DO VALOR DA COMPRA");
  // Uma compra de R$ 20 permite até R$ 6,60 pelo percentual. O cliente
  // possui R$ 1,00 de saldo; por isso é válido gastar R$ 0,34, acima de 33% do saldo.
  const purchaseBasedLimit = await request("/sales", {
    token: tokenA, method: "POST",
    body: { paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
      idempotencyKey: "cashback-limit-purchase-33pct", customerId, cashbackUsedCents: 34,
      items: [{ productId: product.data.product.id, quantity: 1 }] }
  });
  assert(purchaseBasedLimit.status === 201 && purchaseBasedLimit.data.sale.total === 19.66,
    "Percentual limita valor da compra, não percentual de créditos acumulados");
  const undoPurchaseBased = await request(`/sales/${purchaseBasedLimit.data.sale.id}/cancel`, {
    token: tokenA, method: "PATCH", body: { reason: "Homologação do limite sobre o valor da compra" }
  });
  assert(undoPurchaseBased.status === 200, "Cancelar teste devolve cashback consumido");
  const veryLowLimit = await request("/management/cashback", {
    token: tokenA, method: "PUT",
    body: { enabled: true, percent: 5, maxRedemptionPercent: 1 }
  });
  assert(veryLowLimit.status === 200, "Empresa configura limite inferior a valor disponível");
  const overConfiguredLimit = await request("/sales", {
    token: tokenA, method: "POST",
    body: { paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
      idempotencyKey: "cashback-limit-bypass-test", customerId, cashbackUsedCents: 34,
      items: [{ productId: product.data.product.id, quantity: 1 }] }
  });
  assert(overConfiguredLimit.status === 409,
    "Servidor bloqueia R$ 0,34 para compra R$ 20 com teto de 1% (R$ 0,20)");
  const restoreLimit = await request("/management/cashback", {
    token: tokenA, method: "PUT",
    body: { enabled: true, percent: 5, maxRedemptionPercent: 100 }
  });
  assert(restoreLimit.status === 200, "Limite pode retornar a 100 por cento");
  const redeemCashback = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "cashback-redeem-sixty-cents", customerId, cashbackUsedCents: 60,
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(redeemCashback.status === 201 && redeemCashback.data.sale.cashbackUsedCents === 60 &&
    redeemCashback.data.sale.total === 19.4 && redeemCashback.data.sale.discount === 0.6,
    "Resgate de 60 centavos reduz corretamente o valor cobrado como desconto");
  const spentBalance = await request(`/management/customers/${customerId}/cashback`, { token: tokenA });
  assert(spentBalance.data.availableCents === 137,
    "Saldo reflete 60 centavos consumidos e 97 centavos ganhos na nova compra");
  const spendAgain = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "cashback-redeem-sixty-cents", customerId, cashbackUsedCents: 60,
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(spendAgain.status === 200 && spendAgain.data.sale.id === redeemCashback.data.sale.id,
    "Idempotência impede resgates duplicados");
  const blockedSourceCancel = await request(`/sales/${linkedCustomerSale.data.sale.id}/cancel`, {
    token: tokenA, method: "PATCH", body: { reason: "Tentativa com crédito consumido" }
  });
  assert(blockedSourceCancel.status === 409, "Venda origem não pode ser cancelada com créditos em uso");
  const cancelRedeem = await request(`/sales/${redeemCashback.data.sale.id}/cancel`, {
    token: tokenA, method: "PATCH", body: { reason: "Estorno de venda paga com cashback" }
  });
  assert(cancelRedeem.status === 200, "Venda com resgate pode ser cancelada");
  const returnedBalance = await request(`/management/customers/${customerId}/cashback`, { token: tokenA });
  assert(returnedBalance.data.availableCents === 100,
    "Estorno devolve cashback usado e remove crédito da própria venda");
  const overdrawnCashback = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "cashback-overdraft-test", customerId, cashbackUsedCents: 999,
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(overdrawnCashback.status === 409, "Não pode gastar além do saldo disponível");
  const wholeCheckoutCashback = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "cashback-whole-purchase-test", customerId, cashbackUsedCents: 2000,
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(wholeCheckoutCashback.status === 400, "Resgate total sem meio de pagamento restante é bloqueado");
  const cancelCashback = await request(`/sales/${linkedCustomerSale.data.sale.id}/cancel`, { token: tokenA, method: "PATCH", body: { reason: "Teste de estorno de cashback" } });
  assert(cancelCashback.status === 200, "Cancelamento de venda com cashback");
  const cashbackAfterCancel = await request(`/management/customers/${customerId}/cashback`, { token: tokenA });
  assert(cashbackAfterCancel.status === 200 && cashbackAfterCancel.data.availableCents === 0, "Crédito é estornado no cancelamento");
  const invalidExpiry = await request("/management/cashback", {
    token: tokenA, method: "PUT",
    body: { enabled: true, percent: 5, maxRedemptionPercent: 100, expirationDays: 0 }
  });
  assert(invalidExpiry.status === 400, "Não aceita prazo de validade igual a zero");
  const expirationPolicy = await request("/management/cashback", {
    token: tokenA, method: "PUT",
    body: { enabled: true, percent: 5, maxRedemptionPercent: 100, expirationDays: 30 }
  });
  assert(expirationPolicy.status === 200 && expirationPolicy.data.expirationDays === 30,
    "Proprietário configura validade opcional de trinta dias");
  const saleBeforeExpiry = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "cashback-credit-with-expiration", customerId,
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(saleBeforeExpiry.status === 201, "Venda de teste emite cashback com validade");
  const inspectDb = new Database(dbPath);
  const creditWithExpiry = inspectDb.prepare('SELECT "expiresAt","amountCents" FROM "CashbackCredit" WHERE "saleId"=?')
    .get(saleBeforeExpiry.data.sale.id);
  assert(creditWithExpiry?.expiresAt && new Date(creditWithExpiry.expiresAt).getTime() > Date.now(),
    "Crédito guarda data futura de expiração individual");
  const beforeExpiryBalance = await request(`/management/customers/${customerId}/cashback`, { token: tokenA });
  assert(beforeExpiryBalance.data.availableCents === 100 && beforeExpiryBalance.data.nextExpirationAt,
    "Saldo considera crédito não vencido e mostra o próximo vencimento");
  const noExpiryPolicy = await request("/management/cashback", { token: tokenA, method: "PUT",
    body: { enabled: true, percent: 5, maxRedemptionPercent: 100, expirationDays: null }
  });
  assert(noExpiryPolicy.status === 200 && noExpiryPolicy.data.expirationDays === null,
    "Desligar validade não altera créditos existentes");
  const afterPolicyChange = inspectDb.prepare('SELECT "expiresAt" FROM "CashbackCredit" WHERE "saleId"=?')
    .get(saleBeforeExpiry.data.sale.id);
  assert(afterPolicyChange?.expiresAt === creditWithExpiry.expiresAt,
    "Prazo fica congelado quando crédito foi criado");
  inspectDb.prepare('UPDATE "CashbackCredit" SET "expiresAt"=? WHERE "saleId"=?')
    .run("2020-01-01T00:00:00.000Z", saleBeforeExpiry.data.sale.id);
  inspectDb.close();
  const expiredBalance = await request(`/management/customers/${customerId}/cashback`, { token: tokenA });
  assert(expiredBalance.data.availableCents === 0 && expiredBalance.data.expiredCents === 100,
    "Cashback vencido sai do disponível e permanece no histórico");
  const spendExpired = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "cashback-expired-redeem-rejected", customerId, cashbackUsedCents: 20,
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(spendExpired.status === 409, "Servidor impede usar cashback vencido");
  const cashbackOff = await request("/management/cashback", { token: tokenA, method: "PUT", body: { enabled: false, percent: 5, maxRedemptionPercent: 100 } });
  assert(cashbackOff.status === 200 && cashbackOff.data.enabled === false, "Loja pode desativar novos créditos");
  const invalidFiscalSale = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "fiscal-without-recipient",
    fiscalDocumentType: "NFE", items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(invalidFiscalSale.status === 400, "NF-e exige nome e CPF/CNPJ antes de finalizar a venda");
  const invalidDoc = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "fiscal-invalid-model", fiscalDocumentType: "INVALID",
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(invalidDoc.status === 400, "Rejeita modelo de documento desconhecido");
  const fiscalSale = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "sale-nfce-intent-test", fiscalDocumentType: "NFCE",
    recipientTaxId: "12345678909",
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(fiscalSale.status === 201 && fiscalSale.data.sale.fiscalDocumentType === "NFCE" &&
    fiscalSale.data.sale.fiscalStatus === "AWAITING_INTEGRATION" &&
    fiscalSale.data.sale.recipientTaxId === "12345678909",
    "Escolha de cupom fiscal registrada sem transmitir documento");
  const fiscalRepeat = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "sale-nfce-intent-test", fiscalDocumentType: "NFCE",
    recipientTaxId: "12345678909",
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(fiscalRepeat.status === 200 && fiscalRepeat.data.sale.id === fiscalSale.data.sale.id,
    "Nova opção fiscal mantém idempotência da venda");
  const nfceChangedChoice = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "sale-nfce-intent-test", fiscalDocumentType: "NFE",
    customerName: "Teste", recipientTaxId: "12345678909",
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(nfceChangedChoice.status === 409, "Não reutiliza chave com outro documento fiscal");
  const manualTerminalSale = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "DEBIT", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "sale-terminal-manual-test",
    terminalRuleId: cardRule.data.rule.id, manualPaymentConfirmed: true,
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(manualTerminalSale.status === 201 &&
    manualTerminalSale.data.sale.terminalRuleId === cardRule.data.rule.id &&
    manualTerminalSale.data.sale.paymentConfirmationMode === "TERMINAL_CONFIRMED_BY_OPERATOR",
    "Venda registra a maquininha e a confirmação MANUAL, nunca aprovação automática TEF");
  const invalidOtherTerminal = await request("/sales", { token: tokenB, method: "POST", body: {
    paymentMethod: "DEBIT", cashSessionId: cashSession.data.session.id,
    terminalRuleId: cardRule.data.rule.id, idempotencyKey: "invalid-cross-tenant-terminal",
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(invalidOtherTerminal.status === 404,
    "Maquininha pertencente a outra empresa não pode ser usada");
  const fiscalAfterPayment = await request(`/sales/${manualTerminalSale.data.sale.id}/fiscal-choice`, {
    token: tokenA, method: "PATCH", body: {
      fiscalDocumentType: "NFCE", recipientTaxId: "11222333000181"
    }
  });
  assert(fiscalAfterPayment.status === 200 &&
    fiscalAfterPayment.data.sale.fiscalDocumentType === "NFCE" &&
    fiscalAfterPayment.data.sale.fiscalStatus === "AWAITING_INTEGRATION" &&
    fiscalAfterPayment.data.sale.recipientTaxId === "11222333000181",
    "Cupom fiscal com CNPJ informado só após venda, sem transmissão");

  const fiscalDocuments = await request("/fiscal/documents", { token: tokenA });
  const trackedDocument = fiscalDocuments.data.documents.find(doc => doc.saleId === manualTerminalSale.data.sale.id);
  assert(fiscalDocuments.status === 200 && trackedDocument?.model === "NFCE" &&
    trackedDocument?.status === "PREPARING" && /^pdv[a-zA-Z0-9]+$/.test(trackedDocument.reference),
    "Escolha fiscal gera referência persistente, sem emitir documento");
  const docOtherTenant = await request(`/fiscal/documents/${manualTerminalSale.data.sale.id}`, { token: tokenB });
  assert(docOtherTenant.status === 404, "Documento fiscal isolado por empresa");
  const wrongFiscalId = await request(`/sales/${manualTerminalSale.data.sale.id}/fiscal-choice`, {
    token: tokenB, method: "PATCH", body: { fiscalDocumentType: "NFCE" }
  });
  assert(wrongFiscalId.status === 404, "Outra empresa não modifica documento da venda");
  const fiscalAfterNfe = await request(`/sales/${manualTerminalSale.data.sale.id}/fiscal-choice`, {
    token: tokenA, method: "PATCH", body: {
      fiscalDocumentType: "NFE", recipientTaxId: "11222333000181", customerName: "Empresa exemplo"
    }
  });
  assert(fiscalAfterNfe.status === 200 && fiscalAfterNfe.data.sale.fiscalDocumentType === "NFE",
    "Escolha pós-venda de nota fiscal modelo 55 aceita CNPJ e razão social");

  const nfeDocument = await request(`/fiscal/documents/${manualTerminalSale.data.sale.id}`, { token: tokenA });
  assert(nfeDocument.status === 200 && nfeDocument.data.document.model === "NFE" &&
    nfeDocument.data.document.reference === trackedDocument.reference,
    "Trocar tipo de documento ainda não emitido mantém referência idempotente");
  const noIssueSale = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id,
    idempotencyKey: "fiscal-then-sale-cancel",
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(noIssueSale.status === 201, "Venda de teste para cancelamento fiscal sem transmissão");
  const setNoIssueFiscal = await request(`/sales/${noIssueSale.data.sale.id}/fiscal-choice`, {
    token: tokenA, method: "PATCH", body: { fiscalDocumentType: "NFCE" }
  });
  assert(setNoIssueFiscal.status === 200, "Documento fiscal de teste registrado");
  const undoNoIssueSale = await request(`/sales/${noIssueSale.data.sale.id}/cancel`, {
    token: tokenA, method: "PATCH", body: { reason: "Venda desfeita durante teste interno" }
  });
  assert(undoNoIssueSale.status === 200, "Venda sem emissão fiscal pode ser cancelada");
  const cancelledFiscalDoc = await request(`/fiscal/documents/${noIssueSale.data.sale.id}`, {
    token: tokenA
  });
  assert(cancelledFiscalDoc.status === 200 && cancelledFiscalDoc.data.document.status === "CANCELLED_UNSENT",
    "Cancelamento da venda retira documento não emitido da fila");
  const sale = await request("/sales", { token: tokenA, method: "POST", body: {
    paymentMethod: "PIX", cashSessionId: cashSession.data.session.id, idempotencyKey: "sale-pix-finance-test",
    items: [{ productId: product.data.product.id, quantity: 1 }]
  } });
  assert(sale.status === 201 && sale.data.sale.fiscalDocumentType === "NONE" &&
    sale.data.sale.fiscalStatus === "NOT_REQUESTED", "Venda sem documento permanece não fiscal");
  assert(sale.status === 201 && sale.data.sale.total === 20 && sale.data.sale.items[0].costAtSale > 0,
    "Venda Pix guarda custo histórico para DRE");
  const preview = await request(`/fiscal/sales/${sale.data.sale.id}/preview`, { token: tokenA });
  assert(preview.status === 200 && preview.data.documentType === "NON_FISCAL_PREVIEW" &&
    preview.data.fiscalEmissionEnabled === false && preview.data.receiptWidth === 58 &&
    preview.data.sale.total === 20, "Prévia não fiscal usa dados da venda sem emitir nota");
  const simulation = await request("/fiscal/nfe/simulate", { token: tokenA, method: "POST", body: {
    saleId: sale.data.sale.id,
    recipient: {
      name: "Consumidor de teste", taxId: "12345678909", street: "Rua Teste", number: "10",
      district: "Centro", city: "São Paulo", state: "SP", postalCode: "01001000", cityIbgeCode: "3550308"
    }
  } });
  assert(simulation.status === 200 && simulation.data.documentType === "NFE_55_DRAFT" &&
    simulation.data.mode === "LOCAL_MOCK" && simulation.data.canTransmit === false,
    "Simulação NF-e nunca transmite nem se apresenta como nota fiscal");
  const foreignSimulation = await request("/fiscal/nfe/simulate", { token: tokenB, method: "POST", body: {
    saleId: sale.data.sale.id, recipient: { name: "Teste", taxId: "12345678909" }
  } });
  assert(foreignSimulation.status === 404, "Não simula venda de outra empresa");
  const previewOtherTenant = await request(`/fiscal/sales/${sale.data.sale.id}/preview`, { token: tokenB });
  assert(previewOtherTenant.status === 404, "Não expõe comprovantes entre empresas");

  const pixBank = await request("/finance-ops/transactions/import", { token: tokenA, method: "POST", body: {
    bankAccountId: idBank, transactions: [{ date: new Date().toISOString().slice(0,10), description: "Pix recebido", amount: 20, externalId: "PIX-EXTRATO-001" }]
  } });
  assert(pixBank.status === 201 && pixBank.data.added === 1, "Crédito Pix importado");
  const pixMovements = await request("/finance-ops/transactions", { token: tokenA });
  const pixId = pixMovements.data.transactions.find(m => m.externalId === "PIX-EXTRATO-001").id;
  const pixSuggestions = await request(`/finance-ops/transactions/${pixId}/sale-suggestions`, { token: tokenA });
  assert(pixSuggestions.status === 200 && pixSuggestions.data.suggestions.some(v => v.id === sale.data.sale.id),
    "Sistema sugere venda Pix para a entrada bancária");
  const pixMatched = await request(`/finance-ops/transactions/${pixId}/reconcile-sale`, { token: tokenA, method: "POST", body: {
    saleId: sale.data.sale.id
  } });
  assert(pixMatched.status === 200, "Venda Pix conciliada");
  const duplicatePix = await request(`/finance-ops/transactions/${pixId}/reconcile-sale`, { token: tokenA, method: "POST", body: {
    saleId: sale.data.sale.id
  } });
  assert(duplicatePix.status === 409, "Recebimento Pix não pode ser conciliado duas vezes");
  const report = await request(`/finance/reports?month=${new Date().toISOString().slice(0,7)}`, { token: tokenA });
  assert(report.status === 200 && report.data.dre.salesRevenue >= 20 && report.data.dre.cmv > 0,
    "DRE contabiliza venda e CMV sem nova receita bancária");
  console.log("Integração romaneio/financeiro aprovada.");
} catch (error) {
  console.error(error);
  console.error(serverLogs);
  process.exitCode = 1;
} finally {
  server.kill();
  if (server.exitCode === null && server.signalCode === null) {
    await new Promise(resolve => server.once("exit", resolve));
  }
  rmSync(temp, { recursive: true, force: true });
}

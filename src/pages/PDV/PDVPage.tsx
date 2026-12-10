import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowDownCircle,
  ArrowLeft,
  ArrowUpCircle,
  Briefcase,
  Lock,
  Eye,
  Printer,
  Search,
  Star,
  ShoppingCart,
  Store,
  Trash2,
} from "lucide-react";
import type { AppPage } from "../../components/Sidebar/Sidebar";
import { listProductsRequest, setPdvProductFavoriteRequest, type Product } from "../../services/productsService";
import { createSaleRequest, setSaleFiscalChoiceRequest, type Sale } from "../../services/salesService";
import { bankingService, type TerminalRate } from "../../services/bankingService";
import { meRequest, type MeResponse } from "../../services/authService";
import {
  createCashMovementRequest,
  type CashMovementType,
} from "../../services/cashMovementsService";
import {
  getCurrentCashSession,
  listOpenCashSessions,
  listCashSessionHistory,
  openCashSession,
  type CashSession,
} from "../../services/cashSessionsService";
import {
  managementService,
  type PaymentSetting,
  type Customer,
} from "../../services/managementService";
import CashClosingFlow, {
  CashClosingDetailsModal,
} from "./CashClosingFlow";
import "./PDVPage.css";

type Props = { onLogout: () => void; onNavigate: (page: AppPage) => void };
type CartItem = { product: Product; quantity: number };
type MovementModal = { type: CashMovementType } | null;
const brl = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const paymentLabels = {
  CASH: "Dinheiro",
  PIX: "Pix",
  CREDIT: "Cartão de crédito",
  DEBIT: "Cartão de débito",
} as const;

export default function PDVPage({ onNavigate }: Props) {
  const [products, setProducts] = useState<Product[]>([]);
  const [favoriteBusyId, setFavoriteBusyId] = useState<string | null>(null);
  const [catalogTab, setCatalogTab] = useState<"all" | "favorites">("all");
  const [cardRules, setCardRules] = useState<TerminalRate[]>([]);
  const [selectedTerminalId, setSelectedTerminalId] = useState("");
  const [paymentReviewOpen, setPaymentReviewOpen] = useState(false);
  const [fiscalChoiceSaving, setFiscalChoiceSaving] = useState(false);
  const [documentEditOpen, setDocumentEditOpen] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [user, setUser] = useState<MeResponse["user"] | null>(null);
  const [session, setSession] = useState<CashSession | null>(null);
  const [search, setSearch] = useState("");
  const [scannerInput, setScannerInput] = useState("");
  const scannerRef = useRef<HTMLInputElement>(null);
  const [checkoutStage, setCheckoutStage] = useState<"SCANNING" | "CUSTOMER" | "NFP" | "PAYMENT">("SCANNING");
  const [nfpRequested, setNfpRequested] = useState<boolean | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [newCustomerOpen, setNewCustomerOpen] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ name: "", phone: "", document: "" });
  const [registeringCustomer, setRegisteringCustomer] = useState(false);
  const [cashbackSettings, setCashbackSettings] = useState({ enabled: false, percent: 0 });
  const [customerBalanceCents, setCustomerBalanceCents] = useState<number | null>(null);
  const [fiscalDocumentType, setFiscalDocumentType] = useState<"NONE" | "NFCE" | "NFE">("NONE");
  const [recipientTaxId, setRecipientTaxId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("Dinheiro");
  const [discount, setDiscount] = useState("");
  const [operatorName, setOperatorName] = useState("");
  const [registerKey, setRegisterKey] = useState(() => localStorage.getItem("pdv_facil_register_key") || "CAIXA-01");
  const [openingAmount, setOpeningAmount] = useState("");
  const [closingOpen, setClosingOpen] = useState(false);
  const [history, setHistory] = useState<CashSession[]>([]);
  const [openSessions, setOpenSessions] = useState<Pick<CashSession, "id" | "registerKey" | "operatorName" | "openingAmount" | "openedAt">[]>([]);
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [movement, setMovement] = useState<MovementModal>(null);
  const [movementAmount, setMovementAmount] = useState("");
  const [movementNote, setMovementNote] = useState("");
  const [receipt, setReceipt] = useState<Sale | null>(null);
  const [payments, setPayments] = useState<PaymentSetting[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const pendingSaleRef = useRef<{ signature: string; key: string } | null>(null);

  async function loadProducts() {
    const response = await listProductsRequest();
    setProducts(response.products.filter((item) => item.isActive));
  }

  async function load() {
    try {
      setLoading(true);
      const token = localStorage.getItem("pdv_facil_token");
      const [current, currentUser, paymentResponse, historyResponse, openResponse, customerResponse, feeResponse, loyaltyResponse] = await Promise.all([
        getCurrentCashSession(registerKey),
        token ? meRequest(token) : Promise.resolve(null),
        managementService.payments.list(),
        listCashSessionHistory(),
        listOpenCashSessions(),
        managementService.customers.list(),
        bankingService.cardFees(),
        managementService.cashback.get(),
      ]);
      setSession(current.session);
      setHistory(historyResponse.sessions);
      setOpenSessions(openResponse.sessions);
      setCustomers(customerResponse.customers);
      setCardRules(feeResponse.rules);
      setCashbackSettings(loyaltyResponse);
      setUser(currentUser?.user || null);
      const enabledPayments = paymentResponse.paymentSettings.filter(
        (item) => item.isEnabled
      );
      setPayments(enabledPayments);
      if (enabledPayments.length) {
        setPaymentMethod(paymentLabels[enabledPayments[0].type]);
      }
      await loadProducts();
    } catch (value) {
      setError(value instanceof Error ? value.message : "Erro ao carregar o caixa.");
    } finally {
      setLoading(false);
    }
  }

  // O caixa precisa restaurar a sessão persistida apenas na entrada da tela.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, []);

  const filtered = useMemo(() => products.filter((product) =>
    `${product.name} ${product.sku || ""} ${product.barcode || ""} ${product.category || ""}`
      .toLowerCase().includes(search.toLowerCase())
  ), [products, search]);
  const favoriteProducts = useMemo(() => products.filter(product => product.isPdvFavorite).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")), [products]);
  const catalogProducts = catalogTab === "favorites" ? filtered.filter(product => product.isPdvFavorite) : filtered;
  const chosenPaymentType = (Object.entries(paymentLabels).find(([, label]) => label === paymentMethod)?.[0] || "CASH") as "CASH" | "CREDIT" | "DEBIT" | "PIX";
  const selectableTerminals = cardRules.filter(rule => rule.active && rule.paymentMethod === chosenPaymentType);
  const chosenTerminal = selectableTerminals.find(rule => rule.id === selectedTerminalId) || selectableTerminals.find(rule => rule.isDefault) || selectableTerminals[0] || null;
  const electronicPayment = chosenPaymentType !== "CASH";
  const selectedCustomer = customers.find(customer => customer.id === selectedCustomerId) || null;
  const matchingCustomers = useMemo(() => {
    const query = customerName.trim().toLocaleLowerCase("pt-BR");
    if (query.length < 2) return [];
    const digits = query.replace(/\D/g, "");
    return customers.filter(customer => {
      const name = customer.name.toLocaleLowerCase("pt-BR");
      return name.includes(query) ||
        (digits.length >= 3 && [customer.phone, customer.document].some(field =>
          String(field || "").replace(/\D/g, "").includes(digits)));
    }).slice(0, 7);
  }, [customers, customerName]);
  const subtotal = cart.reduce((sum, item) => sum + item.product.salePrice * item.quantity, 0);
  const validDiscount = Math.max(0, Number(discount) || 0);
  const total = Math.max(0, subtotal - validDiscount);
  const discountExceedsSubtotal = validDiscount > subtotal;
  const registeredDocument = selectedCustomer?.document?.replace(/\D/g, "") || "";
  const documentConflict = Boolean(selectedCustomer && registeredDocument && recipientTaxId &&
    registeredDocument !== recipientTaxId);
  const totalItems = cart.reduce((sum, item) => sum + item.quantity, 0);

  function quantity(id: string) {
    return cart.find((item) => item.product.id === id)?.quantity || 0;
  }

  function add(product: Product, amount = 1): boolean {
    setError("");
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 999) {
      setError("Quantidade inválida: informe entre 1 e 999 unidades.");
      return false;
    }
    if (!product.allowBackorder && quantity(product.id) + amount > product.stock) {
      setError(`Estoque insuficiente para ${product.name}. Disponível: ${Math.max(0, product.stock - quantity(product.id))}.`);
      return false;
    }
    setCart(current => {
      const found = current.find(item => item.product.id === product.id);
      return found
        ? current.map(item => item.product.id === product.id
          ? { ...item, quantity: item.quantity + amount } : item)
        : [...current, { product, quantity: amount }];
    });
    return true;
  }

  // Aceita leitura automática (Enter do leitor) tanto no campo de scanner quanto na busca.
  // A sintaxe 2*2222 é resolvida contra SKU/código de barras EXATO, nunca contra nome.
  function addScannedCode(input: string): boolean {
    const raw = input.trim();
    const match = raw.match(/^(\d{1,3})\*([^*]+)$/);
    const amount = match ? Number(match[1]) : 1;
    const code = (match ? match[2] : raw).trim();
    if (!code || code.includes("*") || !Number.isSafeInteger(amount) || amount < 1 || amount > 999) {
      setError("Código inválido. Para multiplicar, use quantidade*código, por exemplo: 2*2222.");
      return false;
    }
    const found = products.filter(product => product.sku?.trim() === code || product.barcode?.trim() === code);
    if (found.length !== 1) {
      setError(found.length ? `Código ${code} está duplicado nos cadastros.` : `SKU/código de barras ${code} não encontrado.`);
      return false;
    }
    return add(found[0], amount);
  }

  function scanProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checkoutStage !== "SCANNING") return;
    if (addScannedCode(scannerInput)) {
      setScannerInput("");
      scannerRef.current?.focus();
    }
  }

  function searchProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checkoutStage !== "SCANNING" || !search.trim()) return;
    if (addScannedCode(search)) {
      setSearch("");
      scannerRef.current?.focus();
    }
  }

  function selectCustomer(customer: Customer) {
    setSelectedCustomerId(customer.id);
    setCustomerName(customer.name);
    setCustomerPickerOpen(false);
    setNewCustomerOpen(false);
    setCustomerBalanceCents(null);
    void managementService.cashback.customerBalance(customer.id)
      .then(result => setCustomerBalanceCents(result.availableCents))
      .catch(() => setCustomerBalanceCents(null));
  }

  async function registerCustomer() {
    if (registeringCustomer) return;
    const name = newCustomer.name.trim();
    const document = newCustomer.document.replace(/\D/g, "");
    if (name.length < 2 || (document.length !== 0 && document.length !== 11)) {
      setError("Informe o nome (2 caracteres ou mais) e um CPF com 11 dígitos, se fornecido.");
      return;
    }
    setRegisteringCustomer(true); setError("");
    try {
      const result = await managementService.customers.create({
        name, phone: newCustomer.phone.trim() || null, document: document || null, email: null
      });
      setCustomers(current => [result.customer, ...current]);
      selectCustomer(result.customer);
      setNewCustomer({ name: "", phone: "", document: "" });
    } catch (value) {
      setError(value instanceof Error ? value.message : "Não foi possível cadastrar o cliente.");
    } finally { setRegisteringCustomer(false); }
  }

  function continueCheckout() {
    if (!cart.length || discountExceedsSubtotal || total <= 0) {
      setError("Adicione produtos e confira o desconto antes de continuar.");
      return;
    }
    setError("");
    setCheckoutStage("CUSTOMER");
  }

  async function toggleFavorite(product: Product) {
    if (favoriteBusyId) return;
    setFavoriteBusyId(product.id);
    setError("");
    try {
      const result = await setPdvProductFavoriteRequest(product.id, !product.isPdvFavorite);
      setProducts(current => current.map(item => item.id === product.id ? result.product : item));
    } catch (value) {
      setError(value instanceof Error ? value.message : "Não foi possível atualizar os favoritos.");
    } finally {
      setFavoriteBusyId(null);
    }
  }

  function changeQuantity(id: string, amount: number) {
    setCart((current) => current
      .map((item) => item.product.id === id
        ? {
            ...item,
            quantity: item.product.allowBackorder
              ? item.quantity + amount
              : Math.min(item.product.stock, item.quantity + amount),
          }
        : item)
      .filter((item) => item.quantity > 0));
  }

  function clear() {
    setCart([]);
    setScannerInput("");
    setCheckoutStage("SCANNING");
    setNfpRequested(null);
    setCustomerName("");
    setSelectedCustomerId(null);
    setCustomerPickerOpen(false);
    setNewCustomerOpen(false);
    setCustomerBalanceCents(null);
    setFiscalDocumentType("NONE");
    setDocumentEditOpen(false);
    setRecipientTaxId("");
    setPaymentMethod(payments.length ? paymentLabels[payments[0].type] : "Dinheiro");
    setDiscount("");
    setPaymentReviewOpen(false);
    setSelectedTerminalId("");
    setError("");
    pendingSaleRef.current = null;
  }

  async function openSession(event: FormEvent) {
    event.preventDefault();
    const normalizedRegisterKey = registerKey.trim().toUpperCase();
    if (!normalizedRegisterKey) {
      setError("Informe a identificação deste caixa.");
      return;
    }
    try {
      setSaving(true);
      localStorage.setItem("pdv_facil_register_key", normalizedRegisterKey);
      setSession((await openCashSession({
        openingAmount: Number(openingAmount) || 0,
        operatorName: operatorName || user?.name,
        registerKey: normalizedRegisterKey,
      })).session);
      setOpenSessions((await listOpenCashSessions()).sessions);
      setSuccess("Caixa aberto.");
    } catch (value) {
      setError(value instanceof Error ? value.message : "Erro ao abrir caixa.");
    } finally {
      setSaving(false);
    }
  }

  async function saveMovement(event: FormEvent) {
    event.preventDefault();
    if (!movement || !session) return;
    try {
      setSaving(true);
      await createCashMovementRequest({
        type: movement.type,
        amount: Number(movementAmount),
        note: movementNote,
        cashSessionId: session.id,
      });
      setSuccess(`${movement.type === "SUPPLY" ? "Suprimento" : "Sangria"} registrado.`);
      setMovement(null);
      setMovementAmount("");
      setMovementNote("");
    } catch (value) {
      setError(value instanceof Error ? value.message : "Erro ao registrar.");
    } finally {
      setSaving(false);
    }
  }

  function startPaymentReview() {
    if (!cart.length || discountExceedsSubtotal || total <= 0) return;
    if (nfpRequested === null) { setError("Confirme se o consumidor deseja informar CPF ou CNPJ."); return; }
    if (total >= 10000 && !nfpRequested) { setError("Em São Paulo, NFC-e de R$ 10.000 ou mais exige identificação do destinatário."); return; }
    if (documentConflict) { setError("Documento diferente do cliente cadastrado."); return; }
    if (nfpRequested && recipientTaxId.length !== 11) {
      setError("Informe CPF do consumidor com 11 dígitos."); return;
    }
    setError("");
    setCheckoutStage("PAYMENT");
    setPaymentReviewOpen(true);
  }

  async function saveFiscalChoice(sale: Sale, type: "NONE" | "NFCE" | "NFE") {
    if (type === "NFE" && (!(sale.customerName || customerName.trim()) || ![11, 14].includes(recipientTaxId.length))) {
      setError("Para preparar Nota fiscal, informe nome e CPF/CNPJ do destinatário.");
      return;
    }
    if (recipientTaxId && ![11, 14].includes(recipientTaxId.length)) {
      setError("Informe CPF/CNPJ com 11 ou 14 dígitos.");
      return;
    }
    setFiscalChoiceSaving(true);
    setError("");
    try {
      const response = await setSaleFiscalChoiceRequest(sale.id, {
        fiscalDocumentType: type, recipientTaxId,
        customerName: sale.customerName || customerName
      });
      setReceipt(response.sale);
      setFiscalDocumentType(type);
    } catch (value) {
      setError(value instanceof Error ? value.message : "Não foi possível salvar o documento da venda.");
    } finally { setFiscalChoiceSaving(false); }
  }

  async function finishSale() {
    if (!cart.length) return;
    if (discountExceedsSubtotal) {
      setError("O desconto não pode ser maior que o subtotal da venda.");
      return;
    }
    if (total <= 0) {
      setError("Não é possível concluir uma venda com valor zerado.");
      return;
    }
    try {
      setSaving(true);
      const saleData = {
        cashSessionId: session!.id,
        customerName,
        ...(selectedCustomerId ? { customerId: selectedCustomerId } : {}),
        paymentMethod,
        ...(chosenTerminal && electronicPayment ? { terminalRuleId: chosenTerminal.id } : {}),
        manualPaymentConfirmed: true,
        discount: validDiscount,
        items: cart.map((item) => ({ productId: item.product.id, quantity: item.quantity })),
      };
      const signature = JSON.stringify(saleData);
      if (!pendingSaleRef.current || pendingSaleRef.current.signature !== signature) {
        pendingSaleRef.current = { signature, key: crypto.randomUUID() };
      }
      const response = await createSaleRequest({
        ...saleData,
        idempotencyKey: pendingSaleRef.current.key,
      });
      setReceipt(response.sale);
      // Registrar NFC-e com consumidor identificado ou não, SEM emissão.
      try {
        const fiscal = await setSaleFiscalChoiceRequest(response.sale.id, {
          fiscalDocumentType: "NFCE",
          recipientTaxId: nfpRequested ? recipientTaxId : "",
          customerName: response.sale.customerName || ""
        });
        setReceipt(fiscal.sale);
        setFiscalDocumentType("NFCE");
        setDocumentEditOpen(false);
      } catch (fiscalError) {
        setError(fiscalError instanceof Error ? fiscalError.message :
          "Venda registrada, mas documento fiscal não preparado. Consulte Vendas.");
      }
      setPaymentReviewOpen(false);
      setCart([]);
      setScannerInput("");
      setCheckoutStage("SCANNING");
      setDiscount("");
      pendingSaleRef.current = null;
      await loadProducts();
    } catch (value) {
      setError(value instanceof Error ? value.message : "Erro ao finalizar venda.");
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (session && checkoutStage === "SCANNING" && !receipt) scannerRef.current?.focus();
  }, [session, checkoutStage, receipt]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!["F8", "F9"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
      if (!session || checkoutStage !== "SCANNING" || receipt || movement || closingOpen || paymentReviewOpen) return;
      event.preventDefault();
      if (event.key === "F8") continueCheckout();
      if (event.key === "F9") scannerRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [checkoutStage, session, receipt, movement, closingOpen, paymentReviewOpen, cart, discount]);

  if (loading) return <main className="cash-closed-screen"><span>Carregando...</span></main>;

  if (!session) {
    return (
      <main className="cash-closed-screen">
        <div className="cash-closed-content">
          <form className="cash-open-card" onSubmit={openSession}>
            <div className="cash-open-icon"><Store /></div>
            <h1>Abrir Caixa</h1>
            <p>Informe o valor inicial em dinheiro</p>
            {error && <p className="pdv-error">{error}</p>}
            {success && <p className="pdv-success">{success}</p>}
            <label>Identificação deste caixa<input value={registerKey} onChange={(e) => setRegisterKey(e.target.value.toUpperCase())} maxLength={40} placeholder="CAIXA-01" /></label>
            <label>Operador (opcional)<input value={operatorName} onChange={(e) => setOperatorName(e.target.value)} placeholder="Nome do operador" /></label>
            <label>Valor de abertura (R$)<input type="number" step="0.01" min="0" value={openingAmount} onChange={(e) => setOpeningAmount(e.target.value)} placeholder="0,00" /></label>
            <button type="submit" disabled={saving}>{saving ? "Abrindo..." : "Abrir Caixa"}</button>
            <div className="cash-open-links">
              <button type="button" onClick={() => onNavigate("dashboard")}>Painel admin</button>
              <button type="button" onClick={() => onNavigate("home")}>Sair</button>
            </div>
          </form>

          {openSessions.length > 0 && (
            <section className="cash-open-sessions" aria-label="Caixas já abertos">
              <h2>Caixas abertos nesta empresa</h2>
              <p>Selecione um terminal existente para continuar a operação.</p>
              {openSessions.map((openSession) => (
                <button key={openSession.id} type="button" onClick={async () => {
                  const key = openSession.registerKey || "CAIXA-01";
                  setRegisterKey(key);
                  localStorage.setItem("pdv_facil_register_key", key);
                  const current = await getCurrentCashSession(key);
                  setSession(current.session);
                }}>
                  <span><strong>{openSession.registerKey}</strong><small>{openSession.operatorName || "Sem operador"}</small></span>
                  <span>Acessar</span>
                </button>
              ))}
            </section>
          )}

          <section className="cash-history-card">
            <h2>Fechamentos anteriores</h2>
            {history.map((item) => (
              <article className="cash-history-row" key={item.id}>
                <div>
                  <strong>{item.closedAt ? new Date(item.closedAt).toLocaleString("pt-BR") : "—"}</strong>
                  <span>{item.operatorName || "Operador não informado"}</span>
                  <small>Abertura {new Date(item.openedAt).toLocaleString("pt-BR")}</small>
                </div>
                <div>
                  <span>Vendido <strong>{brl(item.netSales || 0)}</strong></span>
                  <span>Diferença <strong className={(item.difference || 0) < 0 ? "negative" : ""}>{brl(item.difference || 0)}</strong></span>
                </div>
                <span className={`cash-history-status ${Math.abs(item.difference || 0) >= 0.01 ? "danger" : "success"}`}>
                  {item.closingStatus || "Fechado"}
                </span>
                <button type="button" onClick={() => setSelectedHistoryId(item.id)}><Eye /> Ver</button>
              </article>
            ))}
            {!history.length && <p className="cash-history-empty">Nenhum fechamento registrado.</p>}
          </section>
        </div>
        {selectedHistoryId && (
          <CashClosingDetailsModal
            sessionId={selectedHistoryId}
            onClose={() => setSelectedHistoryId(null)}
          />
        )}
      </main>
    );
  }

  return (
    <main className="pdv-screen">
      <header className="pdv-cashier-topbar">
        <div className="cashier-identity">
          <button className="cashier-icon-button" onClick={() => onNavigate("dashboard")}><ShoppingCart /></button>
          <div><h1>Frente de Caixa</h1><p>Aberto {new Date(session.openedAt).toLocaleString("pt-BR")} - {session.operatorName || user?.name || "operador"}</p></div>
        </div>
        <div className="cashier-actions">
          <button className="cashier-action-button" onClick={() => setMovement({ type: "SUPPLY" })}><ArrowDownCircle /> Suprimento</button>
          <button className="cashier-action-button" onClick={() => setMovement({ type: "WITHDRAWAL" })}><ArrowUpCircle /> Sangria</button>
          <button className="cashier-close-button" onClick={() => setClosingOpen(true)}><Lock /> Fechar Caixa</button>
          <button className="cashier-exit-button" onClick={() => onNavigate("home")}><ArrowLeft /></button>
        </div>
      </header>

      <div className="pdv-workspace">
        <div className="pdv-left-column">
          <section className="products-panel">
            <form className="pdv-scanner-box" onSubmit={scanProduct}>
              <label htmlFor="pdv-scanner-input">Leitor de código de barras / SKU</label>
              <div className="pdv-scanner-controls">
                <input id="pdv-scanner-input" ref={scannerRef} value={scannerInput} autoComplete="off"
                  placeholder="Bipe o produto ou digite 2*2222"
                  onChange={e => setScannerInput(e.target.value)} disabled={checkoutStage !== "SCANNING"} />
                <button type="submit" disabled={checkoutStage !== "SCANNING" || !scannerInput.trim()}>Adicionar</button>
              </div>
              <small>Exemplo: 2*2222 adiciona duas unidades. F8 continua · F9 foca o leitor.</small>
            </form>
            <div className="pdv-catalog-header">
              <form className="search-box" onSubmit={searchProduct}><Search /><input aria-label="Buscar produtos por nome, SKU ou código de barras"
                placeholder="Buscar por nome ou digitar 2*SKU + Enter" value={search} onChange={(e) => setSearch(e.target.value)} /></form>
              <span className="pdv-catalog-count">{filtered.length} produtos</span>
            </div>
            {error && <p className="pdv-error" role="alert">{error}</p>}
            {success && <p className="pdv-success">{success}</p>}
            <div className="pdv-catalog-columns">
              <div className="pdv-catalog-main">
                <div className="pdv-product-tabs" role="tablist" aria-label="Exibir produtos">
                  <button type="button" role="tab" aria-selected={catalogTab === "all"} className={catalogTab === "all" ? "active" : ""}
                    onClick={() => setCatalogTab("all")}>Todos os produtos</button>
                  <button type="button" role="tab" aria-selected={catalogTab === "favorites"} className={catalogTab === "favorites" ? "active" : ""}
                    onClick={() => setCatalogTab("favorites")}><Star size={15} fill={catalogTab === "favorites" ? "currentColor" : "none"} /> Favoritos <span>{favoriteProducts.length}</span></button>
                </div>
                {!products.length ? <div className="pdv-product-placeholder">Cadastre produtos no painel admin</div>
                  : !catalogProducts.length ? <div className="pdv-product-placeholder">{catalogTab === "favorites" ? "Nenhum favorito ainda. Use a estrela nos produtos para marcar seus atalhos." : "Nenhum produto encontrado"}</div>
                  : <div className="pdv-products-grid">{catalogProducts.map((product) => {
                    const blocked = !product.allowBackorder && (product.stock <= 0 || quantity(product.id) >= product.stock);
                    return <div className="pdv-product-tile" key={product.id}>
                      <button type="button" className={`pdv-product-card ${product.stock <= 0 ? "out-of-stock" : ""}`}
                        onClick={() => add(product)} disabled={blocked}
                        aria-label={`Adicionar ${product.name} ao carrinho`}>
                        <div><strong>{product.name}</strong>{product.sku && <small>SKU: {product.sku}</small>}</div>
                        <div className="pdv-product-bottom"><strong>{brl(product.salePrice)}</strong><span className={product.stock <= product.minStock ? "stock-warning" : ""}>{product.stock <= 0 ? "Sem estoque" : `Estoque: ${product.stock}`}</span></div>
                      </button>
                      <button type="button" className={`pdv-favorite-toggle ${product.isPdvFavorite ? "is-favorite" : ""}`}
                        disabled={favoriteBusyId !== null} onClick={() => void toggleFavorite(product)}
                        title={product.isPdvFavorite ? "Remover dos favoritos do caixa" : "Adicionar aos favoritos do caixa"}
                        aria-label={`${product.isPdvFavorite ? "Desfavoritar" : "Favoritar"} ${product.name}`}>
                        <Star size={17} fill={product.isPdvFavorite ? "currentColor" : "none"} />
                      </button>
                    </div>;
                  })}</div>}
              </div>
            </div>
          </section>

          <section className="pdv-checkout-panel" aria-label="Finalização da venda">
            <h2>Resumo da venda</h2>
          <div className="cart-footer">
            <div className="cart-divider" />
            <div className="cart-row-inputs"><input className={discountExceedsSubtotal ? "input-invalid" : ""} aria-label="Desconto em reais" title="Desconto em reais" type="number" min="0" max={subtotal || undefined} step="0.01" placeholder="Desconto (R$)" value={discount} disabled={checkoutStage !== "SCANNING"} onChange={(e) => setDiscount(e.target.value)} /></div>
            {discountExceedsSubtotal && <p className="cart-validation-error">O desconto não pode ser maior que o subtotal.</p>}
            <div className="subtotal-row"><span>Subtotal</span><span>{brl(subtotal)}</span></div>
            <div className="total-row"><strong>Total</strong><strong>{brl(total)}</strong></div>
            <div className="cart-actions"><button className="clear-button" onClick={clear}><Trash2 /> Limpar</button><button className="finish-button" disabled={!cart.length || saving || discountExceedsSubtotal || total <= 0 || checkoutStage !== "SCANNING"} onClick={continueCheckout}>Continuar venda · F8</button></div>
          </div>
          </section>
        </div>

        <section className="cart-panel">
          <div className="cart-header"><div className="cart-title"><ShoppingCart /><strong>Carrinho</strong></div><span className="cart-count">{totalItems} {totalItems === 1 ? "item" : "itens"}</span></div>
          {!cart.length ? <div className="cart-empty">Adicione produtos</div> : <div className="cart-items">{cart.map((item) => <article className="cart-item" key={item.product.id}>
            <div className="cart-item-info"><strong>{item.product.name}</strong><span>{brl(item.product.salePrice)}</span></div>
            <div className="cart-item-controls"><button onClick={() => changeQuantity(item.product.id, -1)}>-</button><span>{item.quantity}</span><button onClick={() => changeQuantity(item.product.id, 1)}>+</button></div>
            <div className="cart-item-total"><strong>{brl(item.product.salePrice * item.quantity)}</strong><button onClick={() => setCart((current) => current.filter((value) => value.product.id !== item.product.id))}>remover</button></div>
          </article>)}</div>}

        </section>
      </div>

      {(checkoutStage === "CUSTOMER" || checkoutStage === "NFP") && !receipt && <div className="movement-backdrop">
        <section className="movement-modal pdv-flow-dialog" role="dialog" aria-modal="true"
          aria-label={checkoutStage === "CUSTOMER" ? "Cliente da loja" : "Nota Fiscal Paulista"}>
          <div className="pdv-payment-step-index">{checkoutStage === "CUSTOMER" ? "ETAPA 1 DE 3 · CLIENTE" : "ETAPA 2 DE 3 · NOTA FISCAL PAULISTA"}</div>
          {checkoutStage === "CUSTOMER" ? <>
            <h2>Cliente da loja?</h2>
            <p>Associe a venda a um cliente cadastrado, caso ele participe do programa de fidelidade.</p>
            <div className="pdv-customer-box">
              <label htmlFor="pdv-customer-search">Cliente da venda (opcional)</label>
              <input id="pdv-customer-search" className="customer-input" autoComplete="off"
                placeholder="Pesquisar por nome, telefone ou CPF/CNPJ" value={customerName}
                onFocus={() => setCustomerPickerOpen(true)}
                onChange={e => {
                  setCustomerName(e.target.value); setSelectedCustomerId(null);
                  setCustomerPickerOpen(true);
                }} />
              {selectedCustomer ? <div className="pdv-customer-confirmed" role="status">
                <span><strong>✓ Cliente selecionado: {selectedCustomer.name}</strong>
                  <small>{selectedCustomer.document ? `Documento: ${selectedCustomer.document}` : "Cadastro sem CPF/CNPJ"}
                    {selectedCustomer.phone ? ` • Tel.: ${selectedCustomer.phone}` : ""}</small></span>
                <button type="button" onClick={() => {
                  setSelectedCustomerId(null); setCustomerName(""); setCustomerPickerOpen(false); setCustomerBalanceCents(null);
                }}>Trocar</button>
              </div> : customerPickerOpen && customerName.trim().length >= 2 ? <div className="pdv-customer-options">
                {matchingCustomers.map(customer => <button type="button" key={customer.id}
                  onClick={() => {
                    selectCustomer(customer);
                  }}>
                  <strong>{customer.name}</strong>
                  <small>{customer.document ? `CPF/CNPJ: ${customer.document}` : "Sem documento"}
                    {customer.phone ? ` • ${customer.phone}` : ""}</small>
                </button>)}
                {!matchingCustomers.length && <p>Nenhum cliente encontrado. É possível vender sem cadastro.</p>}
                <button type="button" className="pdv-customer-close" onClick={() => setCustomerPickerOpen(false)}>Fechar busca</button>
              </div> : null}
              {!selectedCustomer && customerName.trim().length > 0 && <small className="pdv-customer-tip">
                Nome digitado livremente: não está vinculado à tabela de Clientes. Selecione um resultado para associar.
              </small>}
            </div>


            {selectedCustomer && cashbackSettings.enabled && <>
              <div className="pdv-loyalty-preview">
                <strong>Cashback da loja: {cashbackSettings.percent.toLocaleString("pt-BR")}%</strong>
                <span>Esta compra poderá gerar {brl(Math.round(Math.round(total * 100) * cashbackSettings.percent / 100) / 100)} em créditos.</span>
                {customerBalanceCents !== null && <small>Créditos acumulados: {brl(customerBalanceCents / 100)} (resgate indisponível)</small>}
              </div>
            </>}
            {!selectedCustomer && <>
              <button type="button" className="pdv-add-customer-toggle"
                onClick={() => { setNewCustomerOpen(open => !open); setCustomerPickerOpen(false); setError(""); }}>
                {newCustomerOpen ? "Fechar cadastro" : "+ Cadastrar cliente agora"}
              </button>
              {newCustomerOpen && <div className="pdv-new-customer-form">
                <label htmlFor="pdv-new-customer-name">Nome do cliente</label>
                <input id="pdv-new-customer-name" value={newCustomer.name} maxLength={160}
                  onChange={event => setNewCustomer(current => ({ ...current, name: event.target.value }))}
                  placeholder="Nome completo" />
                <label htmlFor="pdv-new-customer-phone">Telefone (opcional)</label>
                <input id="pdv-new-customer-phone" inputMode="tel" value={newCustomer.phone} maxLength={25}
                  onChange={event => setNewCustomer(current => ({ ...current, phone: event.target.value }))}
                  placeholder="(11) 99999-9999" />
                <label htmlFor="pdv-new-customer-document">CPF (opcional)</label>
                <input id="pdv-new-customer-document" inputMode="numeric" value={newCustomer.document} maxLength={11}
                  onChange={event => setNewCustomer(current => ({
                    ...current, document: event.target.value.replace(/\D/g, "").slice(0, 11)
                  }))} placeholder="Somente números" />
                <button type="button" disabled={registeringCustomer || newCustomer.name.trim().length < 2}
                  onClick={() => void registerCustomer()}>
                  {registeringCustomer ? "Cadastrando..." : "Salvar e selecionar cliente"}
                </button>
              </div>}
            </>}
            <div className="pdv-wizard-options">
              <button type="button" className="pdv-wizard-primary" onClick={() => {
                setCheckoutStage("NFP"); setCustomerPickerOpen(false);
              }} disabled={!selectedCustomerId}>Sim, cliente selecionado</button>
              <button type="button" onClick={() => {
                setSelectedCustomerId(null); setCustomerName(""); setCustomerPickerOpen(false);
                setCheckoutStage("NFP");
              }}>Não, venda avulsa</button>
            </div>
            {!cashbackSettings.enabled && <p className="pdv-fidelity-note">O estabelecimento não ativou cashback. É possível configurar em Configurações → Cashback da loja.</p>}
          </> : <>
            <h2>CPF na Nota Fiscal Paulista?</h2>
            <p>O comprador deseja informar seu CPF no cupom? Para documento em CNPJ, confira a opção de Nota fiscal após o pagamento.</p>
            <div className="pdv-wizard-options">
              <button type="button" className={nfpRequested === true ? "pdv-wizard-primary" : ""}
                onClick={() => {
                  setNfpRequested(true);
                  if (selectedCustomer?.document && selectedCustomer.document.replace(/\D/g, "").length === 11) setRecipientTaxId(selectedCustomer.document.replace(/\D/g, ""));
                }}>Sim</button>
              <button type="button" className={nfpRequested === false ? "pdv-wizard-primary" : ""}
                disabled={total >= 10000}
                onClick={() => { setNfpRequested(false); setRecipientTaxId(""); }}>Não</button>
            </div>
            {nfpRequested === true && <>
              <label htmlFor="pdv-nfp-document">CPF do comprador</label>
              <input id="pdv-nfp-document" className="customer-input" autoComplete="off" inputMode="numeric"
                placeholder="Digite somente números" value={recipientTaxId} maxLength={11}
                onChange={event => setRecipientTaxId(event.target.value.replace(/\D/g, "").slice(0, 11))} />
              {documentConflict && <p className="cart-validation-error">O documento é diferente do cadastrado. Confira o comprador.</p>}
            </>}
            {total >= 10000 && <p className="pdv-fidelity-note">Em São Paulo, a identificação é obrigatória em NFC-e de R$ 10.000 ou mais. Entrega em domicílio e venda a prazo também exigem dados específicos; esses fluxos fiscais ainda não estão prontos.</p>}
            {nfpRequested === false && <p className="pdv-fidelity-note">
              O cupom será preparado como consumidor não identificado, quando permitido. Não usaremos o CNPJ da loja como destinatário.
            </p>}
          </>}
          {error && <p className="pdv-error" role="alert">{error}</p>}
          <div className="movement-actions">
            <button type="button" onClick={() => {
              if (checkoutStage === "NFP") { setCheckoutStage("CUSTOMER"); setNfpRequested(null); }
              else { setCheckoutStage("SCANNING"); scannerRef.current?.focus(); }
              setError("");
            }}>Voltar</button>
            {checkoutStage === "NFP" && <button type="button"
              disabled={nfpRequested === null || (nfpRequested && (recipientTaxId.length !== 11 || documentConflict))}
              onClick={startPaymentReview}>Continuar para pagamento</button>}
          </div>
        </section>
      </div>}

      {paymentReviewOpen && !receipt && <div className="movement-backdrop" role="presentation">
        <section className="movement-modal pdv-payment-step" role="dialog" aria-modal="true" aria-label="Confirmar pagamento">
          <div className="pdv-payment-step-index">ETAPA 3 DE 3 · PAGAMENTO</div>
          <h2>{electronicPayment ? "Verificar pagamento" : "Receber em dinheiro"}</h2>
          <strong className="pdv-payment-amount">{brl(total)}</strong>
          <label htmlFor="pdv-payment-method">Forma de pagamento</label>
          <select id="pdv-payment-method" value={paymentMethod} onChange={event => {
            setPaymentMethod(event.target.value); setSelectedTerminalId("");
          }}>
            {(payments.length ? payments : [{ id: "cash", type: "CASH", isEnabled: true } as PaymentSetting]).map(item =>
              <option key={item.type} value={paymentLabels[item.type]}>{paymentLabels[item.type]}</option>)}
          </select>
          {electronicPayment && <>
            <label htmlFor="payment-terminal-choice">Maquininha utilizada</label>
            {selectableTerminals.length ? <select id="payment-terminal-choice"
              value={chosenTerminal?.id || ""} onChange={event => setSelectedTerminalId(event.target.value)}>
              {selectableTerminals.map(rule => <option key={rule.id} value={rule.id}>
                {rule.providerName} · {(rule.feeBps / 100).toLocaleString("pt-BR")}% {rule.isDefault ? "(padrão)" : ""}
              </option>)}
            </select> : <p className="pdv-payment-notice">Nenhuma maquininha cadastrada para esta modalidade.</p>}
            <div className="pdv-payment-notice" role="status">
              <strong>Integração TEF/POS ainda não conectada.</strong>
              <p>O valor NÃO foi enviado à maquininha. Realize a cobrança no equipamento e confira a aprovação no próprio terminal antes de continuar. O PDV ainda não recebe autorização automática.</p>
            </div>
          </>}
          {!electronicPayment && <p className="pdv-payment-notice">Confira o valor recebido antes de confirmar a venda.</p>}
          {error && <p className="pdv-error" role="alert">{error}</p>}
          <div className="movement-actions">
            <button type="button" disabled={saving} onClick={() => { setPaymentReviewOpen(false); setCheckoutStage("NFP"); setError(""); }}>Voltar</button>
            <button type="button" disabled={saving} onClick={() => void finishSale()}>
              {saving ? "Registrando..." : electronicPayment ? "Conferi a aprovação na maquininha" : "Recebi o dinheiro"}
            </button>
          </div>
        </section>
      </div>}

      {movement && <div className="movement-backdrop"><form className="movement-modal" onSubmit={saveMovement}><div className="movement-modal-icon"><Briefcase /></div><h2>{movement.type === "SUPPLY" ? "Suprimento (entrada)" : "Sangria (retirada)"}</h2><p>{movement.type === "SUPPLY" ? "Registre uma entrada de dinheiro no caixa." : "Registre uma retirada de dinheiro do caixa."}</p><label>Valor<input type="number" min="0.01" step="0.01" value={movementAmount} onChange={(e) => setMovementAmount(e.target.value)} autoFocus /></label><label>Motivo (opcional)<textarea value={movementNote} onChange={(e) => setMovementNote(e.target.value)} /></label><div className="movement-actions"><button type="button" onClick={() => setMovement(null)}>Cancelar</button><button type="submit" disabled={saving}>Confirmar</button></div></form></div>}

      {closingOpen && (
        <CashClosingFlow
          session={session}
          operatorFallback={user?.name || "Operador"}
          onCancel={() => setClosingOpen(false)}
          onClosed={async () => {
            setSession(null);
            setClosingOpen(false);
            clear();
            setSuccess("Caixa fechado com sucesso.");
            try {
              const result = await listCashSessionHistory();
              setHistory(result.sessions);
            } catch {
              // O fechamento já foi concluído; o histórico será recarregado na próxima entrada.
            }
          }}
        />
      )}

      {receipt && <div className="movement-backdrop">
        <section className="movement-modal receipt-modal pdv-postpayment" role="dialog" aria-modal="true" aria-label="Documento após venda">
          <div className="pdv-payment-step-index">VENDA REGISTRADA · DOCUMENTO</div>
          <div className="receipt-print-area">
            <div className="receipt-icon"><Store /></div>
            <h2>Venda registrada</h2>
            <p>{new Date(receipt.createdAt).toLocaleString("pt-BR")}</p>
            {receipt.items.map(item => <div className="receipt-line" key={item.id}>
              <span>{item.quantity}× {item.productName}</span><span>{brl(item.total)}</span>
            </div>)}
            <div className="receipt-line receipt-total"><strong>Total</strong><strong>{brl(receipt.total)}</strong></div>
          </div>
          <div className="pdv-document-step">
            <h3>Documento fiscal da venda</h3>
            <p className="pdv-fidelity-note">Padrão: Cupom fiscal. O documento ainda não foi emitido pela SEFAZ.</p>
            <button type="button" className="pdv-document-edit-toggle"
              onClick={() => setDocumentEditOpen(open => !open)}>
              {documentEditOpen ? "Fechar alteração" : "Alterar para Nota fiscal ou revisar documento"}
            </button>
            {documentEditOpen && <>
            <div className="pdv-document-options">
              <button type="button" className={fiscalDocumentType === "NFCE" ? "active" : ""}
                disabled={fiscalChoiceSaving}
                onClick={() => {
                  setFiscalDocumentType("NFCE"); setError("");
                  if (nfpRequested && selectedCustomer?.document) setRecipientTaxId(selectedCustomer.document.replace(/\D/g, "").slice(0, 14));
                }}>Cupom fiscal</button>
              <button type="button" className={fiscalDocumentType === "NFE" ? "active" : ""}
                disabled={fiscalChoiceSaving}
                onClick={() => {
                  setFiscalDocumentType("NFE"); setError("");
                  if (selectedCustomer?.document) setRecipientTaxId(selectedCustomer.document.replace(/\D/g, "").slice(0, 14));
                }}>Nota fiscal</button>
            </div>
            {fiscalDocumentType !== "NONE" && <>
              <label htmlFor="pdv-fiscal-recipient-document">{fiscalDocumentType === "NFE" ? "CPF ou CNPJ do destinatário" : "CPF ou CNPJ do consumidor (opcional)"}</label>
              <input id="pdv-fiscal-recipient-document" className="customer-input" inputMode="numeric"
                value={recipientTaxId} maxLength={14}
                onChange={e => setRecipientTaxId(e.target.value.replace(/\D/g, "").slice(0, 14))}
                placeholder="Somente números" />
              {fiscalDocumentType === "NFE" && !receipt.customerName && <>
                <label htmlFor="pdv-fiscal-recipient-name">Nome ou razão social</label>
                <input id="pdv-fiscal-recipient-name" className="customer-input" value={customerName}
                  onChange={e => setCustomerName(e.target.value)} placeholder="Nome do destinatário" />
              </>}
              <p className="pdv-fiscal-warning">Ambiente de testes: não emitiremos, assinaremos ou enviaremos notas à SEFAZ. A escolha será apenas registrada.</p>
              {documentConflict && <p className="cart-validation-error">Documento diferente do cliente cadastrado.</p>}
              <button type="button" className="pdv-document-save"
                disabled={fiscalChoiceSaving || documentConflict ||
                  (fiscalDocumentType === "NFE" && (![11,14].includes(recipientTaxId.length) || !(receipt.customerName || customerName.trim())))}
                onClick={() => void saveFiscalChoice(receipt, fiscalDocumentType)}>
                {fiscalChoiceSaving ? "Salvando..." : "Registrar escolha do documento"}
              </button>
            </>}
            </>}
            {receipt.fiscalDocumentType !== "NONE" && <p className="pdv-fiscal-warning" role="status">
              {receipt.fiscalDocumentType === "NFCE" ? "Cupom fiscal" : "Nota fiscal"} solicitado, mas NÃO emitido. Integração fiscal pendente.
            </p>}
          </div>
          {error && <p className="pdv-error" role="alert">{error}</p>}
          <div className="movement-actions">
            <button type="button" onClick={() => { setReceipt(null); setCustomerName(""); setSelectedCustomerId(null); setRecipientTaxId(""); setFiscalDocumentType("NONE"); setError(""); }}>Fechar</button>
            <button type="button" onClick={() => window.print()}><Printer /> Imprimir comprovante não fiscal</button>
          </div>
        </section>
      </div>}
    </main>
  );
}

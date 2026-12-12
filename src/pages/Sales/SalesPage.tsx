import { useEffect, useState } from "react";
import { Eye, Printer } from "lucide-react";
import AdminLayout from "../../components/layout/AdminLayout";
import type { AppPage } from "../../components/Sidebar/Sidebar";
import { listSalesRequest, type Sale } from "../../services/salesService";
import { fiscalService, type NfeRecipient, type NfeSimulation, type FiscalDocumentSummary } from "../../services/fiscalService";
import { renderNonFiscalReceipt } from "../../utils/printReceipt";

type Props = { onLogout: () => void; onNavigate: (page: AppPage) => void };
const brl = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const labels: Record<string, string> = {
  Dinheiro: "Dinheiro",
  Pix: "Pix",
  "Cartão de crédito": "Crédito",
  "Cartão de débito": "Débito",
};

const emptyRecipient: NfeRecipient = {
  name: "", taxId: "", street: "", number: "", district: "", city: "",
  state: "", postalCode: "", cityIbgeCode: ""
};
const recipientFields: Array<[keyof NfeRecipient, string]> = [
  ["name", "Nome / Razão social"], ["taxId", "CPF ou CNPJ"],
  ["street", "Logradouro"], ["number", "Número"], ["district", "Bairro"],
  ["city", "Cidade"], ["state", "UF"], ["postalCode", "CEP"], ["cityIbgeCode", "Código IBGE"]
];

export default function SalesPage({ onLogout, onNavigate }: Props) {
  const [sales, setSales] = useState<Sale[]>([]);
  const [selected, setSelected] = useState<Sale | null>(null);
  const [error, setError] = useState("");
  const [printing, setPrinting] = useState(false);
  const [showSimulation, setShowSimulation] = useState(false);
  const [recipient, setRecipient] = useState<NfeRecipient>(emptyRecipient);
  const [simulation, setSimulation] = useState<NfeSimulation | null>(null);
  const [fiscalDocument, setFiscalDocument] = useState<FiscalDocumentSummary | null>(null);
  const [simulating, setSimulating] = useState(false);

  useEffect(() => {
    listSalesRequest().then((result) => setSales(result.sales)).catch((value) => setError(value instanceof Error ? value.message : "Erro ao carregar vendas."));
  }, []);

  async function printReceipt(sale: Sale) {
    // Abre a janela antes da requisição para evitar bloqueio de popups.
    const popup = window.open("", "_blank", "width=430,height=780");
    if (!popup) return setError("O navegador bloqueou a impressão. Permita pop-ups para o PDV Fácil.");
    setPrinting(true); setError("");
    try {
      const preview = await fiscalService.preview(sale.id);
      renderNonFiscalReceipt(popup, preview);
      popup.focus();
    } catch (err) {
      popup.close();
      setError(err instanceof Error ? err.message : "Não foi possível preparar o comprovante.");
    } finally { setPrinting(false); }
  }

  async function simulateNfe(sale: Sale) {
    setSimulating(true); setError(""); setSimulation(null);
    try {
      const result = await fiscalService.simulateNfe(sale.id, recipient);
      setSimulation(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao simular NF-e.");
    } finally { setSimulating(false); }
  }
  function openSale(sale: Sale) {
    setSelected(sale);
    setFiscalDocument(null);
    if (sale.fiscalDocumentType !== "NONE") {
      void fiscalService.documentForSale(sale.id).then(({ document }) => {
        setFiscalDocument(document);
      }).catch(() => {});
    }
    setShowSimulation(false);
    setRecipient({ ...emptyRecipient, name: sale.customerName || "" });
    setSimulation(null);
    setError("");
  }

  return (
    <AdminLayout activePage="sales" onNavigate={onNavigate} onLogout={onLogout}>
      <div className="page-stack">
        <div className="page-heading"><div><h1>Vendas</h1><p>{sales.length} vendas</p></div></div>
        {error && <p className="feedback-error">{error}</p>}
        <section className="card table-wrap">
          <table className="data-table">
            <thead><tr><th>Data</th><th>Cliente</th><th>Pagamento</th><th className="right">Total</th><th className="right"></th></tr></thead>
            <tbody>{sales.map((sale) => (
              <tr key={sale.id}>
                <td>{new Date(sale.createdAt).toLocaleString("pt-BR")}</td>
                <td>{sale.customerName || "-"}</td>
                <td><span className="badge">{labels[sale.paymentMethod] || sale.paymentMethod}</span></td>
                <td className="right"><strong>{brl(sale.total)}</strong></td>
                <td className="right"><button className="icon-button" onClick={() => openSale(sale)}><Eye /></button></td>
              </tr>
            ))}</tbody>
          </table>
          {!sales.length && <div className="empty-state">Nenhuma venda ainda.</div>}
        </section>
      </div>
      {selected && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ maxHeight: "90vh", overflowY: "auto", maxWidth: 760 }}>
            <div className="modal-header"><h2>Detalhes da venda</h2></div>
            <div className="modal-body">
              <div className="detail-line"><span>Data:</span><span>{new Date(selected.createdAt).toLocaleString("pt-BR")}</span></div>
              <div className="detail-line"><span>Pagamento:</span><span>{labels[selected.paymentMethod] || selected.paymentMethod}</span></div>
              {selected.customerName && <div className="detail-line"><span>Cliente:</span><span>{selected.customerName}</span></div>}
              <div className="order-detail-section">
                {selected.items.map((item) => <div className="detail-line" key={item.id}><span>{item.quantity}× {item.productName}<small style={{ display: "block", color: "var(--muted-foreground)" }}>{brl(item.unitPrice)}</small></span><strong>{brl(item.total)}</strong></div>)}
              </div>
              {selected.discount - (selected.cashbackUsedCents || 0) / 100 > 0 &&
                <div className="detail-line"><span>Desconto</span>
                  <span>- {brl(Math.max(0, selected.discount - (selected.cashbackUsedCents || 0) / 100))}</span>
                </div>}
              {(selected.cashbackUsedCents || 0) > 0 && <div className="detail-line">
                <span>Cashback utilizado</span><span>- {brl((selected.cashbackUsedCents || 0) / 100)}</span>
              </div>}
              <div className="detail-line"><strong>Total</strong><strong>{brl(selected.total)}</strong></div>
              <div className="info-box" style={{ marginTop: 12, display: "grid", gap: 7 }}>
                <strong>Documento fiscal da venda</strong>
                <span>{selected.fiscalDocumentType === "NFCE" ? "Cupom fiscal" : selected.fiscalDocumentType === "NFE" ? "Nota fiscal" : "Não solicitado"}</span>
                {selected.fiscalDocumentType !== "NONE" && <>
                  <span>Status: {fiscalDocument?.status === "PREPARING" ? "Preparação, não transmitido" :
                    fiscalDocument?.status === "CANCELLED_UNSENT" ? "Cancelado sem emissão" : fiscalDocument?.status || "Aguardando integração"}</span>
                  {fiscalDocument && <small>Referência interna: {fiscalDocument.reference}</small>}
                  <small>Esta tela não confirma emissão ou autorização da SEFAZ.</small>
                </>}
              </div>
              <div className="info-box" style={{ marginTop: 12 }}>
                <strong>NF-e modelo 55: testes disponíveis</strong>
                <p>Simulação local de preenchimento, sem emissão e sem validade fiscal. Os dados não são transmitidos à SEFAZ nem à Focus NFe.</p>
                <button type="button" className="outline-button" onClick={() => { setShowSimulation(v => !v); setSimulation(null); }}>
                  {showSimulation ? "Fechar simulação NF-e" : "Simular NF-e desta venda"}
                </button>
              </div>
              {showSimulation && <section style={{ display: "grid", gap: 12, marginTop: 12 }}>
                <h3 style={{ margin: 0 }}>Dados do destinatário para simulação</h3>
                <div className="grid-2">
                  {recipientFields.map(([key, label]) => <div className="field" key={key}>
                    <label>{label}</label>
                    <input value={recipient[key]} maxLength={160} onChange={event =>
                      setRecipient(current => ({ ...current, [key]: event.target.value }))} />
                  </div>)}
                </div>
                <button className="primary-button" type="button" disabled={simulating}
                  onClick={() => void simulateNfe(selected)}>
                  {simulating ? "Verificando..." : "Validar rascunho NF-e"}
                </button>
                {simulation && <div className="info-box">
                  <strong>{simulation.validBasicData ? "Dados básicos presentes" : "Dados pendentes"}</strong>
                  <p>{simulation.notice}</p>
                  {simulation.errors.length > 0 && <ul style={{ paddingLeft: 20 }}>
                    {simulation.errors.map((issue, index) => <li key={index}>{issue}</li>)}
                  </ul>}
                  {simulation.validBasicData && <p><strong>Atenção:</strong> mesmo com dados básicos completos, faltam as regras tributárias,
                    a integração do certificado A1 e a autorização SEFAZ para uma NF-e real.</p>}
                </div>}
              </section>}

            </div>
            <div className="modal-actions"><button className="outline-button" disabled={printing} onClick={() => void printReceipt(selected)}><Printer size={16} /> {printing ? "Preparando..." : "Imprimir comprovante não fiscal"}</button><button className="outline-button" onClick={() => setSelected(null)}>Fechar</button></div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}

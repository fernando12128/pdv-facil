import { useEffect, useRef, useState } from "react";
import { bankingService, type BankAccount, type TerminalRate } from "../../services/bankingService";

const machineMethods: Array<{ key: TerminalRate["paymentMethod"]; label: string }> = [
  { key: "CREDIT", label: "Crédito" },
  { key: "DEBIT", label: "Débito" },
  { key: "PIX", label: "Pix" }
];
const emptyMachine = () => ({
  providerName: "",
  makeDefault: false,
  methods: {
    CREDIT: { enabled: true, feePercent: "2,5", settlementDays: "30" },
    DEBIT: { enabled: true, feePercent: "1,5", settlementDays: "1" },
    PIX: { enabled: true, feePercent: "0", settlementDays: "0" }
  }
});
type MachineForm = ReturnType<typeof emptyMachine>;

export default function BankConnectionsSettings() {
  const [accounts, setAccounts] = useState<BankAccount[]>([]);
  const [form, setForm] = useState({ name: "", bankName: "", accountType: "CHECKING", lastFour: "" });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cardRules, setCardRules] = useState<TerminalRate[]>([]);
  const [estimatesEnabled, setEstimatesEnabled] = useState(true);
  const [cardForm, setCardForm] = useState<MachineForm>(emptyMachine);
  const [editingMachine, setEditingMachine] = useState<string | null>(null);
  const cardFormRef = useRef<HTMLDivElement>(null);
  async function load() {
    const data = await bankingService.accounts();
    setAccounts(data.accounts);
    const fees = await bankingService.cardFees();
    setCardRules(fees.rules);
    setEstimatesEnabled(fees.estimatesEnabled);
  }
  useEffect(() => { void load().catch(e => setError(e instanceof Error ? e.message : "Falha ao carregar contas.")); }, []);
  async function save() {
    setBusy(true); setError(""); setMessage("");
    try {
      await bankingService.createAccount(form);
      setForm({ name: "", bankName: "", accountType: "CHECKING", lastFour: "" });
      await load();
      setMessage("Conta cadastrada para importação de extratos.");
    } catch (e) { setError(e instanceof Error ? e.message : "Erro ao cadastrar conta."); }
    finally { setBusy(false); }
  }
  async function saveCardMachine() {
    const selected = machineMethods.filter(m => cardForm.methods[m.key].enabled).map(m => ({
      paymentMethod: m.key,
      feePercent: Number(cardForm.methods[m.key].feePercent.replace(",", ".")),
      settlementDays: Number(cardForm.methods[m.key].settlementDays)
    }));
    if (!cardForm.providerName.trim() || !selected.length) {
      setError("Informe o nome da maquininha e selecione pelo menos uma modalidade.");
      return;
    }
    setBusy(true); setError(""); setMessage("");
    try {
      await bankingService.saveCardMachine({
        providerName: cardForm.providerName, makeDefault: cardForm.makeDefault,
        replaceModalities: Boolean(editingMachine), modalities: selected
      });
      await load();
      setCardForm(emptyMachine());
      setEditingMachine(null);
      setMessage("Maquininha salva com as modalidades selecionadas.");
    } catch (e) { setError(e instanceof Error ? e.message : "Erro ao cadastrar maquininha."); }
    finally { setBusy(false); }
  }
  function editMachine(name: string) {
    const rules = cardRules.filter(rule => rule.providerName === name);
    const form = emptyMachine();
    form.providerName = name;
    form.makeDefault = false;
    for (const method of machineMethods) {
      const rule = rules.find(r => r.paymentMethod === method.key);
      form.methods[method.key] = {
        enabled: Boolean(rule?.active),
        feePercent: rule ? String(rule.feeBps / 100).replace(".", ",") : form.methods[method.key].feePercent,
        settlementDays: rule ? String(rule.settlementDays) : form.methods[method.key].settlementDays
      };
    }
    setCardForm(form); setEditingMachine(name);
    setError(""); setMessage("");
    requestAnimationFrame(() => cardFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  async function changeEstimates(enabled: boolean) {
    setBusy(true); setError(""); setMessage("");
    try {
      await bankingService.setCardEstimates(enabled);
      await load();
      setMessage(enabled ? "Estimativas de recebíveis ativadas." : "Estimativas de taxas desativadas para esta empresa.");
    } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível atualizar a configuração."); }
    finally { setBusy(false); }
  }
  async function changeTerminal(id: string, action: "default" | "status") {
    setBusy(true); setError(""); setMessage("");
    try {
      if (action === "default") await bankingService.setDefaultCardFee(id);
      else await bankingService.toggleCardFee(id);
      await load();
      setMessage("Configuração da maquininha atualizada.");
    } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível atualizar a maquininha."); }
    finally { setBusy(false); }
  }

  const machines = Array.from(new Set(cardRules.map(rule => rule.providerName))).sort((a, b) => a.localeCompare(b));
  return <>
    <section className="card">
      <div className="card-header"><h2>Contas bancárias</h2></div>
      <div className="card-body" style={{ display: "grid", gap: 14 }}>
        <p>Cadastre suas contas para associar extratos importados no Financeiro. Nenhuma conexão bancária será ativada.</p>
        {accounts.map(a => <div className="setting-card" key={a.id}><div><strong>{a.name}</strong><p>{a.bankName} • {a.accountType}{a.lastFour ? ` • ****${a.lastFour}` : ""}</p></div></div>)}
        <div className="grid-2">
          <div className="field"><label>Apelido da conta</label><input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Conta principal" /></div>
          <div className="field"><label>Banco / instituição</label><input value={form.bankName} onChange={e => setForm({ ...form, bankName: e.target.value })} placeholder="Banco de teste" /></div>
          <div className="field"><label>Tipo</label><select value={form.accountType} onChange={e => setForm({ ...form, accountType: e.target.value })}><option value="CHECKING">Conta corrente</option><option value="SAVINGS">Poupança</option><option value="PAYMENT">Conta de pagamento</option></select></div>
          <div className="field"><label>Últimos 4 dígitos (opcional)</label><input maxLength={4} value={form.lastFour} onChange={e => setForm({ ...form, lastFour: e.target.value.replace(/\D/g, "") })} /></div>
        </div>
        {error && <p className="feedback-error">{error}</p>}
        {message && <p className="feedback-success">{message}</p>}
        <button className="primary-button" disabled={busy} onClick={() => void save()}>{busy ? "Salvando..." : "Cadastrar conta"}</button>
      </div>
    </section>
    <section className="card">
      <div className="card-header"><h2>Maquininhas e estimativas de taxas</h2></div>
      <div className="card-body" style={{ display: "grid", gap: 14 }}>
        <div className="setting-card">
          <div><strong>Calcular estimativas de taxas?</strong>
            <p>Se desativado, não serão calculadas previsões líquidas nem sugeridas conciliações automáticas por taxa. As vendas continuam funcionando normalmente.</p>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={estimatesEnabled} disabled={busy}
              aria-label="Ativar estimativas de taxas de maquininhas"
              onChange={e => void changeEstimates(e.target.checked)} />
            {estimatesEnabled ? "Ligado" : "Desligado"}
          </label>
        </div>
        <p>Cadastre quantas maquininhas precisar. Uma pode ser padrão para crédito, outra para débito e outra para Pix. É possível ter várias taxas na mesma modalidade.</p>
        {machines.map(name => <div key={name} className="setting-card" style={{ display: "grid", gap: 9 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <strong>{name}</strong>
            <button className="outline-button" type="button" disabled={busy} onClick={() => editMachine(name)}>Editar maquininha</button>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {machineMethods.map(method => {
              const rule = cardRules.find(item => item.providerName === name && item.paymentMethod === method.key);
              return rule ? <div key={method.key} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                <span><strong>{method.label}</strong> • {(rule.feeBps / 100).toLocaleString("pt-BR")}% • {rule.settlementDays} dia(s) • {rule.active ? (rule.isDefault ? "Padrão" : "Alternativa") : "Inativa"}</span>
                <span style={{ display: "flex", gap: 6 }}>
                  {rule.active && !rule.isDefault && <button className="outline-button" type="button" disabled={busy}
                    onClick={() => void changeTerminal(rule.id, "default")}>Tornar padrão</button>}
                  <button className="outline-button" type="button" disabled={busy}
                    onClick={() => void changeTerminal(rule.id, "status")}>{rule.active ? "Desativar" : "Ativar"}</button>
                </span>
              </div> : null;
            })}
          </div>
        </div>)}
        <div ref={cardFormRef} style={{ scrollMarginTop: 22, display: "grid", gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 17 }}>{editingMachine ? `Editar maquininha: ${editingMachine}` : "Cadastrar nova maquininha"}</h3>
          {editingMachine && <p style={{ margin: 0, fontSize: 13, color: "var(--muted-foreground)" }}>
            Altere as taxas ou marque/desmarque as formas de pagamento. Ao salvar, modalidades desmarcadas serão desativadas.
          </p>}
        <div className="field">
          <label>Nome da maquininha / adquirente</label>
          <input maxLength={120} value={cardForm.providerName} disabled={Boolean(editingMachine)}
            onChange={e => setCardForm(f => ({ ...f, providerName: e.target.value }))}
            placeholder="Ex.: Stone, Cielo, Mercado Pago" />
        </div>
        <p style={{ fontWeight: 600, margin: 0 }}>Selecione as modalidades que esta maquininha aceita</p>
        <div className="machine-method-picker" role="group" aria-label="Modalidades aceitas">
          {machineMethods.map(method => <label key={method.key}
            className={cardForm.methods[method.key].enabled ? "machine-method-choice selected" : "machine-method-choice"}>
            <input type="checkbox" checked={cardForm.methods[method.key].enabled}
              onChange={e => setCardForm(f => ({
                ...f, methods: { ...f.methods, [method.key]: { ...f.methods[method.key], enabled: e.target.checked } }
              }))} />
            {method.label}
          </label>)}
        </div>
        {machineMethods.map(method => {
          const selected = cardForm.methods[method.key];
          return <div className="setting-card" key={method.key} style={{ display: "grid", gap: 8 }}>
            <strong>{method.label} {selected.enabled ? "" : "(não selecionado)"}</strong>
            {selected.enabled && <div className="grid-2">
              <div className="field"><label>Taxa de {method.label.toLowerCase()} (%)</label>
                <input inputMode="decimal" value={selected.feePercent}
                  onChange={e => setCardForm(f => ({
                    ...f, methods: { ...f.methods, [method.key]: { ...f.methods[method.key], feePercent: e.target.value } }
                  }))} placeholder="0,00" />
              </div>
              <div className="field"><label>Prazo (dias)</label>
                <input type="number" min={0} max={90} value={selected.settlementDays}
                  onChange={e => setCardForm(f => ({
                    ...f, methods: { ...f.methods, [method.key]: { ...f.methods[method.key], settlementDays: e.target.value } }
                  }))} />
              </div>
            </div>}
          </div>;
        })}
        <label className="checkbox-row">
          <input type="checkbox" checked={cardForm.makeDefault}
            onChange={e => setCardForm(f => ({ ...f, makeDefault: e.target.checked }))} />
          Tornar esta maquininha padrão nas modalidades selecionadas
        </label>
        <p style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
          Uma maquininha pode aceitar crédito, débito e Pix ao mesmo tempo. Você não precisa cadastrá-la três vezes.
          As taxas continuam sendo estimativas, utilizando a opção padrão por modalidade.
          Ao editar, desmarcar uma modalidade e salvar também a desativa, preservando as movimentações anteriores.
        </p>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button className="primary-button" type="button" disabled={busy} onClick={() => void saveCardMachine()}>
            {busy ? "Salvando..." : editingMachine ? "Salvar taxas da maquininha" : "Cadastrar maquininha"}
          </button>
          {editingMachine && <button type="button" className="outline-button" onClick={() => { setCardForm(emptyMachine()); setEditingMachine(null); }}>Cancelar edição</button>}
        </div>
        </div>
      </div>
    </section>
    <section className="card">
      <div className="card-header"><h2>Conexões financeiras (futuro)</h2></div>
      <div className="card-body" style={{ display: "grid", gap: 12 }}>
        <p>Integração bancária via Open Finance: <strong>não configurada</strong>. Acesso por API, autorização do cliente e sincronização automática ficarão disponíveis em uma etapa posterior.</p>
        <p>Integração com adquirentes e maquininhas: <strong>não configurada</strong>. O PDV Fácil ainda não consulta taxas e recebimentos automaticamente.</p>
        <div className="info-box">Modo de testes: importação manual de arquivos CSV/OFX. Não informe senha bancária, token de produção ou credenciais neste painel.</div>
      </div>
    </section>
  </>;
}

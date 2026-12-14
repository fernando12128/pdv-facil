import { useEffect, useState } from "react";
import AdminLayout from "../../components/layout/AdminLayout";
import type { AppPage } from "../../components/Sidebar/Sidebar";
import { managementService } from "../../services/managementService";
import BankConnectionsSettings from "./BankConnectionsSettings";
import FiscalSettingsPanel from "./FiscalSettingsPanel";
import "./SettingsPage.css";

type Props = { onLogout: () => void; onNavigate: (page: AppPage) => void };

export default function SettingsPage({ onLogout, onNavigate }: Props) {
  const [form, setForm] = useState({ name: "", ownerName: "", phone: "", address: "", email: "" });
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [cashback, setCashback] = useState({ enabled: false, percent: 0, maxRedemptionPercent: 100, expirationDays: null as number | null });
  const [cashbackSaving, setCashbackSaving] = useState(false);
  const [cashbackFeedback, setCashbackFeedback] = useState("");

  useEffect(() => {
    void managementService.cashback.get().then(setCashback).catch(err => setError(err instanceof Error ? err.message : "Erro ao carregar cashback."));
    managementService.market.get().then(({ market }) => setForm({
      name: market.name,
      ownerName: market.owner.name,
      phone: market.phone || "",
      address: market.address || "",
      email: market.owner.email,
    })).catch((value) => setError(value instanceof Error ? value.message : "Erro ao carregar."));
  }, []);

  async function save() {
    try {
      setSaving(true);
      await managementService.market.update(form);
      setFeedback("Salvo.");
    } catch (value) {
      setError(value instanceof Error ? value.message : "Erro ao salvar.");
    } finally {
      setSaving(false);
    }
  }

  async function saveCashback() {
    if (cashback.expirationDays !== null &&
        (!Number.isSafeInteger(cashback.expirationDays) ||
          cashback.expirationDays < 1 || cashback.expirationDays > 3650)) {
      setError("Informe validade entre 1 e 3650 dias ou desative o vencimento.");
      return;
    }
    setCashbackSaving(true); setCashbackFeedback(""); setError("");
    try {
      const saved = await managementService.cashback.save(cashback);
      setCashback(saved);
      setCashbackFeedback("Regras de cashback atualizadas. As vendas anteriores não são recalculadas.");
    } catch (value) {
      setError(value instanceof Error ? value.message : "Erro ao salvar cashback.");
    } finally { setCashbackSaving(false); }
  }

  return (
    <AdminLayout activePage="settings" onNavigate={onNavigate} onLogout={onLogout}>
      <div className="page-stack" style={{ maxWidth: 680 }}>
        <div className="page-heading"><div><h1>Configurações</h1><p>Dados do seu negócio</p></div></div>
        {error && <p className="feedback-error">{error}</p>}
        {feedback && <p className="feedback-success">{feedback}</p>}
        <section className="card">
          <div className="card-header"><h2>Loja</h2></div>
          <div className="card-body" style={{ display: "grid", gap: 16 }}>
            <div className="field"><label>Nome do mercado</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div className="field"><label>Responsável</label><input value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></div>
            <div className="field"><label>Telefone</label><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
            <div className="field"><label>Endereço</label><input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
            <button className="primary-button" onClick={save} disabled={saving}>{saving ? "Salvando..." : "Salvar"}</button>
          </div>
        </section>
        <section className="card" aria-label="Configuração de cashback">
          <div className="card-header"><h2>Cashback da loja</h2></div>
          <div className="card-body" style={{ display: "grid", gap: 14 }}>
            <label className="checkbox-row">
              <input type="checkbox" checked={cashback.enabled}
                onChange={event => setCashback(old => ({ ...old, enabled: event.target.checked }))} />
              <strong>Ativar cashback para clientes cadastrados</strong>
            </label>
            <div className="field">
              <label htmlFor="cashback-percent">Porcentagem sobre o total da venda (%)</label>
              <input id="cashback-percent" type="number" min={0} max={100} step="0.01"
                value={cashback.percent} disabled={!cashback.enabled}
                onChange={event => setCashback(old => ({ ...old, percent: Number(event.target.value) }))} />
              <small>Exemplo: 5% de uma compra de R$ 100,00 gera R$ 5,00 em créditos.</small>
            </div>
            <div className="field">
              <label htmlFor="cashback-redemption-limit">Limite máximo de utilização por compra (%)</label>
              <input id="cashback-redemption-limit" type="number" min={0} max={100} step="0.01"
                value={cashback.maxRedemptionPercent}
                onChange={event => setCashback(old => ({ ...old, maxRedemptionPercent: Number(event.target.value) }))} />
              <small>O limite incide sobre o valor da compra, não sobre o saldo acumulado.
                Exemplo: compra de R$ 30,00 com limite de 33% permite usar até R$ 9,90,
                desde que o cliente tenha esse saldo. Para permitir R$ 10,00 nessa compra,
                configure pelo menos 33,34%.</small>
            </div>
            <div className="field">
              <label className="checkbox-row" htmlFor="cashback-expiration-toggle">
                <input id="cashback-expiration-toggle" type="checkbox"
                  checked={cashback.expirationDays !== null}
                  onChange={event => setCashback(old => ({
                    ...old, expirationDays: event.target.checked ? 30 : null
                  }))} />
                <strong>Definir validade para novos créditos</strong>
              </label>
              {cashback.expirationDays !== null && <>
                <label htmlFor="cashback-expiration-days">Créditos vencem após (dias)</label>
                <input id="cashback-expiration-days" type="number" min={1} max={3650} step={1}
                  value={cashback.expirationDays}
                  onChange={event => setCashback(old => ({
                    ...old, expirationDays: Number(event.target.value)
                  }))} />
              </>}
              <small>Opcional. Desligado = cashback sem vencimento. O prazo começa quando o
                crédito é gerado e não altera créditos já concedidos.</small>
            </div>
            <p style={{ fontSize: 12, color: "var(--muted-foreground)", margin: 0 }}>
              O crédito é concedido apenas em vendas concluídas vinculadas a cliente cadastrado,
              e estornado se a venda for cancelada. O cliente pode usar até o limite percentual configurado, respeitando o valor da compra.
              Cashback da loja é separado dos créditos da Nota Fiscal Paulista.
            </p>
            {cashbackFeedback && <p className="feedback-success" role="status">{cashbackFeedback}</p>}
            <button className="primary-button" disabled={cashbackSaving}
              onClick={() => void saveCashback()}>
              {cashbackSaving ? "Salvando..." : "Salvar regras de cashback"}
            </button>
          </div>
        </section>
        <FiscalSettingsPanel />
        <BankConnectionsSettings />
        <section className="card">
          <div className="card-header"><h2>Conta</h2></div>
          <div className="card-body"><p style={{ color: "var(--muted-foreground)", fontSize: 13 }}>Email: {form.email}</p><button className="outline-button" onClick={onLogout}>Sair da conta</button></div>
        </section>
      </div>
    </AdminLayout>
  );
}

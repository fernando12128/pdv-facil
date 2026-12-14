# Integração de pagamentos do PDV Fácil: TEF / POS

## Status atual (07/12/2026)
- O operador escolhe **Dinheiro, Crédito, Débito ou Pix** e, para os três últimos, uma maquininha ativa cadastrada no Financeiro.
- **Ainda NÃO existe uma conexão com o terminal real.** O valor não é transmitido automaticamente e nenhum retorno de autorização é recebido pela API.
- O modal de pagamento instrui a realizar a cobrança manual no equipamento e conferir a aprovação nele. Só depois o operador confirma manualmente no sistema.
- A venda guarda a **regra de maquininha**, nome do adquirente e o modo `TERMINAL_CONFIRMED_BY_OPERATOR`. Isto **não equivale a uma autorização bancária automática**.
- Depois que a venda é registrada, o operador pode optar por **Cupom fiscal** ou **Nota fiscal**, com os dois documentos ainda sem emissão nesta fase.
- Nenhum código desta implementação deve mostrar "TEF aprovado" ou "pagamento aprovado pela API" até receber e validar um retorno genuíno de um provedor.

## Integração real (próxima etapa)
1. Identificar a marca, modelo, protocolo e serviço de integração (ex.: Stone Connect 2.0, Stone TEF + pinpad, SiTef ou PayGo).
2. Verificar credenciamento comercial/API, conta de desenvolvimento, equipamento de teste e suporte do adquirente.
3. Criar `PaymentAttempt` multiempresa, ligado ao caixa, itens/total e maquininha, com uma referência/idempotência única.
4. Fluxo de estados: `CREATED → SENT_TO_TERMINAL → WAITING_CUSTOMER → AUTHORIZED/DECLINED/CANCELLED/EXPIRED/UNKNOWN`.
5. Consultar/reconciliar estados incertos e validar assinaturas de webhooks ou respostas de terminal. Nunca presumir aprovado após timeout.
6. Permitir finalizar a venda **somente após autorização verificada no servidor** quando a integração TEF estiver habilitada.
7. Desenvolver cancelamento/estorno e reconciliação de pagamentos para casos de falha entre autorização e conclusão da venda.
8. Fazer testes end-to-end com equipamento/provedor de homologação. Nunca armazenar número completo de cartão, CVV ou PIN no PDV.

Documentação dos fornecedores:
- Stone TEF e fluxo da transação: https://tefdoc.stone.com.br/reference/vis%C3%A3o-geral
- Stone Connect 2.0: https://ajuda.stone.com.br/connect-20

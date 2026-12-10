# PDV Fácil · Cashback da própria loja

## Funcionalidade inicial
- Em **Configurações → Cashback da loja**, o proprietário/gerente pode ativar ou desativar o programa e escolher o percentual de 0 a 100%, com até duas casas decimais.
- O programa vem desligado por padrão. A alteração não recalcula vendas anteriores.
- Após a cobrança, vendas `COMPLETED` com `customerId` cadastrado geram crédito, calculado **sobre o total pago com desconto**, arredondado uma vez em centavos.
- Os créditos são criados na MESMA transação da venda, com `CashbackCredit.saleId` único, evitando duplicações por repetição/retry.
- Cancelamento marca o crédito como `REVERSED` e o saldo calculado exclui os revertidos.
- A loja mantém suas próprias regras e créditos, sem vazamento entre empresas.
- O operador pode visualizar saldo de cashback do cliente no passo de identificação e o valor estimado a ganhar.
- O registro de saldo é histórico de fidelidade e **não equivale a pagamento ou a créditos governamentais da Nota Fiscal Paulista**.

## Ainda não implementado
- **Resgate/uso dos créditos em pagamentos.** Nunca permitir descontar cashback da venda até modelar pagamentos mistos, estornos, despesas e reconciliação com segurança.
- Validade, expiração e limites de cashback.
- Política de adesão/comunicação ao cliente e termos de uso.
- Histórico visual detalhado e relatórios contábeis de provisão/obrigação da loja.
- Bloqueio automatizado de contas suspeitas e antifraude.

## Homologação
1. Deixar cashback desativado; vender para cliente cadastrado; verificar ausência de crédito.
2. Ativar 5%; vender R$ 100,00 (sem desconto) para cliente cadastrado; verificar R$ 5,00 de crédito.
3. Repetir mesma chamada com a mesma chave de idempotência; o saldo não pode dobrar.
4. Vender sem cliente e confirmar ausência de cashback.
5. Cancelar a venda do item 2; conferir que os R$ 5,00 foram revertidos.
6. Alterar percentual e confirmar que créditos antigos não mudam.
7. Conferir que um mercado não enxerga o saldo de outro.

**Implementação atual não possui resgate**; exibir sempre que o saldo é informativo e indisponível para pagamento.

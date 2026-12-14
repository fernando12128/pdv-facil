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

## Validade opcional de cashback (14/12/2026)
- Em **Configurações → Cashback da loja**, a empresa ativa **Definir validade para novos créditos** e seleciona um prazo de **1 a 3650 dias**. A opção é desligada por padrão.
- Cada crédito recebe `expiresAt` quando é gerado. O vencimento ocorre após o número de dias configurado, contados a partir do momento da concessão (períodos de 24 horas).
- Mudanças na configuração **não alteram retroativamente** os créditos existentes. Sem prazo configurado, novos créditos têm `expiresAt = null` e não vencem.
- Crédito vencido permanece no histórico para auditoria, mas é excluído do saldo utilizável. O backend bloqueia resgates de créditos expirados, inclusive quando a API é chamada diretamente.
- O saldo do cliente informa `availableCents`, `expiredCents` e `nextExpirationAt`, e o caixa apresenta a data do próximo vencimento.
- No resgate, primeiro são consumidos os créditos com vencimento mais próximo; créditos sem vencimento são consumidos por último.
- Testes cobrem habilitação/desabilitação, prazo inválido, crédito gerado com data, não retroatividade e tentativa de gastar crédito vencido.

## Limite máximo de uso definido pelo estabelecimento (11/12/2026)
- O administrador configura **duas porcentagens independentes**:
  1. **Acúmulo**: quanto a compra gera em cashback (% sobre o valor pago).
  2. **Resgate por compra**: quanto do **valor da compra, após descontos comuns e antes do cashback**, pode ser abatido com créditos.
- O cliente pode gastar até o menor valor entre saldo disponível, teto percentual da compra e total da compra menos R$ 0,01.
- Exemplo: saldo R$ 10,00, compra R$ 30,00 e teto 33% → pode utilizar até R$ 9,90. Com teto 33,34% (ou maior), pode utilizar os R$ 10,00, pagando R$ 20,00.
- Exemplo: saldo R$ 100,00, compra R$ 30,00 e teto 33% → pode utilizar até R$ 9,90; o saldo restante continua com o cliente.
- Também permanece o limite de R$ 0,01 mínimo de pagamento externo, independentemente do percentual. O cálculo arredonda o teto **para baixo ao centavo**, para nunca exceder a porcentagem.
- Um limite de 0% bloqueia resgates, mas não precisa desligar acúmulo. Empresas já cadastradas começam com teto de 100%, para preservar o comportamento anterior até a loja alterar as regras.
- O servidor consulta a configuração do estabelecimento na mesma transação que valida e consome saldo; alterar o percentual não apaga créditos históricos.
- O percentual NÃO incide sobre os créditos acumulados; o saldo é um teto absoluto adicional.

## Resgate de créditos (11/12/2026)
- Na etapa **Cliente da loja?**, depois de selecionar um cadastro com saldo, o operador encontra o total disponível, o botão **Usar máximo** e um campo para resgate parcial.
- O resgate reduz o total cobrado, como **desconto comercial**. O operador paga apenas o restante, com a forma de pagamento normal.
- A venda registra `cashbackUsedCents`; os lançamentos `CashbackUsage` vinculam a venda ao crédito consumido, em FIFO por data, preservando trilha de auditoria.
- O servidor valida o saldo e consome créditos **na mesma transação** de venda/estoque, protegendo contra duplo resgate ou uso acima do saldo.
- É exigido pagamento restante de pelo menos R$ 0,01; resgate de 100% ficará para quando suportarmos vendas totalmente pagas com crédito e todos os cenários financeiros.
- Reenvio com chave de idempotência não cria novos resgates.
- Cancelar uma venda que consumiu créditos devolve o saldo utilizado e estorna o cashback gerado por aquela venda.
- Para evitar saldo negativo retroativo, cancelar uma venda que GEROU crédito já utilizado é bloqueado. Primeiro se deve cancelar a venda que o consumiu.
- A opção de desativar novas concessões não apaga os saldos já adquiridos.
- O fiscal ainda está apenas em preparação. Antes de emissão real, validar o tratamento tributário dos descontos gerados por cashback com a contabilidade.

## Ainda não implementado
- Pagamento integral com cashback (sem pagamento externo).
- Validade e expiração dos créditos, aprovação de gerente, limites de resgate por campanha, antifraude e termos.
- Relatórios de passivo e conciliação de créditos para demonstrações financeiras.

## Homologação
1. Deixar cashback desativado; vender para cliente cadastrado; verificar ausência de crédito.
2. Ativar 5%; vender R$ 100,00 (sem desconto) para cliente cadastrado; verificar R$ 5,00 de crédito.
3. Repetir mesma chamada com a mesma chave de idempotência; o saldo não pode dobrar.
4. Nova venda de R$ 20,00 com R$ 0,60 de cashback utilizado: cobrar R$ 19,40, registrar o resgate e gerar cashback apenas sobre o valor pago.
5. Cancelar essa segunda venda e verificar devolução do resgate e estorno do novo benefício.
6. Vender sem cliente e confirmar ausência de cashback.
7. Cancelar a venda do item 2; conferir que os R$ 5,00 foram revertidos.
8. Alterar percentual e confirmar que créditos antigos não mudam.
9. Conferir que um mercado não enxerga o saldo de outro.

**Resgate disponível apenas como desconto parcial**; o operador deve confirmar separadamente o recebimento do valor restante. Não há autorização TEF automática.

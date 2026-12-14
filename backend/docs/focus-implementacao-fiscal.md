# PDV Fácil | Fechamento do módulo fiscal via Focus NFe

## Entrega atual (08/12/2026)
A integração fiscal está em **PREPARAÇÃO**. O PDV **não emite** documentos, **não assina** XML, **não transmite** à SEFAZ e **não dispõe de DANFE/DANFC-e fiscal**. As vendas continuam operacionais; a seleção de Nota fiscal / Cupom fiscal após a venda só registra a intenção.

Entregue:
- Cadastro do emitente, dados tributários básicos de produto, simulação local.
- Seleção pós-venda NF-e (55) ou NFC-e (65), inclusive destinatário não cadastrado.
- `FiscalDocument`: registro por venda com `reference` imutável (formato `pdv<uuid-sem-hifens>`) e `status=PREPARING`.
- `GET /fiscal/readiness`: campos cadastrais e de produtos ausentes, requisitos externos, contagem de solicitações. `readyToIssue=false` explicitamente.
- `GET /fiscal/documents` (admin) e `GET /fiscal/documents/:saleId`: rastreamento interno de documentos e isolamento entre empresas.
- `backend/src/lib/focusNfe.ts`: transporte REST com URL fixa de HOMOLOGAÇÃO, autenticação Basic e token exclusivo por CNPJ. Escritas são **bloqueadas por padrão** e não há rota que as invoque.

## Próximas entregas, necessárias antes da emissão real
1. **Onboarding de emitente**: conta Focus, CNPJ real, certificado A1 no painel Focus, token de homologação por empresa; credenciamento NF-e/NFC-e por UF, CSC/ID CSC se exigido, série/numeração. Não receber certificado ou senha no código/frontend.
2. **Modelagem tributária**: revisar com contador regras e parâmetros por empresa/produto, CST/CSOSN, CFOP, NCM/CEST, ICMS, PIS, COFINS e mudanças tributárias vigentes, frete, descontos, destinatário e totais. Campos existentes são insuficientes para um XML completo.
3. **Construção do payload Focus**: converter venda e cadastros em JSON completo de NF-e/NFC-e; bloquear emissão com campos inconsistentes; testes unitários com exemplos homologados para o estado e regime tributário reais.
4. **Emissão transacional**: fila/outbox com referência única imutável, estados `PREPARING/SENDING/PENDING/AUTHORIZED/REJECTED/UNKNOWN`, tentativas idempotentes, consulta de situações incertas antes de reenviar.
5. **Retorno e monitoramento**: NF-e assíncrona, NFC-e síncrona conforme documentação. Webhooks assinados/autenticados segundo o mecanismo publicado e consultas como contingência, atualização idempotente, logs sem segredos.
6. **Documentos**: recuperar e armazenar XML autorizado, chave, protocolos e DANFE/DANFC-e; impressão térmica e reimpressão, entrega ao cliente, backups e retenção conforme exigência fiscal.
7. **Eventos fiscais**: cancelamento com justificativa e prazos aplicáveis, inutilização de numeração, cartas de correção NF-e quando aplicáveis, tratamento de rejeições.
8. **Contingência**: política por UF e modelo, emissão offline quando aplicável à NFC-e, numeração/filas e reconciliação, sem criar notas duplicadas.
9. **Homologação e ativação**: testes reais com CNPJ e A1, revistos pela contabilidade; teste de autorização, rejeição, indisponibilidade, cancelamento, reenvio, estorno e impressão. Produção exige chave e liberação **separadas**, permissões e confirmação expressa.

## Configuração segura da camada Focus (apenas back-end)
`FOCUS_HOMOLOGATION_TOKENS_JSON`: JSON que mapeia CNPJ de 14 dígitos para token de homologação; **não commitar**, inserir no gerenciador de segredos do deploy. Exemplo de **formato com placeholders, sem credenciais reais**:

`{"12345678000195":"TOKEN-DE-HOMOLOGACAO-EXEMPLO"}`

`FOCUS_HOMOLOGATION_WRITES_ENABLED` fica ausente ou `false` por padrão. **Não ativar** até que o payload e a segurança de emissão estejam concluídos; ativar flag isolada não cria rota de envio. Nenhum token pode ser exposto em respostas ou registros de log.

Ambientes e autenticação:
- Produção: `https://api.focusnfe.com.br/v2/`
- Homologação: `https://homologacao.focusnfe.com.br/v2/`
- Basic Auth com token da empresa como usuário, senha em branco.
- NFC-e: `POST /nfce?ref=...`, `GET /nfce/{ref}`, `DELETE /nfce/{ref}`.
- NF-e: `POST /nfe?ref=...`, `GET /nfe/{ref}`, `DELETE /nfe/{ref}`.

## Referências oficiais
- https://doc.focusnfe.com.br/docs/como-cadastrar-uma-empresa
- https://doc.focusnfe.com.br/docs/nfce-operacoes-disponiveis-na-api
- https://doc.focusnfe.com.br/docs/operacoes-disponiveis-na-api
- https://doc.focusnfe.com.br/reference/autenticacao
- https://doc.focusnfe.com.br/reference/referencia
- https://doc.focusnfe.com.br/docs/webhooks
- https://doc.focusnfe.com.br/docs/nfce-requisitos-de-credenciamento

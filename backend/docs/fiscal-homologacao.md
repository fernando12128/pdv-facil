# PDV Fácil: plano de homologação NF-e / NFC-e

## O que já pode ser testado sem certificado e sem Focus NFe
- Cadastro fiscal do emitente e validações de CNPJ.
- Dados fiscais no cadastro de produtos (NCM, CEST, CFOP, CST/CSOSN e origem).
- Em **Vendas**, simulação **local** de dados básicos de NF-e (modelo 55), incluindo destinatário.
- Prévia de comprovante **não fiscal**. Nenhum XML assinado ou documento fiscal é gerado.
- Testes automatizados do backend garantem que a rota de simulação não transmite à SEFAZ e isola vendas entre empresas.

## Para testes reais de emissão em homologação
1. Criar uma conta de desenvolvimento na Focus NFe e cadastrar o CNPJ **real** do emitente.
2. Solicitar autorização do estabelecimento para testes com seus dados e seu certificado digital **A1** válido.
3. Vincular o A1 no painel seguro da Focus NFe, com a senha no fluxo próprio da Focus, nunca em logs ou repositório.
4. Configurar NF-e (modelo 55) ou NFC-e (modelo 65) no ambiente de **homologação**, inclusive série e numeração de teste, conforme regras da UF.
5. Obter o **token de homologação da empresa**; não usar token de produção. Nunca armazená-lo no frontend.
6. Validar tributação e destinatário com a contabilidade. Itens e emitente do cadastro atual ainda **não são um payload fiscal completo**.
7. Desenvolver o conector HTTPS no backend, com identidade única por documento, fila/status, retentativas seguras, consulta do estado final, armazenamento de XML, DANFE e logs sem informações sensíveis.
8. Só então transmitir um documento de homologação. Documentos autorizados em homologação **não têm valor fiscal**.

## API Focus NFe (consulta em 30/11/2026)
- Homologação: `https://homologacao.focusnfe.com.br/v2/`.
- Emissão NF-e: `POST /nfe?ref={referencia-unica}`; assíncrona por padrão.
- Consulta NF-e: `GET /nfe/{ref}`.
- Autenticação Basic: token de homologação como usuário, senha em branco.
- Fontes: https://doc.focusnfe.com.br/docs/operacoes-disponiveis-na-api
  e https://doc.focusnfe.com.br/docs/como-cadastrar-uma-empresa

## Limites de segurança
- NÃO aceitar upload de certificado A1 nem token fiscal nesta fase.
- NÃO realizar chamadas à Focus com token de produção.
- NÃO tratar simulação local como autorização, mesmo quando todos os campos básicos estão preenchidos.
- A1 é diferente de A3: A3 não pode simplesmente ser enviado como arquivo PFX para a Focus.

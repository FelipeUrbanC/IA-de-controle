# Assistente Financeiro de IA via WhatsApp

Assistente em **Node.js + TypeScript** integrado à **WhatsApp Cloud API (Meta)**, **Google Gemini API (`@google/genai`)** e **Google Planilhas** para controle automático de lucros e gastos.

## Funcionalidades

- **Entrada Multimodal via WhatsApp:**
  - **Áudios:** transcreve e extrai um ou mais lançamentos (ex.: *"Gastei 45 no almoço no pix e recebi 300 de um serviço"*).
  - **Texto:** registro rápido de gastos/lucros ou consulta de resumo.
  - **Fotos de comprovantes:** leitura direta de comprovantes Pix, notas fiscais e recibos.
  - **PDFs de pagamentos e extratos de cartão:** extrai múltiplos lançamentos de faturas/extratos em uma única operação.
- **Gravação Direta + Resumo com IDs:**
  - Grava os lançamentos imediatamente na planilha e responde no WhatsApp com o resumo detalhado e o ID único (`TX-...`) de cada item.
- **Correções e Exclusões por Referência:**
  - Se algo foi registrado errado, basta **responder diretamente a mensagem do resumo no WhatsApp** (em texto ou áudio) ou citar o ID (ex.: *"o item 2 foi 45,90"* ou *"apaga o TX-1234AB"*). O sistema atualiza ou remove a linha correspondente na planilha.
- **Abas Automáticas no Google Planilhas:**
  - `Lancamentos`: criada automaticamente com cabeçalho (`ID`, `Data`, `Tipo`, `Categoria`, `Descricao`, `Valor`, `Forma_Pagamento`, `Origem`, `Observacoes`, `Mensagem_Resumo_ID`, `Criado_Em`).
  - `Resumo`: criada automaticamente com fórmulas de `Total Lucros`, `Total Gastos`, `Saldo Geral` e `Qtd. Lançamentos`.

## Pré-requisitos e Configuração

1. **Instalar dependências (já realizado se clonado localmente):**
   ```powershell
   npm install
   ```

2. **Criar `.env` a partir do `.env.example`:**
   ```powershell
   Copy-Item .env.example .env
   ```

3. **Configurar Google Planilhas (Service Account):**
   - No Google Cloud Console, ative a **Google Sheets API**.
   - Crie uma **Service Account**, gere uma chave JSON e salve em `credentials/service-account.json`.
   - **Importante:** Abra a sua planilha ([link](https://docs.google.com/spreadsheets/d/1ShoJwR6NdfMR62bHKXpp-7ZPPkAzE4QAGLhdUmRsS2k/edit)), clique em **Compartilhar** e adicione o e-mail da Service Account (`client_email` do JSON) com permissão de **Editor**.

4. **Configurar Google Gemini API:**
   - Gere sua chave no Google AI Studio e preencha `GEMINI_API_KEY` no `.env`.

5. **Configurar WhatsApp Cloud API (Meta for Developers):**
   - Crie um app do tipo Business com o produto **WhatsApp**.
   - Copie `WHATSAPP_ACCESS_TOKEN` e `WHATSAPP_PHONE_NUMBER_ID` para o `.env`.
   - Defina um `WHATSAPP_VERIFY_TOKEN` no `.env`.
   - Para testar localmente, exponha a porta `3000` com `ngrok http 3000` ou Cloudflare Tunnel e cadastre a URL `https://<seu-tunel>/webhook` no painel da Meta (assinando o campo `messages`).

## Comandos

```powershell
# Rodar em desenvolvimento (com hot reload)
npm run dev

# Compilar TypeScript
npm run build

# Executar testes unitários
npm test

# Rodar versão compilada
npm start
```

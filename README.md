# Assistente Financeiro de IA via WhatsApp

Assistente em **Node.js + TypeScript** integrado à **WhatsApp Cloud API (Meta)**, **Google Gemini API (`@google/genai`)** e **Google Planilhas** para controle automático de lucros e gastos.

## Funcionalidades

- **Entrada Multimodal via WhatsApp:**
  - **Áudios:** transcreve e extrai um ou mais lançamentos (ex.: *"Gastei 45 no almoço no pix e recebi 770 no consultório"*).
  - **Texto:** registro rápido de gastos/lucros ou consulta de resumo mensal/geral.
  - **Fotos de comprovantes:** leitura direta de comprovantes Pix, notas fiscais e recibos.
  - **PDFs de pagamentos e extratos de cartão:** extrai múltiplos lançamentos de faturas/extratos em uma única operação.
- **Roteamento Híbrido no Gemini (otimizado para a API gratuita):**
  - **Texto e Áudio:** prioriza `gemini-3.5-flash-lite` (rápido e estável) com fallback automático para `gemini-3.8-flash` e `GEMINI_MODEL`.
  - **Imagens e PDFs:** prioriza `gemini-3.8-flash` (maior precisão visual/tabular) com fallback automático para `GEMINI_MODEL` e `gemini-3.5-flash-lite`.
- **Gravação Direta + Correções por Referência:**
  - Grava os lançamentos imediatamente na planilha e responde no WhatsApp com o resumo detalhado e o ID único (`TX-...`) de cada item.
  - Para corrigir ou apagar, basta **responder diretamente à mensagem do resumo** (em texto ou áudio) ou citar o ID (ex.: *"o item 2 foi 45,90"* ou *"apaga o TX-1234AB"*).
- **Planilha Organizada em 3 Abas (criação e formatação automáticas):**
  - `Lancamentos`: histórico completo (`ID | Data | Tipo | Categoria | Descricao | Valor | Forma_Pagamento | Origem | Observacoes | Mensagem_Resumo_ID | Criado_Em`).
  - `Resumo`: painel dinâmico do **mês atual** (`=TEXT(TODAY();"mm/yyyy")`), com totais, saldo e quebra por categoria (incluindo `Funcionários` e `Pensão`).
  - `Livro_Mensal`: livro de contas consolidado **mês a mês** (`Mês/Ano`, `Total Lucros`, `Total Gastos`, `Saldo do Mês`, `Qtd.`, e todas as categorias de gasto).
- **Modo Multi-Usuário (`USER_CONFIGS`):**
  - Permite usar **1 único servidor no Render e 1 único número da Meta** para atender múltiplos usuários/clientes, onde cada número grava na **própria planilha** e consome a **própria `GEMINI_API_KEY` gratuita** (com casamento automático do 9º dígito brasileiro).

---

## Passo a Passo Rápido de Configuração (Produção 24/7 Gratuita)

### 1. Google Planilhas e Service Account
1. Crie uma planilha no Google Sheets e copie o **ID** dela (código na URL entre `/d/` e `/edit`).
2. No [Google Cloud Console](https://console.cloud.google.com/):
   - Ative a **Google Sheets API**.
   - Em **IAM e administrador > Contas de serviço**, crie uma conta, vá em **Chaves > Adicionar chave > JSON**.
3. Abra a planilha > **Compartilhar** > adicione o `client_email` do JSON como **Editor**.

### 2. Google Gemini API
1. Gere sua chave gratuita no [Google AI Studio](https://aistudio.google.com/) (`GEMINI_API_KEY`).

### 3. Meta for Developers (WhatsApp)
1. Crie um App em [developers.facebook.com](https://developers.facebook.com/) escolhendo **Conectar-se com clientes pelo WhatsApp** e preencha os dados da empresa (**País: Brasil**).
2. Em **Configurações do app > Básico**, preencha uma **URL da Política de Privacidade** (`https://...`), salve, e depois vá em **Publicar** no menu esquerdo e clique em **Publicar**.
3. Em **Casos de uso > Conectar-se com clientes pelo WhatsApp > Etapa 1. Experimente**:
   - Anote o **Phone Number ID** e o **WABA ID** (*Identificação da conta do WhatsApp Business*).
   - Em **Destinatário > Gerenciar lista de números de telefone**, adicione e confirme com o código de 5 dígitos os números que receberão respostas do bot.
4. **Token Permanente:** em [business.facebook.com/settings](https://business.facebook.com/settings) > **Usuários > Usuários do sistema**:
   - Crie um usuário **Admin** > **Atribuir ativos** > marque o **App** com **Controle total**.
   - Clique em **Gerar token** > validade **Nunca** > marque **`whatsapp_business_management`** e **`whatsapp_business_messaging`**.

### 4. Deploy no Render + UptimeRobot
1. No [Render](https://dashboard.render.com/), crie um **Web Service** (Free) conectado ao repositório:
   - **Build Command:** `npm install --include=dev && npm run build`
   - **Start Command:** `npm start`
2. Em **Environment**, configure:
   - `WHATSAPP_VERIFY_TOKEN` *(senha de sua escolha)*
   - `WHATSAPP_ACCESS_TOKEN` *(token permanente)*
   - `WHATSAPP_PHONE_NUMBER_ID`
   - `WHATSAPP_API_VERSION` = `v22.0`
   - `WHATSAPP_ALLOWED_NUMBERS` *(números autorizados separados por vírgula — usado se `USER_CONFIGS` estiver vazio)*
   - `GEMINI_API_KEY`
   - `GEMINI_MODEL` = `gemini-3.7-flash`
   - `GOOGLE_SPREADSHEET_ID`
   - `GOOGLE_SHEET_NAME` = `Lancamentos`
   - `GOOGLE_SERVICE_ACCOUNT_JSON` *(conteúdo completo `{ ... }` do JSON da Service Account)*
   - `USER_CONFIGS` *(opcional — veja seção abaixo)*
3. No [UptimeRobot](https://uptimerobot.com/), crie um monitor **HTTP(s)** a cada **5 minutos** apontando para:
   `https://sua-url-do-render.onrender.com/health`

### 5. Ligar o Webhook e Inscrever a WABA (1 única vez)
1. Na Meta (**Etapa 2. Configurar webhooks**):
   - **URL de callback:** `https://sua-url-do-render.onrender.com/webhook`
   - **Verificar token:** o mesmo de `WHATSAPP_VERIFY_TOKEN`.
   - Clique em **Verificar e salvar** e ative (**Assinar**) o campo **`messages`**.
2. Inscreva a WABA no App rodando uma vez no PowerShell:
   ```powershell
   Invoke-RestMethod -Method Post -Uri "https://graph.facebook.com/v22.0/WABA_ID_AQUI/subscribed_apps" -Headers @{ Authorization = "Bearer TOKEN_PERMANENTE_AQUI" }
   ```
   *(Deve retornar `success : True`.)*

---

## Como Configurar Múltiplos Usuários (`USER_CONFIGS`)

Para atender amigos ou clientes usando **1 único servidor no Render** e **1 único número da Meta**, mantendo **planilha e cota do Gemini separadas para cada pessoa**:

1. Cada pessoa cria sua planilha no Google Sheets e compartilha como **Editor** com o mesmo `client_email` da sua Service Account.
2. Cada pessoa gera a própria `GEMINI_API_KEY` gratuita no Google AI Studio.
3. No **Render > Environment**, adicione a variável `USER_CONFIGS` com um JSON em linha única:
   ```json
   [{"name":"Flávio","phones":["5584999525494"],"spreadsheetId":"ID_PLANILHA_1","geminiApiKey":"KEY_GEMINI_1"},{"name":"Cliente 2","phones":["5583981590076"],"spreadsheetId":"ID_PLANILHA_2","geminiApiKey":"KEY_GEMINI_2"}]
   ```
   - O sistema identifica automaticamente variações com e sem o 9º dígito brasileiro.
   - Na primeira mensagem de cada pessoa, a planilha dela já recebe automaticamente as abas `Lancamentos`, `Resumo` e `Livro_Mensal` formatadas.
   - Se precisar reformatar uma planilha manualmente depois, acesse:
     `https://sua-url-do-render.onrender.com/format-sheet?token=SEU_VERIFY_TOKEN&spreadsheetId=ID_DA_PLANILHA`

---

## Desenvolvimento Local

```powershell
# Instalar dependências
npm install

# Rodar em desenvolvimento (hot reload)
npm run dev

# Formatar/atualizar abas da planilha configurada no .env
npm run format-sheet

# Compilar TypeScript
npm run build

# Executar testes unitários
npm test
```

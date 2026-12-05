import express from "express";
import { getEnv } from "./config/env.js";
import { AssistantService } from "./services/assistant.service.js";
import { GeminiService } from "./services/gemini.service.js";
import { SheetsService } from "./services/sheets.service.js";
import { WhatsAppService } from "./services/whatsapp.service.js";

const env = getEnv();
const app = express();
app.use(express.json({ limit: "10mb" }));

const whatsappService = new WhatsAppService();
const geminiService = new GeminiService();
const sheetsService = new SheetsService();
const assistantService = new AssistantService(
  whatsappService,
  geminiService,
  sheetsService
);

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "ia-controle-de-gasto" });
});

app.get("/format-sheet", async (req, res) => {
  const token = req.query["token"];
  if (token !== env.WHATSAPP_VERIFY_TOKEN) {
    res.sendStatus(403);
    return;
  }

  const customSpreadsheetId =
    typeof req.query["spreadsheetId"] === "string"
      ? req.query["spreadsheetId"].trim()
      : "";

  try {
    const targetSheets = customSpreadsheetId
      ? new SheetsService({ spreadsheetId: customSpreadsheetId })
      : sheetsService;
    await targetSheets.formatSpreadsheet();
    res.json({ status: "ok", message: "Planilha formatada e organizada com sucesso!" });
  } catch (err) {
    console.error("Erro ao formatar planilha:", err);
    res.status(500).json({ error: "Falha ao formatar planilha" });
  }
});

// Verificação do Webhook da Meta (WhatsApp Cloud API)
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === env.WHATSAPP_VERIFY_TOKEN) {
    res.status(200).send(challenge);
    return;
  }

  res.sendStatus(403);
});

// Recepção de mensagens e mídias do WhatsApp
app.post("/webhook", (req, res) => {
  res.sendStatus(200);

  const messages = whatsappService.extractIncomingMessages(req.body);
  console.log(`[Webhook] Evento recebido (${messages.length} mensagem(ns))`);
  for (const msg of messages) {
    console.log(`[Webhook] Processando ${msg.type} de ${msg.from} (id=${msg.messageId})`);
    void assistantService.handleIncomingMessage(msg);
  }
});

app.listen(env.PORT, () => {
  console.log(`Assistente financeiro rodando na porta ${env.PORT}`);
});

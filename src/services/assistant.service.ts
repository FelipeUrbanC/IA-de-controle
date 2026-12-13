import {
  findUserConfigByPhone,
  getAllowedNumbers,
  getUserConfigs,
  type UserConfig,
} from "../config/env.js";
import type { MediaAttachment, StoredTransaction } from "../types/finance.js";
import { formatCreatedSummaryMessage, formatCurrencyBRL } from "../utils/formatters.js";
import { GeminiService } from "./gemini.service.js";
import { SheetsService } from "./sheets.service.js";
import { type IncomingWhatsAppMessage, WhatsAppService } from "./whatsapp.service.js";

const SUPPORTED_MEDIA_MIMES = new Set([
  "audio/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/aac",
  "audio/wav",
  "audio/webm",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

export type UserServiceResolver = (user: UserConfig) => {
  gemini: GeminiService;
  sheets: SheetsService;
};

export class AssistantService {
  private processedMessageIds = new Set<string>();
  private geminiCache = new Map<string, GeminiService>();
  private sheetsCache = new Map<string, SheetsService>();

  constructor(
    private whatsapp: WhatsAppService,
    private gemini: GeminiService,
    private sheets: SheetsService,
    private userServiceResolver?: UserServiceResolver
  ) {}

  private resolveServicesForSender(
    senderPhone: string
  ): { gemini: GeminiService; sheets: SheetsService; userLabel: string } | null {
    const userConfigs = getUserConfigs();

    if (userConfigs.length > 0) {
      const matched = findUserConfigByPhone(senderPhone);
      if (!matched) {
        return null;
      }

      if (this.userServiceResolver) {
        return { ...this.userServiceResolver(matched), userLabel: matched.name };
      }

      const geminiKey = matched.geminiApiKey?.trim() || "__default__";
      let geminiSvc = this.geminiCache.get(geminiKey);
      if (!geminiSvc) {
        geminiSvc =
          geminiKey === "__default__" ? this.gemini : new GeminiService(geminiKey);
        this.geminiCache.set(geminiKey, geminiSvc);
      }

      const sheetKey = `${matched.spreadsheetId}::${matched.sheetName ?? ""}`;
      let sheetsSvc = this.sheetsCache.get(sheetKey);
      if (!sheetsSvc) {
        sheetsSvc = new SheetsService({
          spreadsheetId: matched.spreadsheetId,
          sheetName: matched.sheetName,
        });
        this.sheetsCache.set(sheetKey, sheetsSvc);
      }

      return { gemini: geminiSvc, sheets: sheetsSvc, userLabel: matched.name };
    }

    const allowed = getAllowedNumbers();
    if (allowed.length > 0 && !allowed.includes(senderPhone.replace(/\D/g, ""))) {
      return null;
    }

    return { gemini: this.gemini, sheets: this.sheets, userLabel: "Padrão" };
  }

  async handleIncomingMessage(msg: IncomingWhatsAppMessage): Promise<void> {
    if (this.processedMessageIds.has(msg.messageId)) {
      return;
    }
    this.processedMessageIds.add(msg.messageId);
    if (this.processedMessageIds.size > 1000) {
      const oldest = this.processedMessageIds.values().next().value;
      if (oldest) this.processedMessageIds.delete(oldest);
    }

    const resolved = this.resolveServicesForSender(msg.from);
    if (!resolved) {
      console.warn(`Mensagem ignorada de número não autorizado: ${msg.from}`);
      return;
    }
    const { gemini, sheets, userLabel } = resolved;
    console.log(`[Assistant] Atendendo ${msg.from} (perfil: ${userLabel})`);

    await this.whatsapp.markAsRead(msg.messageId);

    if (msg.type === "unsupported") {
      await this.whatsapp.sendTextMessage(
        msg.from,
        "Ainda não suporto esse tipo de mídia. Envie texto, áudio, foto de comprovante ou PDF (comprovante/extrato).",
        msg.messageId
      );
      return;
    }

    try {
      let media: MediaAttachment | undefined;
      if (msg.mediaId && msg.mimeType) {
        media = await this.whatsapp.downloadMedia(msg.mediaId, msg.mimeType);
        if (!SUPPORTED_MEDIA_MIMES.has(media.mimeType)) {
          await this.whatsapp.sendTextMessage(
            msg.from,
            `Formato não suportado (${media.mimeType}). Envie áudio, imagem (JPG/PNG/WEBP) ou PDF.`,
            msg.messageId
          );
          return;
        }
      }

      let referencedTransactions: StoredTransaction[] = [];
      if (msg.quotedMessageId) {
        referencedTransactions = await sheets.findBySummaryMessageId(
          msg.quotedMessageId
        );
      }

      const allTransactions = await sheets.getAllTransactions();

      const analysis = await gemini.analyzeInput({
        text: msg.text ?? msg.caption,
        media,
        referencedTransactions,
        recentTransactions: allTransactions.slice(-15),
      });

      if (analysis.intent === "create_transactions") {
        if (!analysis.transactions || analysis.transactions.length === 0) {
          await this.whatsapp.sendTextMessage(
            msg.from,
            "Não consegui identificar nenhum valor de lucro ou gasto nessa mensagem/arquivo. Pode enviar novamente ou informar em texto/áudio?",
            msg.messageId
          );
          return;
        }

        const saved = await sheets.appendTransactions(
          analysis.transactions,
          analysis.sourceLabel || "WhatsApp"
        );

        const summaryText = formatCreatedSummaryMessage(
          saved,
          analysis.sourceLabel || "WhatsApp"
        );
        const sentMessageId = await this.whatsapp.sendTextMessage(
          msg.from,
          summaryText,
          msg.messageId
        );

        if (sentMessageId) {
          await sheets.attachSummaryMessageId(saved, sentMessageId);
        }
        return;
      }

      if (analysis.intent === "correct_transactions") {
        if (!analysis.corrections || analysis.corrections.length === 0) {
          await this.whatsapp.sendTextMessage(
            msg.from,
            "Entendi que você quer corrigir um lançamento, mas não consegui identificar qual item alterar. Responda diretamente a mensagem do resumo ou informe o ID (ex: TX-1234).",
            msg.messageId
          );
          return;
        }

        const reportLines: string[] = ["*Correções aplicadas na planilha:*", ""];

        for (const corr of analysis.corrections) {
          if (corr.operation === "delete") {
            const deleted = await sheets.deleteTransactionById(corr.targetId);
            if (deleted) {
              reportLines.push(
                `🗑️ *Removido* \`${deleted.id}\`: ${deleted.description} (${formatCurrencyBRL(deleted.amount)})`
              );
            } else {
              reportLines.push(`⚠️ Não encontrei o lançamento \`${corr.targetId}\` para remover.`);
            }
          } else if (corr.operation === "update" && corr.patch) {
            const updated = await sheets.updateTransactionById(
              corr.targetId,
              corr.patch
            );
            if (updated) {
              reportLines.push(
                `✏️ *Atualizado* \`${updated.after.id}\`:\n` +
                  `   • ${updated.after.type} | ${updated.after.description}\n` +
                  `   • ${formatCurrencyBRL(updated.after.amount)} | ${updated.after.category} | ${updated.after.date}`
              );
            } else {
              reportLines.push(`⚠️ Não encontrei o lançamento \`${corr.targetId}\` para atualizar.`);
            }
          }
        }

        await this.whatsapp.sendTextMessage(
          msg.from,
          reportLines.join("\n"),
          msg.messageId
        );
        return;
      }

      if (analysis.intent === "query_summary") {
        const summary = await sheets.getPeriodSummary(analysis.summaryFilterMonth);
        const periodLabel = analysis.summaryFilterMonth
          ? `(${analysis.summaryFilterMonth})`
          : "(Geral)";

        const reply = [
          `*Resumo Financeiro ${periodLabel}*`,
          "",
          `🟢 *Lucros:* ${formatCurrencyBRL(summary.totalLucros)}`,
          `🔴 *Gastos:* ${formatCurrencyBRL(summary.totalGastos)}`,
          `💰 *Saldo:* ${formatCurrencyBRL(summary.saldo)}`,
          `🔵 *Investido ${periodLabel}:* ${formatCurrencyBRL(summary.totalInvestimentos)}`,
          `🏦 *Caixinha Acumulada:* ${formatCurrencyBRL(summary.totalInvestimentosAcumulado)}`,
          `📄 *Lançamentos:* ${summary.count}`,
        ].join("\n");

        await this.whatsapp.sendTextMessage(msg.from, reply, msg.messageId);
        return;
      }

      await this.whatsapp.sendTextMessage(
        msg.from,
        analysis.replyMessage ||
          "Envie um áudio, texto, foto de comprovante ou PDF/extrato para eu registrar na sua planilha!",
        msg.messageId
      );
    } catch (error) {
      console.error("Erro ao processar mensagem:", error);
      await this.whatsapp
        .sendTextMessage(
          msg.from,
          "Ocorreu um erro ao processar sua solicitação. Verifique os logs do servidor ou tente novamente em instantes.",
          msg.messageId
        )
        .catch(() => {});
    }
  }
}

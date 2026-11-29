import { getEnv } from "../config/env.js";
import type { MediaAttachment } from "../types/finance.js";

export interface IncomingWhatsAppMessage {
  messageId: string;
  from: string;
  type: "text" | "audio" | "image" | "document" | "unsupported";
  text?: string;
  mediaId?: string;
  mimeType?: string;
  fileName?: string;
  caption?: string;
  quotedMessageId?: string;
}

export class WhatsAppService {
  private baseUrl: string;
  private accessToken: string;
  private phoneNumberId: string;

  constructor() {
    const env = getEnv();
    this.baseUrl = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}`;
    this.accessToken = env.WHATSAPP_ACCESS_TOKEN;
    this.phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID;
  }

  extractIncomingMessages(payload: unknown): IncomingWhatsAppMessage[] {
    const results: IncomingWhatsAppMessage[] = [];
    const body = payload as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            messages?: Array<{
              id: string;
              from: string;
              type: string;
              context?: { id?: string };
              text?: { body?: string };
              audio?: { id: string; mime_type?: string };
              image?: { id: string; mime_type?: string; caption?: string };
              document?: { id: string; mime_type?: string; filename?: string; caption?: string };
            }>;
          };
        }>;
      }>;
    };

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const msg of change.value?.messages ?? []) {
          const base = {
            messageId: msg.id,
            from: msg.from,
            quotedMessageId: msg.context?.id,
          };

          if (msg.type === "text" && msg.text?.body) {
            results.push({ ...base, type: "text", text: msg.text.body });
          } else if (msg.type === "audio" && msg.audio?.id) {
            results.push({
              ...base,
              type: "audio",
              mediaId: msg.audio.id,
              mimeType: msg.audio.mime_type ?? "audio/ogg",
            });
          } else if (msg.type === "image" && msg.image?.id) {
            results.push({
              ...base,
              type: "image",
              mediaId: msg.image.id,
              mimeType: msg.image.mime_type ?? "image/jpeg",
              caption: msg.image.caption,
            });
          } else if (msg.type === "document" && msg.document?.id) {
            results.push({
              ...base,
              type: "document",
              mediaId: msg.document.id,
              mimeType: msg.document.mime_type ?? "application/pdf",
              fileName: msg.document.filename,
              caption: msg.document.caption,
            });
          } else {
            results.push({ ...base, type: "unsupported" });
          }
        }
      }
    }

    return results;
  }

  async downloadMedia(mediaId: string, fallbackMimeType: string): Promise<MediaAttachment> {
    const metaRes = await fetch(`${this.baseUrl}/${mediaId}`, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });

    if (!metaRes.ok) {
      throw new Error(`Falha ao obter URL da mídia (${metaRes.status})`);
    }

    const metaData = (await metaRes.json()) as { url: string; mime_type?: string };
    const fileRes = await fetch(metaData.url, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });

    if (!fileRes.ok) {
      throw new Error(`Falha ao baixar mídia (${fileRes.status})`);
    }

    const arrayBuffer = await fileRes.arrayBuffer();
    const rawMime = metaData.mime_type ?? fallbackMimeType;
    // Remove parâmetros extras como "; codecs=opus" que podem afetar inlineData
    const cleanMime = rawMime.split(";")[0].trim();

    return {
      buffer: Buffer.from(arrayBuffer),
      mimeType: cleanMime,
    };
  }

  private getBrazilianAlternativeNumber(phone: string): string | null {
    const digits = phone.replace(/\D/g, "");
    // Brasil sem 9º dígito: 55 + DDD (2) + 8 dígitos = 12 dígitos -> tenta inserir '9'
    if (digits.startsWith("55") && digits.length === 12) {
      return `${digits.slice(0, 4)}9${digits.slice(4)}`;
    }
    // Brasil com 9º dígito: 55 + DDD (2) + 9 + 8 dígitos = 13 dígitos -> tenta remover '9'
    if (digits.startsWith("55") && digits.length === 13 && digits[4] === "9") {
      return `${digits.slice(0, 4)}${digits.slice(5)}`;
    }
    return null;
  }

  async sendTextMessage(to: string, body: string, replyToMessageId?: string): Promise<string> {
    const attemptSend = async (recipient: string) => {
      const payload: Record<string, unknown> = {
        messaging_product: "whatsapp",
        to: recipient,
        type: "text",
        text: { body },
      };

      if (replyToMessageId) {
        payload.context = { message_id: replyToMessageId };
      }

      return fetch(`${this.baseUrl}/${this.phoneNumberId}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    };

    let res = await attemptSend(to);
    if (!res.ok) {
      const errBody = await res.text();
      if (res.status === 400 && errBody.includes("131030")) {
        const alt = this.getBrazilianAlternativeNumber(to);
        if (alt) {
          res = await attemptSend(alt);
          if (res.ok) {
            const altData = (await res.json()) as { messages?: Array<{ id: string }> };
            return altData.messages?.[0]?.id ?? "";
          }
          const altErr = await res.text();
          throw new Error(`Erro ao enviar mensagem WhatsApp (${res.status}): ${altErr}`);
        }
      }
      throw new Error(`Erro ao enviar mensagem WhatsApp (${res.status}): ${errBody}`);
    }

    const data = (await res.json()) as { messages?: Array<{ id: string }> };
    return data.messages?.[0]?.id ?? "";
  }

  async markAsRead(messageId: string): Promise<void> {
    await fetch(`${this.baseUrl}/${this.phoneNumberId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
      }),
    }).catch(() => {
      // Ignora erro não-crítico ao marcar como lida
    });
  }
}

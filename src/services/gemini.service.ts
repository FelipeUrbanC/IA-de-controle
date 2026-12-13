import { GoogleGenAI, Type, type Part, type Schema } from "@google/genai";
import { getEnv } from "../config/env.js";
import {
  assistantAnalysisSchema,
  type AssistantAnalysis,
  type MediaAttachment,
  type StoredTransaction,
} from "../types/finance.js";
import { getTodayDateBR } from "../utils/formatters.js";

const ANALYSIS_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    intent: {
      type: Type.STRING,
      enum: ["create_transactions", "correct_transactions", "query_summary", "clarify"],
      description:
        "create_transactions: novos gastos/lucros; correct_transactions: corrigir/alterar/apagar lançamentos citados; query_summary: pedido de resumo/saldo; clarify: mensagem ambígua.",
    },
    sourceLabel: {
      type: Type.STRING,
      description: "Ex: Áudio, Comprovante Pix, Extrato Cartão, PDF Pagamento, Texto.",
    },
    transactions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          date: { type: Type.STRING, description: "Data no formato DD/MM/AAAA" },
          type: { type: Type.STRING, enum: ["Lucro", "Gasto", "Investimento"] },
          category: { type: Type.STRING },
          description: { type: Type.STRING },
          amount: { type: Type.NUMBER, description: "Valor numérico positivo em BRL" },
          paymentMethod: { type: Type.STRING },
          notes: { type: Type.STRING },
        },
        required: ["date", "type", "category", "description", "amount", "paymentMethod"],
      },
    },
    corrections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          targetId: { type: Type.STRING, description: "ID exato do lançamento (ex: TX-1042)" },
          operation: { type: Type.STRING, enum: ["update", "delete"] },
          patch: {
            type: Type.OBJECT,
            properties: {
              date: { type: Type.STRING },
              type: { type: Type.STRING, enum: ["Lucro", "Gasto", "Investimento"] },
              category: { type: Type.STRING },
              description: { type: Type.STRING },
              amount: { type: Type.NUMBER },
              paymentMethod: { type: Type.STRING },
              notes: { type: Type.STRING },
            },
          },
        },
        required: ["targetId", "operation"],
      },
    },
    summaryFilterMonth: {
      type: Type.STRING,
      description: "MM/AAAA caso o usuário peça resumo de um mês específico.",
    },
    replyMessage: {
      type: Type.STRING,
      description: "Resposta curta se intent='clarify'.",
    },
  },
  required: ["intent"],
};

export interface AnalyzeInputParams {
  text?: string;
  media?: MediaAttachment;
  referencedTransactions?: StoredTransaction[];
  recentTransactions?: StoredTransaction[];
}

export class GeminiService {
  private client: GoogleGenAI;
  private model: string;

  constructor(customApiKey?: string) {
    const env = getEnv();
    this.client = new GoogleGenAI({ apiKey: customApiKey || env.GEMINI_API_KEY });
    this.model = env.GEMINI_MODEL;
  }

  async analyzeInput(params: AnalyzeInputParams): Promise<AssistantAnalysis> {
    const today = getTodayDateBR();
    const parts: Part[] = [];

    const referencedBlock =
      params.referencedTransactions && params.referencedTransactions.length > 0
        ? `\nLANÇAMENTOS DO RESUMO CITADO PELO USUÁRIO (use estes IDs se o usuário pedir alteração/exclusão):\n${JSON.stringify(
            params.referencedTransactions.map((t) => ({
              id: t.id,
              date: t.date,
              type: t.type,
              category: t.category,
              description: t.description,
              amount: t.amount,
              paymentMethod: t.paymentMethod,
              notes: t.notes,
            })),
            null,
            2
          )}\n`
        : "";

    const recentBlock =
      params.recentTransactions && params.recentTransactions.length > 0
        ? `\nÚLTIMOS LANÇAMENTOS REGISTRADOS (referência caso o usuário cite um ID ou item recente sem responder a mensagem):\n${JSON.stringify(
            params.recentTransactions.slice(-15).map((t) => ({
              id: t.id,
              date: t.date,
              type: t.type,
              category: t.category,
              description: t.description,
              amount: t.amount,
              paymentMethod: t.paymentMethod,
            })),
            null,
            2
          )}\n`
        : "";

    const systemPrompt = `Você é um assistente financeiro preciso de um médico dono de clínica, que extrai lançamentos de Lucros e Gastos para o Google Planilhas e processa correções solicitadas via WhatsApp.

Data atual (Brasil): ${today}.

REGRAS DE EXTRAÇÃO (intent = "create_transactions"):
1. Áudios, textos, fotos de comprovantes, PDFs de pagamentos e extratos de cartão:
   - Se for um extrato de cartão ou fatura em PDF/imagem com vários itens, extraia TODOS os lançamentos individuais relevantes em "transactions" (ignore linhas de "pagamento de fatura anterior", "saldo anterior" ou "total da fatura" para não duplicar).
   - Classifique "type" estritamente como:
     * "Lucro": entradas, recebimentos, consultas, procedimentos, vendas, salário, pix recebido, reembolso.
     * "Gasto": compras, pagamentos a funcionários, despesas da clínica/pessoais, pensão, taxas.
     * "Investimento": aportes ou depósitos em caixinha/reserva, CDB, Tesouro Direto, ações, FIIs, cripto, poupança, previdência (NÃO classifique investimento como Lucro nem como Gasto).
   - "amount" deve ser sempre número positivo (ex: 129.90), nunca negativo.
   - "date" sempre no formato DD/MM/AAAA. Se não houver data no áudio/texto/comprovante, use ${today}.
   - "category": use exatamente uma destas categorias padrão quando aplicável:
     * Para Gasto: Funcionários (salários, secretária, recepcionista, enfermeiro, diarista, folha, FGTS, benefícios), Pensão (pensão alimentícia), Alimentação, Transporte, Moradia, Saúde, Lazer, Educação, Assinaturas, Compras, Impostos, Outros.
     * Para Lucro: Vendas, Serviços (consultas, procedimentos, atendimentos), Salário, Outros.
     * Para Investimento: Reserva / Caixinha, Renda Fixa, Ações / FIIs, Cripto, Outros.
   - "paymentMethod": Pix, Cartão de Crédito, Cartão de Débito, Dinheiro, Boleto, Transferência ou Não informado.

REGRAS DE CORREÇÃO (intent = "correct_transactions"):
2. Se o usuário responder a um resumo ou pedir para corrigir/alterar/apagar um lançamento já registrado (ex: "o item 2 foi 45 reais", "muda a categoria do TX-1042 para Lazer", "apaga o primeiro lançamento", "era Lucro e não Gasto"):
   - Use intent = "correct_transactions".
   - Mapeie cada alteração para o "targetId" exato presente nos lançamentos citados/recentes.
   - Para edições, use operation = "update" e preencha apenas os campos modificados em "patch".
   - Para exclusões, use operation = "delete".

REGRAS DE CONSULTA (intent = "query_summary"):
3. Se o usuário perguntar quanto gastou, quanto lucrou, qual o saldo ou pedir resumo do mês, use intent = "query_summary" (preencha summaryFilterMonth em MM/AAAA se mencionado).

REGRAS DE ESCLARECIMENTO (intent = "clarify"):
4. Só use "clarify" se a mensagem/mídia for completamente ininteligível ou não tiver relação com finanças nem correções.
${referencedBlock}${recentBlock}`;

    parts.push({ text: systemPrompt });

    if (params.text && params.text.trim()) {
      parts.push({ text: `Mensagem do usuário: ${params.text.trim()}` });
    }

    if (params.media) {
      parts.push({
        inlineData: {
          mimeType: params.media.mimeType,
          data: params.media.buffer.toString("base64"),
        },
      });
    }

    const isVisualDocument =
      params.media !== undefined &&
      (params.media.mimeType.startsWith("image/") ||
        params.media.mimeType === "application/pdf");

    const preferredOrder = isVisualDocument
      ? ["gemini-3.8-flash", this.model, "gemini-3.5-flash-lite"]
      : ["gemini-3.5-flash-lite", "gemini-3.8-flash", this.model];

    const modelsToTry = Array.from(new Set(preferredOrder));
    let lastError: unknown;

    for (const modelName of modelsToTry) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const response = await this.client.models.generateContent({
            model: modelName,
            contents: [{ role: "user", parts }],
            config: {
              responseMimeType: "application/json",
              responseSchema: ANALYSIS_RESPONSE_SCHEMA,
              temperature: 0.1,
            },
          });

          const rawText = response.text;
          if (!rawText) {
            throw new Error("Gemini retornou resposta vazia.");
          }

          console.log(
            `[Gemini] Processado com ${modelName} (${isVisualDocument ? "imagem/PDF" : "texto/áudio"})`
          );
          const parsedJson = JSON.parse(rawText);
          return assistantAnalysisSchema.parse(parsedJson);
        } catch (err) {
          lastError = err;
          const status = (err as { status?: number })?.status;
          if (status === 404) {
            console.warn(`[Gemini] Modelo ${modelName} indisponível (404), tentando próximo.`);
            break;
          }
          const isTransient = status === 503 || status === 429;
          if (!isTransient) {
            throw err;
          }
          console.warn(
            `[Gemini] Modelo ${modelName} indisponível (${status}) na tentativa ${attempt}.`
          );
          if (attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
          }
        }
      }
    }

    throw lastError;
  }
}

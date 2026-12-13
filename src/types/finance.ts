import { z } from "zod";

export const transactionTypeSchema = z.enum(["Lucro", "Gasto", "Investimento"]);
export type TransactionType = z.infer<typeof transactionTypeSchema>;

export const extractedTransactionSchema = z.object({
  date: z
    .string()
    .describe("Data da transação no formato DD/MM/AAAA. Se não informada, usar a data atual."),
  type: transactionTypeSchema.describe(
    "'Lucro' para entradas/receitas/vendas; 'Gasto' para despesas/compras/pagamentos; 'Investimento' para aportes/depósitos em caixinha ou aplicações financeiras."
  ),
  category: z
    .string()
    .describe("Categoria curta (ex: Alimentação, Transporte, Moradia, Saúde, Lazer, Vendas, Serviços, Impostos, Outros)."),
  description: z.string().describe("Descrição clara e concisa do lançamento."),
  amount: z.number().positive().describe("Valor numérico positivo em reais (ex: 45.90)."),
  paymentMethod: z
    .string()
    .describe("Forma de pagamento (ex: Pix, Cartão de Crédito, Cartão de Débito, Dinheiro, Boleto, Transferência, Não informado)."),
  notes: z.string().optional().default("").describe("Observações adicionais relevantes, como estabelecimento, parcelas ou banco."),
});

export type ExtractedTransaction = z.infer<typeof extractedTransactionSchema>;

export const correctionOperationSchema = z.object({
  targetId: z.string().describe("ID exato do lançamento a alterar ou excluir (ex: TX-1042)."),
  operation: z.enum(["update", "delete"]).describe("'update' para editar campos; 'delete' para remover o lançamento."),
  patch: z
    .object({
      date: z.string().optional(),
      type: transactionTypeSchema.optional(),
      category: z.string().optional(),
      description: z.string().optional(),
      amount: z.number().positive().optional(),
      paymentMethod: z.string().optional(),
      notes: z.string().optional(),
    })
    .optional()
    .describe("Campos a atualizar quando operation='update'."),
});

export type CorrectionOperation = z.infer<typeof correctionOperationSchema>;

export const assistantAnalysisSchema = z.object({
  intent: z.enum(["create_transactions", "correct_transactions", "query_summary", "clarify"]),
  sourceLabel: z
    .string()
    .optional()
    .default("Mensagem")
    .describe("Origem identificada (ex: Áudio, Comprovante Pix, Extrato Cartão, PDF Boleto, Texto)."),
  transactions: z.array(extractedTransactionSchema).optional().default([]),
  corrections: z.array(correctionOperationSchema).optional().default([]),
  summaryFilterMonth: z
    .string()
    .optional()
    .describe("Mês/ano no formato MM/AAAA se o usuário pediu resumo de um período específico."),
  replyMessage: z
    .string()
    .optional()
    .describe("Mensagem amigável para esclarecimento quando intent='clarify' ou comentário curto."),
});

export type AssistantAnalysis = z.infer<typeof assistantAnalysisSchema>;

export interface StoredTransaction extends ExtractedTransaction {
  id: string;
  source: string;
  summaryMessageId: string;
  createdAt: string;
  rowNumber: number;
}

export interface MediaAttachment {
  buffer: Buffer;
  mimeType: string;
  fileName?: string;
}

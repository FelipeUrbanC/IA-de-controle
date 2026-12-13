import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatCreatedSummaryMessage } from "../src/utils/formatters.js";
import { AssistantService } from "../src/services/assistant.service.js";
import { normalizeSheetDate } from "../src/services/sheets.service.js";
import { findUserConfigByPhone } from "../src/config/env.js";
import type { StoredTransaction } from "../src/types/finance.js";
import type { IncomingWhatsAppMessage } from "../src/services/whatsapp.service.js";

beforeEach(() => {
  process.env.WHATSAPP_ALLOWED_NUMBERS = "";
  process.env.USER_CONFIGS = "";
});

describe("formatCreatedSummaryMessage", () => {
  it("formata resumo com IDs, totais e instrução de correção", () => {
    const records: StoredTransaction[] = [
      {
        id: "TX-1001A",
        date: "28/11/2026",
        type: "Gasto",
        category: "Alimentação",
        description: "Almoço restaurante",
        amount: 45.9,
        paymentMethod: "Pix",
        notes: "",
        source: "Áudio",
        summaryMessageId: "",
        createdAt: "28/11/2026 16:55:00",
        rowNumber: 2,
      },
      {
        id: "TX-1002B",
        date: "28/11/2026",
        type: "Lucro",
        category: "Serviços",
        description: "Consultoria cliente",
        amount: 500,
        paymentMethod: "Pix",
        notes: "",
        source: "Áudio",
        summaryMessageId: "",
        createdAt: "28/11/2026 16:55:00",
        rowNumber: 3,
      },
      {
        id: "TX-1003C",
        date: "28/11/2026",
        type: "Investimento",
        category: "Renda Fixa",
        description: "Aporte CDB Caixinha",
        amount: 1000,
        paymentMethod: "Pix",
        notes: "",
        source: "Áudio",
        summaryMessageId: "",
        createdAt: "28/11/2026 16:55:00",
        rowNumber: 4,
      },
    ];

    const text = formatCreatedSummaryMessage(records, "Áudio");
    expect(text).toContain("TX-1001A");
    expect(text).toContain("TX-1002B");
    expect(text).toContain("TX-1003C");
    expect(text).toContain("Almoço restaurante");
    expect(text).toContain("Total Lucros");
    expect(text).toContain("Total Gastos");
    expect(text).toContain("Total Investido (Caixinha)");
    expect(text).toContain("responda esta mensagem");
  });
});

describe("normalizeSheetDate", () => {
  it("converte serial numérico do Google Sheets para DD/MM/AAAA", () => {
    expect(normalizeSheetDate(46355)).toBe("29/11/2026");
    expect(normalizeSheetDate(46357)).toBe("01/12/2026");
    expect(normalizeSheetDate("01/12/2026")).toBe("01/12/2026");
  });
});

describe("AssistantService", () => {
  it("grava lançamento direto, envia resumo e vincula o summaryMessageId", async () => {
    const mockRecord: StoredTransaction = {
      id: "TX-9999AA",
      date: "28/11/2026",
      type: "Gasto",
      category: "Transporte",
      description: "Uber centro",
      amount: 24.5,
      paymentMethod: "Cartão de Crédito",
      notes: "",
      source: "Texto",
      summaryMessageId: "",
      createdAt: "28/11/2026 17:00:00",
      rowNumber: 2,
    };

    const whatsappMock = {
      markAsRead: vi.fn().mockResolvedValue(undefined),
      sendTextMessage: vi.fn().mockResolvedValue("wamid.SUMMARY_123"),
      downloadMedia: vi.fn(),
    };

    const geminiMock = {
      analyzeInput: vi.fn().mockResolvedValue({
        intent: "create_transactions",
        sourceLabel: "Texto",
        transactions: [
          {
            date: "28/11/2026",
            type: "Gasto",
            category: "Transporte",
            description: "Uber centro",
            amount: 24.5,
            paymentMethod: "Cartão de Crédito",
            notes: "",
          },
        ],
        corrections: [],
      }),
    };

    const sheetsMock = {
      getAllTransactions: vi.fn().mockResolvedValue([]),
      appendTransactions: vi.fn().mockResolvedValue([mockRecord]),
      attachSummaryMessageId: vi.fn().mockResolvedValue(undefined),
      findBySummaryMessageId: vi.fn().mockResolvedValue([]),
    };

    const assistant = new AssistantService(
      whatsappMock as never,
      geminiMock as never,
      sheetsMock as never
    );

    const msg: IncomingWhatsAppMessage = {
      messageId: "wamid.IN_1",
      from: "5511999999999",
      type: "text",
      text: "Gastei 24,50 de uber no crédito",
    };

    await assistant.handleIncomingMessage(msg);

    expect(sheetsMock.appendTransactions).toHaveBeenCalledTimes(1);
    expect(whatsappMock.sendTextMessage).toHaveBeenCalledTimes(1);
    expect(sheetsMock.attachSummaryMessageId).toHaveBeenCalledWith(
      [mockRecord],
      "wamid.SUMMARY_123"
    );
  });

  it("aplica correção quando o usuário responde ao resumo anterior", async () => {
    const existingRecord: StoredTransaction = {
      id: "TX-9999AA",
      date: "28/11/2026",
      type: "Gasto",
      category: "Transporte",
      description: "Uber centro",
      amount: 24.5,
      paymentMethod: "Cartão de Crédito",
      notes: "",
      source: "Texto",
      summaryMessageId: "wamid.SUMMARY_123",
      createdAt: "28/11/2026 17:00:00",
      rowNumber: 2,
    };

    const whatsappMock = {
      markAsRead: vi.fn().mockResolvedValue(undefined),
      sendTextMessage: vi.fn().mockResolvedValue("wamid.CORR_1"),
      downloadMedia: vi.fn(),
    };

    const geminiMock = {
      analyzeInput: vi.fn().mockResolvedValue({
        intent: "correct_transactions",
        sourceLabel: "Texto",
        transactions: [],
        corrections: [
          {
            targetId: "TX-9999AA",
            operation: "update",
            patch: { amount: 28.0 },
          },
        ],
      }),
    };

    const sheetsMock = {
      findBySummaryMessageId: vi.fn().mockResolvedValue([existingRecord]),
      getAllTransactions: vi.fn().mockResolvedValue([existingRecord]),
      updateTransactionById: vi.fn().mockResolvedValue({
        before: existingRecord,
        after: { ...existingRecord, amount: 28.0 },
      }),
    };

    const assistant = new AssistantService(
      whatsappMock as never,
      geminiMock as never,
      sheetsMock as never
    );

    const msg: IncomingWhatsAppMessage = {
      messageId: "wamid.IN_2",
      from: "5511999999999",
      type: "text",
      text: "Na verdade foi 28 reais",
      quotedMessageId: "wamid.SUMMARY_123",
    };

    await assistant.handleIncomingMessage(msg);

    expect(sheetsMock.findBySummaryMessageId).toHaveBeenCalledWith("wamid.SUMMARY_123");
    expect(sheetsMock.updateTransactionById).toHaveBeenCalledWith("TX-9999AA", {
      amount: 28.0,
    });
    expect(whatsappMock.sendTextMessage).toHaveBeenCalledWith(
      "5511999999999",
      expect.stringContaining("Atualizado"),
      "wamid.IN_2"
    );
  });

  it("roteia cada usuário para sua própria planilha e Gemini Key via USER_CONFIGS", async () => {
    process.env.USER_CONFIGS = JSON.stringify([
      {
        name: "Flávio",
        phones: ["5584999525494"],
        spreadsheetId: "SHEET_FLAVIO",
        geminiApiKey: "KEY_FLAVIO",
      },
      {
        name: "Amigo",
        phones: ["5583981590076"],
        spreadsheetId: "SHEET_AMIGO",
        geminiApiKey: "KEY_AMIGO",
      },
    ]);

    expect(findUserConfigByPhone("558499525494")?.name).toBe("Flávio");
    expect(findUserConfigByPhone("558381590076")?.name).toBe("Amigo");
    expect(findUserConfigByPhone("5511900000000")).toBeNull();

    const whatsappMock = {
      markAsRead: vi.fn().mockResolvedValue(undefined),
      sendTextMessage: vi.fn().mockResolvedValue("wamid.RES_1"),
      downloadMedia: vi.fn(),
    };

    const sheetsFlavio = {
      getAllTransactions: vi.fn().mockResolvedValue([]),
      appendTransactions: vi.fn().mockResolvedValue([]),
      attachSummaryMessageId: vi.fn(),
      findBySummaryMessageId: vi.fn().mockResolvedValue([]),
    };
    const sheetsAmigo = {
      getAllTransactions: vi.fn().mockResolvedValue([]),
      appendTransactions: vi.fn().mockResolvedValue([]),
      attachSummaryMessageId: vi.fn(),
      findBySummaryMessageId: vi.fn().mockResolvedValue([]),
    };
    const geminiStub = {
      analyzeInput: vi.fn().mockResolvedValue({
        intent: "clarify",
        replyMessage: "ok",
      }),
    };

    const assistant = new AssistantService(
      whatsappMock as never,
      geminiStub as never,
      sheetsFlavio as never,
      (user) => ({
        gemini: geminiStub as never,
        sheets: (user.spreadsheetId === "SHEET_AMIGO" ? sheetsAmigo : sheetsFlavio) as never,
      })
    );

    // Mensagem do Amigo sem o 9º dígito deve ir apenas para sheetsAmigo
    await assistant.handleIncomingMessage({
      messageId: "wamid.AMIGO_1",
      from: "558381590076",
      type: "text",
      text: "Oi",
    });
    expect(sheetsAmigo.getAllTransactions).toHaveBeenCalledTimes(1);
    expect(sheetsFlavio.getAllTransactions).not.toHaveBeenCalled();

    // Número desconhecido não chama nenhuma planilha
    await assistant.handleIncomingMessage({
      messageId: "wamid.UNKNOWN_1",
      from: "5511900000000",
      type: "text",
      text: "Oi",
    });
    expect(sheetsAmigo.getAllTransactions).toHaveBeenCalledTimes(1);
    expect(sheetsFlavio.getAllTransactions).not.toHaveBeenCalled();
  });
});

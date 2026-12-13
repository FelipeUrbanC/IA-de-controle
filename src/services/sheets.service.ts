import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { google, type sheets_v4 } from "googleapis";
import { getEnv } from "../config/env.js";
import type { ExtractedTransaction, StoredTransaction } from "../types/finance.js";
import { getNowTimestampBR } from "../utils/formatters.js";

const HEADERS = [
  "ID",
  "Data",
  "Tipo",
  "Categoria",
  "Descricao",
  "Valor",
  "Forma_Pagamento",
  "Origem",
  "Observacoes",
  "Mensagem_Resumo_ID",
  "Criado_Em",
];

const GASTO_CATEGORIES = [
  "Funcionários",
  "Pensão",
  "Alimentação",
  "Transporte",
  "Moradia",
  "Saúde",
  "Lazer",
  "Educação",
  "Assinaturas",
  "Compras",
  "Impostos",
  "Outros",
];

const LUCRO_CATEGORIES = ["Vendas", "Serviços", "Salário", "Outros"];

const INVESTIMENTO_CATEGORIES = [
  "Reserva / Caixinha",
  "Renda Fixa",
  "Ações / FIIs",
  "Cripto",
  "Outros",
];

export function normalizeSheetDate(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 20000) {
    // Serial de data do Google Sheets (epoch 1899-12-30)
    const utcMs = Math.round((raw - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const yyyy = d.getUTCFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }
  return String(raw ?? "");
}

export class SheetsService {
  private sheets: sheets_v4.Sheets;
  private spreadsheetId: string;
  private sheetName: string;
  private initialized = false;
  private numericSheetId: number | null = null;
  private resumoSheetId: number | null = null;
  private livroMensalSheetId: number | null = null;

  constructor(options?: { spreadsheetId?: string; sheetName?: string }) {
    const env = getEnv();
    this.spreadsheetId = options?.spreadsheetId || env.GOOGLE_SPREADSHEET_ID;
    this.sheetName = options?.sheetName || env.GOOGLE_SHEET_NAME;

    const auth = this.createAuthClient(
      env.GOOGLE_SERVICE_ACCOUNT_PATH,
      env.GOOGLE_SERVICE_ACCOUNT_JSON
    );
    this.sheets = google.sheets({ version: "v4", auth });
  }

  private createAuthClient(credentialsPath: string, credentialsJson: string) {
    const scopes = ["https://www.googleapis.com/auth/spreadsheets"];

    if (credentialsJson && credentialsJson.trim()) {
      const parsed = JSON.parse(credentialsJson);
      return new google.auth.GoogleAuth({ credentials: parsed, scopes });
    }

    const resolvedPath = path.resolve(credentialsPath);
    if (!fs.existsSync(resolvedPath)) {
      throw new Error(
        `Arquivo de credenciais Google não encontrado em "${resolvedPath}". Configure GOOGLE_SERVICE_ACCOUNT_PATH ou GOOGLE_SERVICE_ACCOUNT_JSON.`
      );
    }

    return new google.auth.GoogleAuth({ keyFile: resolvedPath, scopes });
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;

    const meta = await this.sheets.spreadsheets.get({
      spreadsheetId: this.spreadsheetId,
    });

    const existingSheets = meta.data.sheets ?? [];
    let mainSheet = existingSheets.find(
      (s) => s.properties?.title === this.sheetName
    );

    const requests: sheets_v4.Schema$Request[] = [];

    if (!mainSheet) {
      requests.push({
        addSheet: {
          properties: {
            title: this.sheetName,
            gridProperties: { frozenRowCount: 1 },
          },
        },
      });
    } else {
      this.numericSheetId = mainSheet.properties?.sheetId ?? null;
    }

    const resumoSheet = existingSheets.find((s) => s.properties?.title === "Resumo");
    if (!resumoSheet) {
      requests.push({
        addSheet: {
          properties: { title: "Resumo" },
        },
      });
    } else {
      this.resumoSheetId = resumoSheet.properties?.sheetId ?? null;
    }

    const livroSheet = existingSheets.find((s) => s.properties?.title === "Livro_Mensal");
    if (!livroSheet) {
      requests.push({
        addSheet: {
          properties: {
            title: "Livro_Mensal",
            gridProperties: { frozenRowCount: 1 },
          },
        },
      });
    } else {
      this.livroMensalSheetId = livroSheet.properties?.sheetId ?? null;
    }

    if (requests.length > 0) {
      const batchRes = await this.sheets.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { requests },
      });

      for (const reply of batchRes.data.replies ?? []) {
        if (reply.addSheet?.properties?.title === this.sheetName) {
          this.numericSheetId = reply.addSheet.properties.sheetId ?? null;
        }
        if (reply.addSheet?.properties?.title === "Resumo") {
          this.resumoSheetId = reply.addSheet.properties.sheetId ?? null;
        }
        if (reply.addSheet?.properties?.title === "Livro_Mensal") {
          this.livroMensalSheetId = reply.addSheet.properties.sheetId ?? null;
        }
      }
    }

    // Verifica cabeçalho da aba principal
    const headerRes = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: `${this.sheetName}!A1:K1`,
    });

    const firstRow = headerRes.data.values?.[0] ?? [];
    if (firstRow.length === 0) {
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${this.sheetName}!A1:K1`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [HEADERS] },
      });
    }

    // Popula fórmulas na aba Resumo e Livro_Mensal caso estejam vazias
    if (!resumoSheet) {
      await this.updateResumoValues();
    }
    if (!livroSheet) {
      await this.updateLivroMensalValues();
    }

    this.initialized = true;

    // Aplica formatação visual automaticamente quando uma planilha nova recebe as abas pela primeira vez
    if (!mainSheet || !resumoSheet || !livroSheet) {
      await this.formatSpreadsheet();
    }
  }

  private async updateResumoValues(): Promise<{
    gastosHeaderRowIndex: number;
    lucrosHeaderRowIndex: number;
    investHeaderRowIndex: number;
    totalRows: number;
  }> {
    const categoriesGasto = GASTO_CATEGORIES;
    const categoriesLucro = LUCRO_CATEGORIES;
    const categoriesInvest = INVESTIMENTO_CATEGORIES;
    const dateExpr = `IF(ISNUMBER('${this.sheetName}'!$B$2:$B);TEXT('${this.sheetName}'!$B$2:$B;"mm/yyyy");RIGHT('${this.sheetName}'!$B$2:$B;7))`;

    const values: Array<Array<string | number>> = [
      ["Resumo Financeiro Mensal", "Valor"],
      ["Mês de Referência", `=TEXT(TODAY();"mm/yyyy")`],
      [
        "Total Lucros (Mês)",
        `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Lucro")*(${dateExpr}=$B$2);'${this.sheetName}'!$F$2:$F;0)))`,
      ],
      [
        "Total Gastos (Mês)",
        `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Gasto")*(${dateExpr}=$B$2);'${this.sheetName}'!$F$2:$F;0)))`,
      ],
      ["Saldo do Mês", "=B3-B4"],
      [
        "Investido no Mês",
        `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Investimento")*(${dateExpr}=$B$2);'${this.sheetName}'!$F$2:$F;0)))`,
      ],
      [
        "Total Acumulado (Caixinha)",
        `=SUMIF('${this.sheetName}'!C:C;"Investimento";'${this.sheetName}'!F:F)`,
      ],
      [
        "Qtd. Lançamentos (Mês)",
        `=ARRAYFORMULA(SUM(IF((${dateExpr}=$B$2)*('${this.sheetName}'!$A$2:$A<>"");1;0)))`,
      ],
      ["", ""],
      ["Gastos por Categoria (Mês)", "Total (R$)"],
      ...categoriesGasto.map((cat) => [
        cat,
        `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Gasto")*('${this.sheetName}'!$D$2:$D="${cat}")*(${dateExpr}=$B$2);'${this.sheetName}'!$F$2:$F;0)))`,
      ]),
      ["", ""],
      ["Lucros por Categoria (Mês)", "Total (R$)"],
      ...categoriesLucro.map((cat) => [
        cat,
        `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Lucro")*('${this.sheetName}'!$D$2:$D="${cat}")*(${dateExpr}=$B$2);'${this.sheetName}'!$F$2:$F;0)))`,
      ]),
      ["", ""],
      ["Caixinha de Investimentos (Acumulado)", "Total (R$)"],
      ...categoriesInvest.map((cat) => [
        cat,
        `=SUMIFS('${this.sheetName}'!F:F;'${this.sheetName}'!C:C;"Investimento";'${this.sheetName}'!D:D;"${cat}")`,
      ]),
    ];

    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: `Resumo!A1:B${values.length}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values },
    });

    const gastosHeaderRowIndex = 9;
    const lucrosHeaderRowIndex = gastosHeaderRowIndex + 2 + categoriesGasto.length;
    const investHeaderRowIndex = lucrosHeaderRowIndex + 2 + categoriesLucro.length;
    return {
      gastosHeaderRowIndex,
      lucrosHeaderRowIndex,
      investHeaderRowIndex,
      totalRows: values.length,
    };
  }

  private colIndexToLetter(colIndexZeroBased: number): string {
    let dividend = colIndexZeroBased + 1;
    let letter = "";
    while (dividend > 0) {
      const modulo = (dividend - 1) % 26;
      letter = String.fromCharCode(65 + modulo) + letter;
      dividend = Math.floor((dividend - modulo) / 26);
    }
    return letter;
  }

  private async updateLivroMensalValues(): Promise<{
    totalRows: number;
    totalCols: number;
  }> {
    const months = [
      "11/2026",
      "12/2026",
      "01/2027",
      "02/2027",
      "03/2027",
      "04/2027",
      "05/2027",
      "06/2027",
      "07/2027",
      "08/2027",
      "09/2027",
      "10/2027",
      "11/2027",
      "12/2027",
    ];

    const headers = [
      "Mês/Ano",
      "Total Lucros",
      "Total Gastos",
      "Saldo do Mês",
      "Investido no Mês",
      "Qtd.",
      ...GASTO_CATEGORIES,
    ];

    const dateExpr = `IF(ISNUMBER('${this.sheetName}'!$B$2:$B);TEXT('${this.sheetName}'!$B$2:$B;"mm/yyyy");RIGHT('${this.sheetName}'!$B$2:$B;7))`;

    const monthRows = months.map((month, idx) => {
      const rowNum = idx + 2;
      const categoryFormulas = GASTO_CATEGORIES.map(
        (cat) =>
          `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Gasto")*('${this.sheetName}'!$D$2:$D="${cat}")*(${dateExpr}=A${rowNum});'${this.sheetName}'!$F$2:$F;0)))`
      );

      return [
        month,
        `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Lucro")*(${dateExpr}=A${rowNum});'${this.sheetName}'!$F$2:$F;0)))`,
        `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Gasto")*(${dateExpr}=A${rowNum});'${this.sheetName}'!$F$2:$F;0)))`,
        `=B${rowNum}-C${rowNum}`,
        `=ARRAYFORMULA(SUM(IF(('${this.sheetName}'!$C$2:$C="Investimento")*(${dateExpr}=A${rowNum});'${this.sheetName}'!$F$2:$F;0)))`,
        `=ARRAYFORMULA(SUM(IF((${dateExpr}=A${rowNum})*('${this.sheetName}'!$A$2:$A<>"");1;0)))`,
        ...categoryFormulas,
      ];
    });

    const lastMonthRow = months.length + 1;
    const totalRow = headers.map((_, colIdx) => {
      if (colIdx === 0) return "TOTAL GERAL";
      const colLetter = this.colIndexToLetter(colIdx);
      return `=SUM(${colLetter}2:${colLetter}${lastMonthRow})`;
    });

    const values = [headers, ...monthRows, totalRow];
    const lastColLetter = this.colIndexToLetter(headers.length - 1);

    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: `Livro_Mensal!A1:${lastColLetter}${values.length}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values },
    });

    return { totalRows: values.length, totalCols: headers.length };
  }

  async formatSpreadsheet(): Promise<void> {
    await this.ensureInitialized();
    const {
      gastosHeaderRowIndex,
      lucrosHeaderRowIndex,
      investHeaderRowIndex,
      totalRows,
    } = await this.updateResumoValues();
    const livroMeta = await this.updateLivroMensalValues();

    if (
      this.numericSheetId === null ||
      this.resumoSheetId === null ||
      this.livroMensalSheetId === null
    ) {
      throw new Error("IDs internos das abas não encontrados.");
    }

    const mainId = this.numericSheetId;
    const resumoId = this.resumoSheetId;
    const livroId = this.livroMensalSheetId;

    const columnWidths = [115, 105, 95, 145, 280, 125, 155, 130, 230, 140, 160];
    const widthRequests: sheets_v4.Schema$Request[] = columnWidths.map((px, idx) => ({
      updateDimensionProperties: {
        range: {
          sheetId: mainId,
          dimension: "COLUMNS",
          startIndex: idx,
          endIndex: idx + 1,
        },
        properties: { pixelSize: px },
        fields: "pixelSize",
      },
    }));

    const requests: sheets_v4.Schema$Request[] = [
      // Congela cabeçalho da aba Lancamentos e aplica filtro automático
      {
        updateSheetProperties: {
          properties: {
            sheetId: mainId,
            gridProperties: { frozenRowCount: 1 },
          },
          fields: "gridProperties.frozenRowCount",
        },
      },
      {
        setBasicFilter: {
          filter: {
            range: {
              sheetId: mainId,
              startRowIndex: 0,
              startColumnIndex: 0,
              endColumnIndex: 11,
            },
          },
        },
      },
      // Estilo do cabeçalho (Lancamentos!A1:K1)
      {
        repeatCell: {
          range: {
            sheetId: mainId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: 11,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.12, green: 0.16, blue: 0.23 },
              horizontalAlignment: "CENTER",
              verticalAlignment: "MIDDLE",
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                bold: true,
                fontSize: 10,
              },
            },
          },
          fields:
            "userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,textFormat)",
        },
      },
      // Limpa fundo/fonte das linhas de dados (A2:K) para nunca herdarem o estilo do cabeçalho
      {
        repeatCell: {
          range: {
            sheetId: mainId,
            startRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: 11,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 1, green: 1, blue: 1 },
              horizontalAlignment: "LEFT",
              verticalAlignment: "MIDDLE",
              textFormat: {
                foregroundColor: { red: 0.1, green: 0.1, blue: 0.1 },
                bold: false,
                fontSize: 10,
              },
            },
          },
          fields:
            "userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,textFormat)",
        },
      },
      // Alinhamento centralizado para ID, Data e Tipo
      {
        repeatCell: {
          range: {
            sheetId: mainId,
            startRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: 3,
          },
          cell: {
            userEnteredFormat: {
              horizontalAlignment: "CENTER",
              verticalAlignment: "MIDDLE",
            },
          },
          fields: "userEnteredFormat(horizontalAlignment,verticalAlignment)",
        },
      },
      // Formatação de moeda BRL na coluna Valor (F)
      {
        repeatCell: {
          range: {
            sheetId: mainId,
            startRowIndex: 1,
            startColumnIndex: 5,
            endColumnIndex: 6,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "CURRENCY", pattern: '"R$" #,##0.00' },
              horizontalAlignment: "RIGHT",
              verticalAlignment: "MIDDLE",
            },
          },
          fields:
            "userEnteredFormat(numberFormat,horizontalAlignment,verticalAlignment)",
        },
      },
      // Coluna Mensagem_Resumo_ID (J) discreta e com CLIP para não vazar
      {
        repeatCell: {
          range: {
            sheetId: mainId,
            startRowIndex: 1,
            startColumnIndex: 9,
            endColumnIndex: 10,
          },
          cell: {
            userEnteredFormat: {
              wrapStrategy: "CLIP",
              textFormat: {
                foregroundColor: { red: 0.55, green: 0.58, blue: 0.63 },
                fontSize: 8,
              },
            },
          },
          fields: "userEnteredFormat(wrapStrategy,textFormat)",
        },
      },
      // Formatação condicional: Lucro (verde) e Gasto (vermelho) na coluna C
      {
        addConditionalFormatRule: {
          index: 0,
          rule: {
            ranges: [
              {
                sheetId: mainId,
                startRowIndex: 1,
                startColumnIndex: 2,
                endColumnIndex: 3,
              },
            ],
            booleanRule: {
              condition: {
                type: "TEXT_EQ",
                values: [{ userEnteredValue: "Lucro" }],
              },
              format: {
                backgroundColor: { red: 0.86, green: 0.99, blue: 0.91 },
                textFormat: {
                  foregroundColor: { red: 0.09, green: 0.4, blue: 0.2 },
                  bold: true,
                },
              },
            },
          },
        },
      },
      {
        addConditionalFormatRule: {
          index: 1,
          rule: {
            ranges: [
              {
                sheetId: mainId,
                startRowIndex: 1,
                startColumnIndex: 2,
                endColumnIndex: 3,
              },
            ],
            booleanRule: {
              condition: {
                type: "TEXT_EQ",
                values: [{ userEnteredValue: "Gasto" }],
              },
              format: {
                backgroundColor: { red: 1, green: 0.89, blue: 0.89 },
                textFormat: {
                  foregroundColor: { red: 0.6, green: 0.11, blue: 0.11 },
                  bold: true,
                },
              },
            },
          },
        },
      },
      {
        addConditionalFormatRule: {
          index: 2,
          rule: {
            ranges: [
              {
                sheetId: mainId,
                startRowIndex: 1,
                startColumnIndex: 2,
                endColumnIndex: 3,
              },
            ],
            booleanRule: {
              condition: {
                type: "TEXT_EQ",
                values: [{ userEnteredValue: "Investimento" }],
              },
              format: {
                backgroundColor: { red: 0.86, green: 0.92, blue: 1 },
                textFormat: {
                  foregroundColor: { red: 0.12, green: 0.25, blue: 0.69 },
                  bold: true,
                },
              },
            },
          },
        },
      },
      ...widthRequests,
      // Larguras e estilos da aba Resumo
      {
        updateDimensionProperties: {
          range: { sheetId: resumoId, dimension: "COLUMNS", startIndex: 0, endIndex: 1 },
          properties: { pixelSize: 275 },
          fields: "pixelSize",
        },
      },
      {
        updateDimensionProperties: {
          range: { sheetId: resumoId, dimension: "COLUMNS", startIndex: 1, endIndex: 2 },
          properties: { pixelSize: 160 },
          fields: "pixelSize",
        },
      },
      // Limpa formatação anterior da aba Resumo antes de reaplicar cabeçalhos dinâmicos
      {
        repeatCell: {
          range: {
            sheetId: resumoId,
            startRowIndex: 0,
            endRowIndex: totalRows + 2,
            startColumnIndex: 0,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 1, green: 1, blue: 1 },
              horizontalAlignment: "LEFT",
              verticalAlignment: "MIDDLE",
              textFormat: {
                foregroundColor: { red: 0.1, green: 0.1, blue: 0.1 },
                bold: false,
                fontSize: 10,
              },
            },
          },
          fields:
            "userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,textFormat)",
        },
      },
      {
        updateDimensionProperties: {
          range: { sheetId: resumoId, dimension: "ROWS", startIndex: 0, endIndex: totalRows },
          properties: { pixelSize: 26 },
          fields: "pixelSize",
        },
      },
      // Cabeçalhos da aba Resumo
      ...[0, gastosHeaderRowIndex, lucrosHeaderRowIndex, investHeaderRowIndex].map((rowIdx) => ({
        repeatCell: {
          range: {
            sheetId: resumoId,
            startRowIndex: rowIdx,
            endRowIndex: rowIdx + 1,
            startColumnIndex: 0,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.12, green: 0.16, blue: 0.23 },
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                bold: true,
                fontSize: 10,
              },
            },
          },
          fields: "userEnteredFormat(backgroundColor,textFormat)",
        },
      })),
      // Mês de Referência (linha 2) destacado
      {
        repeatCell: {
          range: {
            sheetId: resumoId,
            startRowIndex: 1,
            endRowIndex: 2,
            startColumnIndex: 0,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.94, green: 0.96, blue: 0.98 },
              textFormat: { bold: true },
            },
          },
          fields: "userEnteredFormat(backgroundColor,textFormat)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: resumoId,
            startRowIndex: 1,
            endRowIndex: 2,
            startColumnIndex: 1,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              horizontalAlignment: "RIGHT",
            },
          },
          fields: "userEnteredFormat.horizontalAlignment",
        },
      },
      // Moeda BRL nos totais do Resumo (linhas 3 a 7: Lucros, Gastos, Saldo, Investido Mês, Caixinha Acumulada)
      {
        repeatCell: {
          range: {
            sheetId: resumoId,
            startRowIndex: 2,
            endRowIndex: 7,
            startColumnIndex: 1,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "CURRENCY", pattern: '"R$" #,##0.00' },
              horizontalAlignment: "RIGHT",
              textFormat: { bold: true },
            },
          },
          fields: "userEnteredFormat(numberFormat,horizontalAlignment,textFormat)",
        },
      },
      // Destaque azul na linha 7 (Total Acumulado Caixinha)
      {
        repeatCell: {
          range: {
            sheetId: resumoId,
            startRowIndex: 6,
            endRowIndex: 7,
            startColumnIndex: 0,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.86, green: 0.92, blue: 1 },
              textFormat: { foregroundColor: { red: 0.12, green: 0.25, blue: 0.69 }, bold: true },
            },
          },
          fields: "userEnteredFormat(backgroundColor,textFormat)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: resumoId,
            startRowIndex: 7,
            endRowIndex: 8,
            startColumnIndex: 1,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "NUMBER", pattern: "#,##0" },
              horizontalAlignment: "RIGHT",
            },
          },
          fields: "userEnteredFormat(numberFormat,horizontalAlignment)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: resumoId,
            startRowIndex: gastosHeaderRowIndex + 1,
            endRowIndex: totalRows,
            startColumnIndex: 1,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "CURRENCY", pattern: '"R$" #,##0.00' },
              horizontalAlignment: "RIGHT",
            },
          },
          fields: "userEnteredFormat(numberFormat,horizontalAlignment)",
        },
      },
      // Formatação condicional no Saldo do Mês (B5) e valores zero discretos no Resumo
      {
        addConditionalFormatRule: {
          index: 0,
          rule: {
            ranges: [
              { sheetId: resumoId, startRowIndex: 4, endRowIndex: 5, startColumnIndex: 1, endColumnIndex: 2 },
            ],
            booleanRule: {
              condition: { type: "NUMBER_GREATER", values: [{ userEnteredValue: "0" }] },
              format: {
                backgroundColor: { red: 0.86, green: 0.99, blue: 0.91 },
                textFormat: { foregroundColor: { red: 0.09, green: 0.4, blue: 0.2 }, bold: true },
              },
            },
          },
        },
      },
      {
        addConditionalFormatRule: {
          index: 1,
          rule: {
            ranges: [
              { sheetId: resumoId, startRowIndex: 4, endRowIndex: 5, startColumnIndex: 1, endColumnIndex: 2 },
            ],
            booleanRule: {
              condition: { type: "NUMBER_LESS", values: [{ userEnteredValue: "0" }] },
              format: {
                backgroundColor: { red: 1, green: 0.89, blue: 0.89 },
                textFormat: { foregroundColor: { red: 0.6, green: 0.11, blue: 0.11 }, bold: true },
              },
            },
          },
        },
      },
      {
        addConditionalFormatRule: {
          index: 2,
          rule: {
            ranges: [
              { sheetId: resumoId, startRowIndex: gastosHeaderRowIndex + 1, endRowIndex: totalRows, startColumnIndex: 1, endColumnIndex: 2 },
            ],
            booleanRule: {
              condition: { type: "NUMBER_EQ", values: [{ userEnteredValue: "0" }] },
              format: {
                textFormat: { foregroundColor: { red: 0.75, green: 0.78, blue: 0.82 } },
              },
            },
          },
        },
      },
      // Formatação e Layout da aba Livro_Mensal
      {
        updateSheetProperties: {
          properties: {
            sheetId: livroId,
            gridProperties: { frozenRowCount: 1, frozenColumnCount: 1 },
          },
          fields: "gridProperties(frozenRowCount,frozenColumnCount)",
        },
      },
      // Larguras e alturas das linhas do Livro_Mensal
      {
        updateDimensionProperties: {
          range: { sheetId: livroId, dimension: "ROWS", startIndex: 0, endIndex: 1 },
          properties: { pixelSize: 36 },
          fields: "pixelSize",
        },
      },
      {
        updateDimensionProperties: {
          range: {
            sheetId: livroId,
            dimension: "ROWS",
            startIndex: 1,
            endIndex: livroMeta.totalRows - 1,
          },
          properties: { pixelSize: 28 },
          fields: "pixelSize",
        },
      },
      {
        updateDimensionProperties: {
          range: {
            sheetId: livroId,
            dimension: "ROWS",
            startIndex: livroMeta.totalRows - 1,
            endIndex: livroMeta.totalRows,
          },
          properties: { pixelSize: 32 },
          fields: "pixelSize",
        },
      },
      ...[100, 130, 130, 130, 130, 75].map((px, idx) => ({
        updateDimensionProperties: {
          range: { sheetId: livroId, dimension: "COLUMNS", startIndex: idx, endIndex: idx + 1 },
          properties: { pixelSize: px },
          fields: "pixelSize",
        },
      })),
      {
        updateDimensionProperties: {
          range: {
            sheetId: livroId,
            dimension: "COLUMNS",
            startIndex: 6,
            endIndex: livroMeta.totalCols,
          },
          properties: { pixelSize: 115 },
          fields: "pixelSize",
        },
      },
      // Zebrado nas linhas pares do Livro_Mensal
      ...Array.from({ length: livroMeta.totalRows - 2 }, (_, idx) => idx + 1)
        .filter((rowIdx) => rowIdx % 2 === 0)
        .map((rowIdx) => ({
          repeatCell: {
            range: {
              sheetId: livroId,
              startRowIndex: rowIdx,
              endRowIndex: rowIdx + 1,
              startColumnIndex: 1,
              endColumnIndex: livroMeta.totalCols,
            },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.97, green: 0.98, blue: 0.99 },
              },
            },
            fields: "userEnteredFormat.backgroundColor",
          },
        })),
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: livroMeta.totalCols,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.12, green: 0.16, blue: 0.23 },
              horizontalAlignment: "CENTER",
              verticalAlignment: "MIDDLE",
              wrapStrategy: "WRAP",
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                bold: true,
                fontSize: 10,
              },
            },
          },
          fields:
            "userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,wrapStrategy,textFormat)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: 1,
            endRowIndex: livroMeta.totalRows - 1,
            startColumnIndex: 0,
            endColumnIndex: 1,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.95, green: 0.96, blue: 0.98 },
              horizontalAlignment: "CENTER",
              verticalAlignment: "MIDDLE",
              textFormat: { bold: true },
            },
          },
          fields:
            "userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,textFormat)",
        },
      },
      // Destaque verde em Total Lucros (B) e vermelho em Total Gastos (C)
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: 1,
            endRowIndex: livroMeta.totalRows,
            startColumnIndex: 1,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "CURRENCY", pattern: '"R$" #,##0.00' },
              horizontalAlignment: "RIGHT",
              verticalAlignment: "MIDDLE",
              textFormat: {
                foregroundColor: { red: 0.08, green: 0.5, blue: 0.24 },
                bold: true,
              },
            },
          },
          fields:
            "userEnteredFormat(numberFormat,horizontalAlignment,verticalAlignment,textFormat)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: 1,
            endRowIndex: livroMeta.totalRows,
            startColumnIndex: 2,
            endColumnIndex: 3,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "CURRENCY", pattern: '"R$" #,##0.00' },
              horizontalAlignment: "RIGHT",
              verticalAlignment: "MIDDLE",
              textFormat: {
                foregroundColor: { red: 0.72, green: 0.11, blue: 0.11 },
                bold: true,
              },
            },
          },
          fields:
            "userEnteredFormat(numberFormat,horizontalAlignment,verticalAlignment,textFormat)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: 1,
            endRowIndex: livroMeta.totalRows,
            startColumnIndex: 3,
            endColumnIndex: 4,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "CURRENCY", pattern: '"R$" #,##0.00' },
              horizontalAlignment: "RIGHT",
              verticalAlignment: "MIDDLE",
              textFormat: { bold: true },
            },
          },
          fields:
            "userEnteredFormat(numberFormat,horizontalAlignment,verticalAlignment,textFormat)",
        },
      },
      // Destaque azul em Investido no Mês (E)
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: 1,
            endRowIndex: livroMeta.totalRows,
            startColumnIndex: 4,
            endColumnIndex: 5,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "CURRENCY", pattern: '"R$" #,##0.00' },
              horizontalAlignment: "RIGHT",
              verticalAlignment: "MIDDLE",
              textFormat: {
                foregroundColor: { red: 0.12, green: 0.25, blue: 0.69 },
                bold: true,
              },
            },
          },
          fields:
            "userEnteredFormat(numberFormat,horizontalAlignment,verticalAlignment,textFormat)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: 1,
            endRowIndex: livroMeta.totalRows,
            startColumnIndex: 5,
            endColumnIndex: 6,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "NUMBER", pattern: "#,##0" },
              horizontalAlignment: "CENTER",
              verticalAlignment: "MIDDLE",
            },
          },
          fields:
            "userEnteredFormat(numberFormat,horizontalAlignment,verticalAlignment)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: 1,
            endRowIndex: livroMeta.totalRows,
            startColumnIndex: 6,
            endColumnIndex: livroMeta.totalCols,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: "CURRENCY", pattern: '"R$" #,##0.00' },
              horizontalAlignment: "RIGHT",
              verticalAlignment: "MIDDLE",
            },
          },
          fields:
            "userEnteredFormat(numberFormat,horizontalAlignment,verticalAlignment)",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: livroId,
            startRowIndex: livroMeta.totalRows - 1,
            endRowIndex: livroMeta.totalRows,
            startColumnIndex: 0,
            endColumnIndex: livroMeta.totalCols,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.89, green: 0.91, blue: 0.94 },
              textFormat: { bold: true },
            },
          },
          fields: "userEnteredFormat(backgroundColor,textFormat)",
        },
      },
      {
        updateBorders: {
          range: {
            sheetId: livroId,
            startRowIndex: 0,
            endRowIndex: livroMeta.totalRows,
            startColumnIndex: 0,
            endColumnIndex: livroMeta.totalCols,
          },
          top: { style: "SOLID", color: { red: 0.8, green: 0.83, blue: 0.88 } },
          bottom: { style: "SOLID", color: { red: 0.8, green: 0.83, blue: 0.88 } },
          left: { style: "SOLID", color: { red: 0.88, green: 0.9, blue: 0.93 } },
          right: { style: "SOLID", color: { red: 0.88, green: 0.9, blue: 0.93 } },
          innerHorizontal: { style: "SOLID", color: { red: 0.9, green: 0.92, blue: 0.95 } },
          innerVertical: { style: "SOLID", color: { red: 0.9, green: 0.92, blue: 0.95 } },
        },
      },
      {
        addConditionalFormatRule: {
          index: 0,
          rule: {
            ranges: [
              {
                sheetId: livroId,
                startRowIndex: 1,
                endRowIndex: livroMeta.totalRows - 1,
                startColumnIndex: 3,
                endColumnIndex: 4,
              },
            ],
            booleanRule: {
              condition: { type: "NUMBER_GREATER", values: [{ userEnteredValue: "0" }] },
              format: {
                backgroundColor: { red: 0.86, green: 0.99, blue: 0.91 },
                textFormat: {
                  foregroundColor: { red: 0.09, green: 0.4, blue: 0.2 },
                  bold: true,
                },
              },
            },
          },
        },
      },
      {
        addConditionalFormatRule: {
          index: 1,
          rule: {
            ranges: [
              {
                sheetId: livroId,
                startRowIndex: 1,
                endRowIndex: livroMeta.totalRows - 1,
                startColumnIndex: 3,
                endColumnIndex: 4,
              },
            ],
            booleanRule: {
              condition: { type: "NUMBER_LESS", values: [{ userEnteredValue: "0" }] },
              format: {
                backgroundColor: { red: 1, green: 0.89, blue: 0.89 },
                textFormat: {
                  foregroundColor: { red: 0.6, green: 0.11, blue: 0.11 },
                  bold: true,
                },
              },
            },
          },
        },
      },
      // Valores R$ 0,00 em cinza claro nas categorias do Livro_Mensal para destacar gastos reais
      {
        addConditionalFormatRule: {
          index: 2,
          rule: {
            ranges: [
              {
                sheetId: livroId,
                startRowIndex: 1,
                endRowIndex: livroMeta.totalRows - 1,
                startColumnIndex: 6,
                endColumnIndex: livroMeta.totalCols,
              },
            ],
            booleanRule: {
              condition: { type: "NUMBER_EQ", values: [{ userEnteredValue: "0" }] },
              format: {
                textFormat: { foregroundColor: { red: 0.78, green: 0.8, blue: 0.84 } },
              },
            },
          },
        },
      },
    ];

    await this.sheets.spreadsheets.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      requestBody: { requests },
    });
  }

  private generateTransactionId(): string {
    const suffix = crypto.randomBytes(2).toString("hex").toUpperCase();
    const timePart = String(Date.now()).slice(-4);
    return `TX-${timePart}${suffix}`;
  }

  async appendTransactions(
    items: ExtractedTransaction[],
    source: string
  ): Promise<StoredTransaction[]> {
    await this.ensureInitialized();

    const createdAt = getNowTimestampBR();
    const prepared: Omit<StoredTransaction, "rowNumber">[] = items.map((item) => ({
      ...item,
      id: this.generateTransactionId(),
      source,
      summaryMessageId: "",
      createdAt,
    }));

    const rows = prepared.map((item) => [
      item.id,
      item.date,
      item.type,
      item.category,
      item.description,
      item.amount,
      item.paymentMethod,
      item.source,
      item.notes ?? "",
      item.summaryMessageId,
      item.createdAt,
    ]);

    const res = await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: `${this.sheetName}!A:K`,
      valueInputOption: "USER_ENTERED",
      insertDataOption: "OVERWRITE",
      requestBody: { values: rows },
    });

    const updatedRange = res.data.updates?.updatedRange ?? "";
    const startRowMatch = updatedRange.match(/![A-Z]+(\d+):/);
    const startRow = startRowMatch ? Number(startRowMatch[1]) : 2;

    return prepared.map((item, idx) => ({
      ...item,
      rowNumber: startRow + idx,
    }));
  }

  async attachSummaryMessageId(
    records: StoredTransaction[],
    summaryMessageId: string
  ): Promise<void> {
    if (!summaryMessageId || records.length === 0) return;
    await this.ensureInitialized();

    const data: sheets_v4.Schema$ValueRange[] = records.map((record) => ({
      range: `${this.sheetName}!J${record.rowNumber}`,
      values: [[summaryMessageId]],
    }));

    await this.sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      requestBody: {
        valueInputOption: "RAW",
        data,
      },
    });
  }

  async getAllTransactions(): Promise<StoredTransaction[]> {
    await this.ensureInitialized();

    const res = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: `${this.sheetName}!A2:K`,
      valueRenderOption: "UNFORMATTED_VALUE",
    });

    const rows = res.data.values ?? [];
    return rows
      .map((row, idx): StoredTransaction | null => {
        const id = String(row[0] ?? "").trim();
        if (!id) return null;
        const rawType = String(row[2] ?? "");
        const type =
          rawType === "Lucro"
            ? "Lucro"
            : rawType === "Investimento"
              ? "Investimento"
              : "Gasto";
        return {
          id,
          date: normalizeSheetDate(row[1]),
          type,
          category: String(row[3] ?? ""),
          description: String(row[4] ?? ""),
          amount: Number(row[5] ?? 0),
          paymentMethod: String(row[6] ?? ""),
          source: String(row[7] ?? ""),
          notes: String(row[8] ?? ""),
          summaryMessageId: String(row[9] ?? ""),
          createdAt: String(row[10] ?? ""),
          rowNumber: idx + 2,
        };
      })
      .filter((item): item is StoredTransaction => item !== null);
  }

  async findBySummaryMessageId(summaryMessageId: string): Promise<StoredTransaction[]> {
    const all = await this.getAllTransactions();
    return all.filter((item) => item.summaryMessageId === summaryMessageId);
  }

  async updateTransactionById(
    id: string,
    patch: Partial<ExtractedTransaction>
  ): Promise<{ before: StoredTransaction; after: StoredTransaction } | null> {
    const all = await this.getAllTransactions();
    const target = all.find((t) => t.id.toUpperCase() === id.toUpperCase());
    if (!target) return null;

    const updated: StoredTransaction = {
      ...target,
      date: patch.date ?? target.date,
      type: patch.type ?? target.type,
      category: patch.category ?? target.category,
      description: patch.description ?? target.description,
      amount: patch.amount ?? target.amount,
      paymentMethod: patch.paymentMethod ?? target.paymentMethod,
      notes: patch.notes !== undefined ? patch.notes : target.notes,
    };

    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: `${this.sheetName}!A${target.rowNumber}:K${target.rowNumber}`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [
          [
            updated.id,
            updated.date,
            updated.type,
            updated.category,
            updated.description,
            updated.amount,
            updated.paymentMethod,
            updated.source,
            updated.notes ?? "",
            updated.summaryMessageId,
            updated.createdAt,
          ],
        ],
      },
    });

    return { before: target, after: updated };
  }

  async deleteTransactionById(id: string): Promise<StoredTransaction | null> {
    const all = await this.getAllTransactions();
    const target = all.find((t) => t.id.toUpperCase() === id.toUpperCase());
    if (!target || this.numericSheetId === null) return null;

    await this.sheets.spreadsheets.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      requestBody: {
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId: this.numericSheetId,
                dimension: "ROWS",
                startIndex: target.rowNumber - 1,
                endIndex: target.rowNumber,
              },
            },
          },
        ],
      },
    });

    return target;
  }

  async getPeriodSummary(monthFilter?: string): Promise<{
    totalLucros: number;
    totalGastos: number;
    saldo: number;
    totalInvestimentos: number;
    totalInvestimentosAcumulado: number;
    count: number;
  }> {
    const all = await this.getAllTransactions();
    const filtered = monthFilter
      ? all.filter((t) => t.date.endsWith(monthFilter))
      : all;

    const totalLucros = filtered
      .filter((t) => t.type === "Lucro")
      .reduce((sum, t) => sum + t.amount, 0);
    const totalGastos = filtered
      .filter((t) => t.type === "Gasto")
      .reduce((sum, t) => sum + t.amount, 0);
    const totalInvestimentos = filtered
      .filter((t) => t.type === "Investimento")
      .reduce((sum, t) => sum + t.amount, 0);
    const totalInvestimentosAcumulado = all
      .filter((t) => t.type === "Investimento")
      .reduce((sum, t) => sum + t.amount, 0);

    return {
      totalLucros,
      totalGastos,
      saldo: totalLucros - totalGastos,
      totalInvestimentos,
      totalInvestimentosAcumulado,
      count: filtered.length,
    };
  }
}

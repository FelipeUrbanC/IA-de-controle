import { SheetsService } from "../services/sheets.service.js";

async function main() {
  const sheets = new SheetsService();
  await sheets.formatSpreadsheet();
  console.log("Planilha formatada e organizada com sucesso!");
}

main().catch((err) => {
  console.error("Erro ao formatar planilha:", err instanceof Error ? err.message : err);
  process.exit(1);
});

import type { StoredTransaction } from "../types/finance.js";

export function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

export function getTodayDateBR(): string {
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
}

export function getNowTimestampBR(): string {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
}

export function formatCreatedSummaryMessage(
  records: StoredTransaction[],
  sourceLabel: string
): string {
  const totalGastos = records
    .filter((r) => r.type === "Gasto")
    .reduce((acc, r) => acc + r.amount, 0);
  const totalLucros = records
    .filter((r) => r.type === "Lucro")
    .reduce((acc, r) => acc + r.amount, 0);
  const totalInvestimentos = records
    .filter((r) => r.type === "Investimento")
    .reduce((acc, r) => acc + r.amount, 0);

  const lines: string[] = [
    `*Registrado na planilha* (${sourceLabel})`,
    "",
  ];

  records.forEach((item, index) => {
    const icon =
      item.type === "Lucro" ? "🟢" : item.type === "Investimento" ? "🔵" : "🔴";
    lines.push(
      `${index + 1}. ${icon} *${item.type}* | \`${item.id}\`\n` +
        `   • *Valor:* ${formatCurrencyBRL(item.amount)}\n` +
        `   • *Descrição:* ${item.description}\n` +
        `   • *Categoria:* ${item.category} | *Data:* ${item.date}\n` +
        `   • *Pagamento:* ${item.paymentMethod}`
    );
  });

  lines.push("");
  if (totalLucros > 0) {
    lines.push(`*Total Lucros:* ${formatCurrencyBRL(totalLucros)}`);
  }
  if (totalGastos > 0) {
    lines.push(`*Total Gastos:* ${formatCurrencyBRL(totalGastos)}`);
  }
  if (totalInvestimentos > 0) {
    lines.push(`*Total Investido (Caixinha):* ${formatCurrencyBRL(totalInvestimentos)}`);
  }

  lines.push("");
  lines.push(
    "_Se algo ficou errado, responda esta mensagem ou cite o ID (ex: TX-...) dizendo o que alterar ou apagar._"
  );

  return lines.join("\n");
}

import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1, "WHATSAPP_VERIFY_TOKEN é obrigatório"),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1, "WHATSAPP_ACCESS_TOKEN é obrigatório"),
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1, "WHATSAPP_PHONE_NUMBER_ID é obrigatório"),
  WHATSAPP_API_VERSION: z.string().default("v22.0"),
  WHATSAPP_ALLOWED_NUMBERS: z.string().optional().default(""),
  GEMINI_API_KEY: z.string().min(1, "GEMINI_API_KEY é obrigatório"),
  GEMINI_MODEL: z.string().default("gemini-3.7-flash"),
  GOOGLE_SPREADSHEET_ID: z
    .string()
    .min(1)
    .default("1ShoJwR6NdfMR62bHKXpp-7ZPPkAzE4QAGLhdUmRsS2k"),
  GOOGLE_SHEET_NAME: z.string().default("Lancamentos"),
  GOOGLE_SERVICE_ACCOUNT_PATH: z.string().optional().default("./credentials/service-account.json"),
  GOOGLE_SERVICE_ACCOUNT_JSON: z.string().optional().default(""),
  USER_CONFIGS: z.string().optional().default(""),
});

export const userConfigItemSchema = z.object({
  name: z.string().min(1),
  phones: z.array(z.string().min(1)).min(1),
  spreadsheetId: z.string().min(1),
  sheetName: z.string().optional(),
  geminiApiKey: z.string().optional(),
});

export type UserConfig = z.infer<typeof userConfigItemSchema>;
export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cachedEnv) return cachedEnv;

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Variáveis de ambiente inválidas: ${details}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function getAllowedNumbers(): string[] {
  const raw = process.env.WHATSAPP_ALLOWED_NUMBERS ?? "";
  if (!raw.trim()) return [];
  return raw
    .split(",")
    .map((n) => n.replace(/\D/g, ""))
    .filter(Boolean);
}

function getBrazilianVariants(digits: string): string[] {
  const variants = new Set([digits]);
  if (digits.startsWith("55") && digits.length === 12) {
    variants.add(`${digits.slice(0, 4)}9${digits.slice(4)}`);
  } else if (digits.startsWith("55") && digits.length === 13 && digits[4] === "9") {
    variants.add(`${digits.slice(0, 4)}${digits.slice(5)}`);
  }
  return [...variants];
}

export function getUserConfigs(): UserConfig[] {
  const raw = (process.env.USER_CONFIGS ?? "").trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return z.array(userConfigItemSchema).parse(parsed);
}

export function findUserConfigByPhone(phone: string): UserConfig | null {
  const configs = getUserConfigs();
  if (configs.length === 0) return null;

  const senderVariants = getBrazilianVariants(phone.replace(/\D/g, ""));
  for (const cfg of configs) {
    const cfgDigits = cfg.phones.map((p) => p.replace(/\D/g, ""));
    const matched = senderVariants.some((v) => cfgDigits.includes(v));
    if (matched) return cfg;
  }
  return null;
}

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
});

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

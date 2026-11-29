import { getEnv } from "../config/env.js";

async function discoverWabaIds(baseUrl: string, token: string): Promise<string[]> {
  const res = await fetch(
    `${baseUrl}/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(token)}`
  );
  if (!res.ok) return [];
  const data = (await res.json()) as {
    data?: {
      granular_scopes?: Array<{ scope?: string; target_ids?: string[] }>;
    };
  };
  const ids = new Set<string>();
  for (const gs of data.data?.granular_scopes ?? []) {
    if (
      gs.scope === "whatsapp_business_messaging" ||
      gs.scope === "whatsapp_business_management"
    ) {
      for (const id of gs.target_ids ?? []) {
        ids.add(id);
      }
    }
  }
  return [...ids];
}

async function main() {
  const env = getEnv();
  const baseUrl = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}`;
  const token = env.WHATSAPP_ACCESS_TOKEN;

  const argWabaId = process.argv[2]?.trim();
  const wabaIds = argWabaId ? [argWabaId] : await discoverWabaIds(baseUrl, token);

  if (wabaIds.length === 0) {
    console.error(
      "Não foi possível descobrir o WABA ID automaticamente. Rode passando o ID: npm run subscribe-waba -- SEU_WABA_ID"
    );
    process.exit(1);
  }

  for (const wabaId of wabaIds) {
    const checkRes = await fetch(`${baseUrl}/${wabaId}/subscribed_apps`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const checkBody = await checkRes.json();
    console.log(`WABA ${wabaId} - inscritos antes:`, JSON.stringify(checkBody));

    const subRes = await fetch(`${baseUrl}/${wabaId}/subscribed_apps`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    const subBody = await subRes.json();
    console.log(`WABA ${wabaId} - resultado inscrição:`, JSON.stringify(subBody));
  }
}

main().catch((err) => {
  console.error("Erro:", err instanceof Error ? err.message : err);
  process.exit(1);
});

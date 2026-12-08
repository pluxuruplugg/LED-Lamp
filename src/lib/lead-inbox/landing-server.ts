import "server-only";
import { neon } from "@neondatabase/serverless";
import { createLandingSubmitter, type LandingSubmitConfig, type LandingSubmitDependencies } from "./landing-submit";

// Reusable Node/server module for a future landing. Use a per-landing restricted
// role with EXECUTE on submit_landing_lead only, never the CRM/admin connection.
export function createNeonLandingSubmitter(
  config: LandingSubmitConfig & { databaseUrl: string },
  options: Pick<LandingSubmitDependencies, "afterResponse"> = {},
) {
  let database: URL; let landingUrl: URL;
  try { database = new URL(config.databaseUrl); landingUrl = new URL(config.landingUrl); }
  catch { throw new Error("INVALID_SERVER_CONFIGURATION"); }
  if (!["postgres:", "postgresql:"].includes(database.protocol)) throw new Error("INVALID_INBOX_CONNECTION");
  if (landingUrl.protocol !== "https:" || landingUrl.username || landingUrl.password) throw new Error("INVALID_LANDING_URL");
  const canonical = `${landingUrl.origin}${landingUrl.pathname.replace(/\/+$/, "")}`;
  return createLandingSubmitter(config, {
    ...options,
    async save(input) {
      try {
        const sql = neon(config.databaseUrl, { fetchOptions: { signal: AbortSignal.timeout(8000) } });
        const rows = await sql.query(
          "SELECT * FROM public.submit_landing_lead($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::text,$7::integer)",
          [input.id, config.landingId, canonical, config.productId, input.customerName, input.customerPhone, input.quantity],
        );
        if (rows.length !== 1) throw new Error();
        return { leadId: String(rows[0].lead_id), landingNumber: String(rows[0].landing_number) };
      } catch { throw new Error("INBOX_SAVE_FAILED"); } // Never expose driver errors/URLs/contacts.
    },
  });
}

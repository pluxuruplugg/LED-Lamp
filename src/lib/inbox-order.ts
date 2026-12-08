import "server-only";
import { after } from "next/server";
import { createNeonLandingSubmitter } from "./lead-inbox/landing-server";
import type { OrderFields } from "./order";

export class InboxConfigurationError extends Error {}

export async function submitInboxOrder(customer: OrderFields, requestId: string) {
  const databaseUrl = process.env.LEADS_DATABASE_URL?.trim();
  const wakeToken = process.env.LEADS_WAKE_TOKEN?.trim();
  const wakeUrl = process.env.LEADS_WAKE_URL?.trim();
  const landingId = process.env.LANDING_ID?.trim();
  const landingUrl = process.env.LANDING_URL?.trim();
  const productId = process.env.LANDING_PRODUCT_ID?.trim();
  if (!databaseUrl || !wakeToken || !wakeUrl || !landingId || !landingUrl || !productId) {
    throw new InboxConfigurationError("INBOX_CONFIGURATION_REQUIRED");
  }

  // Trusted server configuration only. The Neon role independently enforces this scope.
  // The shared module is copied unchanged from CRM ea920e3.
  const submit = createNeonLandingSubmitter({ databaseUrl, wakeToken, wakeUrl, landingId, landingUrl, productId }, { afterResponse: after });
  return submit({ id: requestId, customerName: customer.name, customerPhone: customer.phone, quantity: 1 });
}

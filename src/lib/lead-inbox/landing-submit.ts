export type LandingInput = { id: string; customerName: string; customerPhone: string; quantity: number };
export type Receipt = { leadId: string; landingNumber: string };
export type LandingSubmitConfig = {
  landingId: string; landingUrl: string; productId: string;
  wakeUrl: string; wakeToken: string; wakeTimeoutMs?: number;
};
export type LandingSubmitDependencies = {
  save(input: LandingInput): Promise<Receipt>;
  fetch?: typeof fetch;
  // Pass only a supported framework primitive (e.g. next/server after on Next >=15.1).
  afterResponse?: (task: () => Promise<void>) => void;
};
const nameCharacters = new RegExp("^[\\p{L}\\p{M}\\s’'ʼ.\\-]+$", "u");
const twoLetters = new RegExp("\\p{L}.*\\p{L}", "u");

export function validateLandingInput(input: LandingInput): LandingInput {
  if (!input || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.id)) throw new Error("INVALID_LEAD_ID");
  const name = typeof input.customerName === "string" ? input.customerName.trim().replace(/\s+/g, " ") : "";
  const phone = typeof input.customerPhone === "string" ? input.customerPhone.trim() : "";
  const digits = phone.replace(/\D/g, "");
  if (name.length < 2 || name.length > 200 || !nameCharacters.test(name) || !twoLetters.test(name)) throw new Error("INVALID_CUSTOMER_NAME");
  if (phone.length > 32 || !/^\+?[\d\s().-]+$/.test(phone) || digits.length < 10 || digits.length > 15 || /^(\d)\1+$/.test(digits)) throw new Error("INVALID_CUSTOMER_PHONE");
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 1000) throw new Error("INVALID_QUANTITY");
  const normalized = /^0\d{9}$/.test(digits) ? `+38${digits}` : phone.startsWith("+") || /^380\d{9}$/.test(digits) ? `+${digits}` : digits;
  return { id: input.id, customerName: name, customerPhone: normalized, quantity: input.quantity };
}

export function createLandingSubmitter(config: LandingSubmitConfig, deps: LandingSubmitDependencies) {
  let wakeUrl: URL;
  try { wakeUrl = new URL(config.wakeUrl); } catch { throw new Error("INVALID_WAKE_CONFIG"); }
  if (wakeUrl.protocol !== "https:" || wakeUrl.username || wakeUrl.password || wakeUrl.search || wakeUrl.hash || wakeUrl.pathname !== "/api/lead-inbox/wake" || config.wakeToken.length < 32) throw new Error("INVALID_WAKE_CONFIG");
  const timeoutMs = config.wakeTimeoutMs ?? 500;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 1000) throw new Error("INVALID_WAKE_TIMEOUT");
  const notify = async () => {
    try {
      await (deps.fetch || fetch)(wakeUrl, {
        method: "POST", headers: { Authorization: `Bearer ${config.wakeToken}` },
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      });
    } catch { /* Wake is an acceleration only. The durable lead is already accepted. */ }
  };
  return async (input: LandingInput) => {
    const valid = validateLandingInput(input);
    const receipt = await deps.save(valid); // Never contact CRM before confirmed persistence.
    if (receipt.leadId !== valid.id || !/^[1-9]\d*$/.test(receipt.landingNumber)) throw new Error("INVALID_STORAGE_ACK");
    if (deps.afterResponse) {
      try { deps.afterResponse(notify); } catch { await notify(); }
    } else {
      // Next 14 fallback: await a short, abortable request. No untracked promise.
      await notify();
    }
    return { success: true as const, accepted: true as const, ...receipt };
  };
}

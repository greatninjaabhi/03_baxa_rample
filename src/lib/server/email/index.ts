// Email delivery (PRD v4 AM4-10). Provider: Resend (Q5); set RESEND_API_KEY and
// EMAIL_FROM (an address on a verified sending domain, e.g. alerts@mail.yourdomain.com).

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailTransport {
  name: string;
  send(m: EmailMessage): Promise<{ id: string | null }>;
}

export const resendTransport: EmailTransport = {
  name: "resend",
  async send(m) {
    const res = await fetch(`${process.env.RESEND_API_BASE ?? "https://api.resend.com"}/emails`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM ?? "Rample <onboarding@resend.dev>", to: [m.to], subject: m.subject, text: m.text, html: m.html }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Resend returned ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
    const j = (await res.json().catch(() => ({}))) as { id?: string };
    return { id: j.id ?? null };
  },
};

/** Test transport: records messages; failures can be injected. */
export function fakeTransport() {
  const outbox: EmailMessage[] = [];
  const t = {
    name: "fake",
    outbox,
    failNext: 0,
    async send(m: EmailMessage) {
      if (t.failNext > 0) {
        t.failNext--;
        throw new Error("fake email provider failure");
      }
      outbox.push(m);
      return { id: `fake_${outbox.length}` };
    },
  };
  return t;
}

let override: EmailTransport | null = null;
export function setEmailTransport(t: EmailTransport | null) {
  override = t;
}

/** null when no provider is configured: deliveries are recorded as skipped. */
export function getEmailTransport(): EmailTransport | null {
  if (override) return override;
  return process.env.RESEND_API_KEY ? resendTransport : null;
}

export function isValidEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());
}

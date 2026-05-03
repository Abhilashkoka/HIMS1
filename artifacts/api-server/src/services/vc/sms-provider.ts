/**
 * SMS provider seam for VC booking notifications (Task #979).
 *
 * Mirrors the WhatsApp seam in `notifications-dispatcher.ts`: a small
 * pluggable interface so tests can inject a mock, and a default HTTP
 * provider that POSTs to a configurable URL with a bearer token.
 *
 * When `VC_SMS_PROVIDER_URL` + `VC_SMS_API_TOKEN` are not set the
 * default provider returns an error so the dispatcher can flip the
 * notification row to `failed` with a clear message — we never
 * pretend a missing transport "succeeded".
 */

export interface SmsMessage {
  to: string;
  body: string;
}

export interface SmsSendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}

export interface SmsProvider {
  send(msg: SmsMessage): Promise<SmsSendResult>;
}

const httpSmsProvider: SmsProvider = {
  async send(msg) {
    const url = process.env["VC_SMS_PROVIDER_URL"];
    const token = process.env["VC_SMS_API_TOKEN"];
    if (!url || !token) {
      return {
        ok: false,
        error:
          "sms provider not configured (set VC_SMS_PROVIDER_URL + VC_SMS_API_TOKEN)",
      };
    }
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ to: msg.to, body: msg.body }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        return {
          ok: false,
          error: `sms provider HTTP ${res.status}: ${text.slice(0, 200)}`,
        };
      }
      const json = (await res.json().catch(() => ({}))) as {
        id?: string;
        message_id?: string;
      };
      return { ok: true, providerMessageId: json.id ?? json.message_id };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
};

let smsProvider: SmsProvider = httpSmsProvider;

export function setSmsProvider(p: SmsProvider): void {
  smsProvider = p;
}

export function resetSmsProvider(): void {
  smsProvider = httpSmsProvider;
}

export function getSmsProvider(): SmsProvider {
  return smsProvider;
}

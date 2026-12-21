// Email to ward members (youth interview invites) through the ward's Gmail
// sender (GMAIL_* variables). A calendar invite goes as a text/calendar part,
// which Gmail, Outlook and Apple Mail show with Add/Accept buttons.
const REQUIRED = ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "GMAIL_ADDRESS"];
export const mailConfigured = () => REQUIRED.every(k => !!process.env[k]);
export const senderAddress = () => process.env.GMAIL_ADDRESS || "";

// Tests replace this to capture messages instead of sending.
let transport = null;
export function setOutboundTransport(fn) { transport = fn; }

const header = (s) => String(s || "").replace(/[\r\n]+/g, " ").slice(0, 300);
const encodeSubject = (s) => `=?UTF-8?B?${Buffer.from(header(s)).toString("base64")}?=`;
const b64 = (s) => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");

export async function sendMail({ to, subject, text, ics, icsMethod = "REQUEST" }) {
  if (!to) return { ok: false, error: "no address" };
  if (transport) return transport({ to, subject, text, ics, icsMethod });
  if (!mailConfigured()) return { ok: false, error: "Email isn't set up (GMAIL_* variables)" };
  const from = `Placid Rose Ward <${header(process.env.GMAIL_ADDRESS)}>`;
  let mime;
  if (ics) {
    const alt = "alt_" + Math.random().toString(36).slice(2);
    const mix = "mix_" + Math.random().toString(36).slice(2);
    mime = [
      `From: ${from}`, `To: ${header(to)}`, `Subject: ${encodeSubject(subject)}`, "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${mix}"`, "",
      `--${mix}`, `Content-Type: multipart/alternative; boundary="${alt}"`, "",
      `--${alt}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", b64(text),
      `--${alt}`, `Content-Type: text/calendar; charset=utf-8; method=${icsMethod}`, "Content-Transfer-Encoding: base64", "", b64(ics),
      `--${alt}--`,
      `--${mix}`, 'Content-Type: application/ics; name="invite.ics"', 'Content-Disposition: attachment; filename="invite.ics"', "Content-Transfer-Encoding: base64", "", b64(ics),
      `--${mix}--`, "",
    ].join("\r\n");
  } else {
    mime = [
      `From: ${from}`, `To: ${header(to)}`, `Subject: ${encodeSubject(subject)}`, "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", b64(text),
    ].join("\r\n");
  }
  try {
    const { google } = await import("googleapis");
    const auth = new google.auth.OAuth2(process.env.GMAIL_CLIENT_ID, process.env.GMAIL_CLIENT_SECRET, "https://developers.google.com/oauthplayground");
    auth.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
    await google.gmail({ version: "v1", auth }).users.messages.send({ userId: "me", requestBody: { raw: Buffer.from(mime).toString("base64url") } });
    return { ok: true };
  } catch (err) {
    console.error("[YOUTH MAIL]", err.message);
    return { ok: false, error: err.message };
  }
}

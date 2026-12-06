// Sends verification codes by email through the ward's existing Gmail
// sender (GMAIL_* variables). Messages hold only the code — no member data.
const REQUIRED = ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "GMAIL_ADDRESS"];

export const emailConfigured = () => REQUIRED.every(k => !!process.env[k]);

// Tests replace this to capture codes instead of sending.
let transport = null;
export function setMailTransport(fn) { transport = fn; }

const cleanHeader = (s) => String(s).replace(/[\r\n]+/g, " ").slice(0, 200);

export async function sendCodeEmail(to, code, purpose) {
  const subject = purpose === "recovery"
    ? "Your Placid Rose Leadership sign-in code"
    : "Confirm a new device for Placid Rose Leadership";
  const body = [
    `Your verification code is: ${code}`,
    "",
    "It expires in 15 minutes and can be used once.",
    "If you didn't try to sign in, you can ignore this email, and consider letting the Executive Secretary know.",
  ].join("\n");
  if (transport) return transport({ to, subject, body, code, purpose });
  if (!emailConfigured()) return false;
  const { google } = await import("googleapis");
  const auth = new google.auth.OAuth2(process.env.GMAIL_CLIENT_ID, process.env.GMAIL_CLIENT_SECRET, "https://developers.google.com/oauthplayground");
  auth.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  const gmail = google.gmail({ version: "v1", auth });
  const raw = Buffer.from([
    `From: ${cleanHeader(process.env.GMAIL_ADDRESS)}`,
    `To: ${cleanHeader(to)}`,
    `Subject: ${subject}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
  ].join("\r\n")).toString("base64url");
  await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
  return true;
}

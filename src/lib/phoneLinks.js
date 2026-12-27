// Links that open the device's texting or calling app.
//
// Phones, iPads and Windows get the standard sms: link. A Mac can hand sms: to
// FaceTime, so it gets imessage:, which belongs to the Messages app. imessage:
// can't be relied on to fill in the text, so callers copy it to paste instead.
export const cleanPhone = (phone) => String(phone || "").replace(/[^\d+]/g, "");

// iPads report themselves as a Mac but have a touch screen; Macs don't.
export function isMacComputer(nav = globalThis.navigator) {
  return /Macintosh/.test(nav?.userAgent || "") && !(nav.maxTouchPoints > 1);
}

export const isWindows = (nav = globalThis.navigator) => /Windows NT/.test(nav?.userAgent || "");
export const isComputer = (nav = globalThis.navigator) => isMacComputer(nav) || isWindows(nav);

function withCountryCode(phone) {
  const n = cleanPhone(phone);
  if (n.startsWith("+")) return n;
  if (n.length === 10) return `+1${n}`;
  return n.length === 11 && n.startsWith("1") ? `+${n}` : n;
}

export function textHref(phone, body = "", nav = globalThis.navigator) {
  if (isMacComputer(nav)) return `imessage:${withCountryCode(phone)}`;
  // iPhones and Android need the odd "?&body="; Windows gets the standard "?body=".
  return `sms:${cleanPhone(phone)}${body ? `${isWindows(nav) ? "?" : "?&"}body=${encodeURIComponent(body)}` : ""}`;
}
export const callHref = (phone) => `tel:${cleanPhone(phone)}`;

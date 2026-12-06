import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";

// Every call to our own API sends the session cookie and the CSRF header
// the server requires, and a 401 (session expired or revoked) sends the
// person back to the sign-in screen. Components keep using plain fetch().
const nativeFetch = window.fetch.bind(window);
const API_BASE = import.meta.env.VITE_API_URL || "";
function isOwnApi(url) {
  try {
    const u = new URL(url, window.location.href);
    const base = API_BASE ? new URL(API_BASE, window.location.href).origin : window.location.origin;
    return u.origin === base && u.pathname.startsWith("/api/");
  } catch { return false; }
}
window.fetch = (input, init = {}) => {
  const url = typeof input === "string" ? input : input?.url;
  if (!isOwnApi(url)) return nativeFetch(input, init);
  const headers = new Headers(init.headers || (typeof input !== "string" ? input.headers : undefined));
  headers.set("X-Requested-With", "XMLHttpRequest");
  headers.delete("x-user-id"); // identity comes from the session, not a header
  return nativeFetch(input, { ...init, headers, credentials: API_BASE ? "include" : "same-origin" }).then(res => {
    const path = new URL(url, window.location.href).pathname;
    if (res.status === 401 && !path.startsWith("/api/auth/")) {
      window.dispatchEvent(new CustomEvent("wc:signed-out"));
    }
    return res;
  });
};

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);

import { useState, useEffect } from "react";

// Sign-in: email + password, always. A code (emailed, or given by the
// Executive Secretary after they confirm who you are) is needed for first-time
// setup, a forgotten password, and — when turned on — a new device.
export default function Login({ api, onLogin }) {
  const [step, setStep] = useState("signin"); // signin | recover | verify
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(false);
  const [rememberDevice, setRememberDevice] = useState(true);
  const [code, setCode] = useState("");
  const [verification, setVerification] = useState(null); // { id, purpose, emailSent }
  const [options, setOptions] = useState({ emailCodes: false });
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetch(`${api}/api/auth/options`).then(r => r.json()).then(setOptions).catch(() => {});
  }, [api]);

  const post = async (path, body) => {
    const res = await fetch(`${api}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || "Something went wrong. Please try again.");
    return data;
  };

  const signIn = async () => {
    if (!email.trim() || !password) return setError("Enter your email and password.");
    setLoading(true); setError(null);
    try {
      const data = await post("/api/auth/login", { email: email.trim().toLowerCase(), password, remember });
      if (data.status === "verify") {
        setVerification({ id: data.verificationId, purpose: "device", emailSent: data.emailSent });
        setCode(""); setStep("verify");
      } else {
        onLogin(data.user);
      }
    } catch (e) { setError(e.message); }
    setLoading(false);
  };

  const startRecovery = async () => {
    if (!email.trim()) return setError("Enter your email address.");
    setLoading(true); setError(null);
    try {
      const data = await post("/api/auth/recovery/start", { email: email.trim().toLowerCase() });
      setVerification({ id: data.verificationId, purpose: "recovery", emailSent: data.emailCodes });
      setCode(""); setPassword(""); setConfirm("");
      setStep("verify");
    } catch (e) { setError(e.message); }
    setLoading(false);
  };

  const submitCode = async () => {
    if (!code.trim()) return setError("Enter the code.");
    const recovery = verification?.purpose === "recovery";
    if (recovery) {
      if (password.length < 8) return setError("Choose a password with at least 8 characters.");
      if (password !== confirm) return setError("Passwords don't match.");
    }
    setLoading(true); setError(null);
    try {
      const data = await post("/api/auth/verify", {
        verificationId: verification.id, code: code.trim(),
        newPassword: recovery ? password : undefined,
        remember, rememberDevice,
      });
      onLogin(data.user);
    } catch (e) { setError(e.message); }
    setLoading(false);
  };

  const onEnter = (fn) => (e) => { if (e.key === "Enter") fn(); };
  const back = () => { setStep("signin"); setError(null); setPassword(""); setConfirm(""); setCode(""); };

  const Check = ({ id, checked, onChange, children }) => (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
      <input type="checkbox" id={id} checked={checked} onChange={e => onChange(e.target.checked)}
        style={{ accentColor: "var(--gold)", width: 16, height: 16 }} />
      <label htmlFor={id} style={{ fontSize: 12, color: "var(--text-dim)", cursor: "pointer" }}>{children}</label>
    </div>
  );

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div style={{ padding: "28px 32px 20px", borderBottom: "1px solid var(--border)", background: "var(--surface2)", textAlign: "center" }}>
          <div style={{ fontFamily: "var(--font-display)", fontSize: 22, color: "var(--gold)", letterSpacing: "0.15em", textTransform: "uppercase", marginBottom: 4 }}>
            Placid Rose
          </div>
          <div style={{ fontSize: 10, color: "var(--text-dim)", letterSpacing: "0.25em", textTransform: "uppercase" }}>
            Ward Leadership
          </div>
        </div>

        <div style={{ padding: 28 }}>
          {step === "signin" && (
            <>
              <div style={{ fontFamily: "var(--font-display)", fontSize: 18, color: "var(--text)", marginBottom: 16 }}>Sign in</div>
              <div className="field">
                <label className="label" htmlFor="login-email">Email Address</label>
                <input id="login-email" className="input" type="email" autoComplete="username" value={email} autoFocus
                  onChange={e => setEmail(e.target.value)} placeholder="your@email.com" />
              </div>
              <div className="field">
                <label className="label" htmlFor="login-password">Password</label>
                <input id="login-password" className="input" type="password" autoComplete="current-password" value={password}
                  onChange={e => setPassword(e.target.value)} onKeyDown={onEnter(signIn)} placeholder="Your password" />
              </div>
              <Check id="remember" checked={remember} onChange={setRemember}>Keep me signed in on this device (30 days)</Check>
              {error && <div role="alert" style={{ fontSize: 12, color: "var(--danger)", marginBottom: 12 }}>{error}</div>}
              <button className="btn btn-gold" style={{ width: "100%", marginBottom: 12 }} onClick={signIn} disabled={loading}>
                {loading ? <><span className="spinner" /> Signing in...</> : "Sign In"}
              </button>
              <button className="btn btn-ghost" style={{ width: "100%", fontSize: 11 }} onClick={() => { setStep("recover"); setError(null); }}>
                First time signing in, or forgot your password?
              </button>
            </>
          )}

          {step === "recover" && (
            <>
              <div style={{ fontFamily: "var(--font-display)", fontSize: 18, color: "var(--text)", marginBottom: 6 }}>Set your password</div>
              <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 16, lineHeight: 1.6 }}>
                Enter the email your Executive Secretary added you with. {options.emailCodes
                  ? "We'll email you a 6-digit code."
                  : "Then call or see the Executive Secretary: after confirming it's you, they'll give you a one-time code."}
              </div>
              <div className="field">
                <label className="label" htmlFor="rec-email">Email Address</label>
                <input id="rec-email" className="input" type="email" autoComplete="username" value={email} autoFocus
                  onChange={e => setEmail(e.target.value)} onKeyDown={onEnter(startRecovery)} placeholder="your@email.com" />
              </div>
              {error && <div role="alert" style={{ fontSize: 12, color: "var(--danger)", marginBottom: 12 }}>{error}</div>}
              <button className="btn btn-gold" style={{ width: "100%", marginBottom: 10 }} onClick={startRecovery} disabled={loading}>
                {loading ? <><span className="spinner" /> Working...</> : "Continue"}
              </button>
              <button className="btn btn-ghost" style={{ width: "100%", fontSize: 11 }} onClick={back}>← Back to sign in</button>
            </>
          )}

          {step === "verify" && (
            <>
              <div style={{ fontFamily: "var(--font-display)", fontSize: 18, color: "var(--text)", marginBottom: 6 }}>
                {verification?.purpose === "recovery" ? "Enter your code" : "Confirm this device"}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 16, lineHeight: 1.6 }}>
                {verification?.emailSent
                  ? <>If {email} has an account, a 6-digit code is on its way there. </>
                  : null}
                {verification?.emailSent ? "No email? " : ""}
                Contact the Executive Secretary. After confirming it's you (in person or by phone), they can give you a one-time code that works only on this device for the next 30 minutes. Keep this page open.
              </div>
              <div className="field">
                <label className="label" htmlFor="ver-code">Code</label>
                <input id="ver-code" className="input" value={code} autoFocus autoComplete="one-time-code" inputMode="text"
                  onChange={e => setCode(e.target.value)} onKeyDown={verification?.purpose === "recovery" ? undefined : onEnter(submitCode)}
                  placeholder="6-digit email code or 8-character code" style={{ letterSpacing: "0.2em" }} />
              </div>
              {verification?.purpose === "recovery" && (
                <>
                  <div className="field">
                    <label className="label" htmlFor="new-pw">New Password</label>
                    <input id="new-pw" className="input" type="password" autoComplete="new-password" value={password}
                      onChange={e => setPassword(e.target.value)} placeholder="At least 8 characters" />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="new-pw2">Confirm Password</label>
                    <input id="new-pw2" className="input" type="password" autoComplete="new-password" value={confirm}
                      onChange={e => setConfirm(e.target.value)} onKeyDown={onEnter(submitCode)} />
                  </div>
                  <Check id="remember2" checked={remember} onChange={setRemember}>Keep me signed in on this device (30 days)</Check>
                </>
              )}
              {options.deviceVerification && (
                <Check id="rememberDevice" checked={rememberDevice} onChange={setRememberDevice}>Remember this device (you can remove it later in My Profile)</Check>
              )}
              {error && <div role="alert" style={{ fontSize: 12, color: "var(--danger)", marginBottom: 12 }}>{error}</div>}
              <button className="btn btn-gold" style={{ width: "100%", marginBottom: 10 }} onClick={submitCode} disabled={loading}>
                {loading ? <><span className="spinner" /> Checking...</> : (verification?.purpose === "recovery" ? "Set Password & Sign In" : "Confirm & Sign In")}
              </button>
              <button className="btn btn-ghost" style={{ width: "100%", fontSize: 11 }} onClick={back}>← Start over</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { signOut } from "next-auth/react";
import { Lock } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Device-side PIN lock (spec 10). The PIN is PBKDF2-SHA256 hashed with WebCrypto and kept in
 * localStorage only. It is a UI lock, not a server credential: the Google session is.
 * Five wrong tries wipe the PIN and force a fresh Google sign-in (E18).
 */
const PIN_KEY = "pl.pin.v1";
const FAILS_KEY = "pl.pin.fails";
const ACTIVE_KEY = "pl.lastActive";
const ITERATIONS = 310_000;
const MAX_FAILS = 5;

type Stored = { salt: string; hash: string; iterations: number };

const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(pin: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256);
  return b64(bits);
}

function readStored(): Stored | null {
  try {
    return JSON.parse(localStorage.getItem(PIN_KEY) ?? "null");
  } catch {
    return null;
  }
}

type Mode = "loading" | "setup" | "confirm" | "locked" | "open";

export function PinLock({ autoLockMinutes, children }: { autoLockMinutes: number; children: React.ReactNode }) {
  const [mode, setMode] = useState<Mode>("loading");
  const [entry, setEntry] = useState("");
  const [firstPin, setFirstPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeoutMs = Math.max(1, autoLockMinutes) * 60_000;

  const lock = useCallback(() => {
    setEntry("");
    setError(null);
    setMode(readStored() ? "locked" : "setup");
  }, []);

  // Initial state: honour a recent unlock in this tab session so reloads don't relock.
  useEffect(() => {
    const stored = readStored();
    const last = Number(sessionStorage.getItem(ACTIVE_KEY) ?? 0);
    if (!stored) setMode("setup");
    else setMode(Date.now() - last < timeoutMs ? "open" : "locked");
  }, [timeoutMs]);

  // Inactivity timer.
  useEffect(() => {
    if (mode !== "open") return;
    const bump = () => {
      sessionStorage.setItem(ACTIVE_KEY, String(Date.now()));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(lock, timeoutMs);
    };
    const onVisible = () => {
      const last = Number(sessionStorage.getItem(ACTIVE_KEY) ?? 0);
      if (document.visibilityState === "visible" && Date.now() - last >= timeoutMs) lock();
    };
    bump();
    const events = ["pointerdown", "keydown", "scroll", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      events.forEach((e) => window.removeEventListener(e, bump));
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [mode, lock, timeoutMs]);

  async function submit(pin: string) {
    setBusy(true);
    setError(null);
    try {
      if (mode === "setup") {
        setFirstPin(pin);
        setMode("confirm");
      } else if (mode === "confirm") {
        if (pin !== firstPin) {
          setError("PINs didn't match. Start again.");
          setMode("setup");
        } else {
          const salt = crypto.getRandomValues(new Uint8Array(16));
          const stored: Stored = { salt: b64(salt), hash: await derive(pin, salt, ITERATIONS), iterations: ITERATIONS };
          localStorage.setItem(PIN_KEY, JSON.stringify(stored));
          localStorage.removeItem(FAILS_KEY);
          sessionStorage.setItem(ACTIVE_KEY, String(Date.now()));
          setMode("open");
        }
      } else if (mode === "locked") {
        const stored = readStored();
        if (!stored) return setMode("setup");
        const hash = await derive(pin, unb64(stored.salt), stored.iterations);
        if (hash === stored.hash) {
          localStorage.removeItem(FAILS_KEY);
          sessionStorage.setItem(ACTIVE_KEY, String(Date.now()));
          setMode("open");
        } else {
          const fails = Number(localStorage.getItem(FAILS_KEY) ?? 0) + 1;
          localStorage.setItem(FAILS_KEY, String(fails));
          if (fails >= MAX_FAILS) {
            localStorage.removeItem(PIN_KEY);
            localStorage.removeItem(FAILS_KEY);
            sessionStorage.removeItem(ACTIVE_KEY);
            await signOut({ redirectTo: "/login?reason=pin" });
            return;
          }
          setError(`Wrong PIN. ${MAX_FAILS - fails} ${MAX_FAILS - fails === 1 ? "try" : "tries"} left before you must sign in with Google again.`);
        }
      }
    } finally {
      setEntry("");
      setBusy(false);
    }
  }

  function press(d: string) {
    if (busy) return;
    const next = (entry + d).slice(0, 6);
    setEntry(next);
    if (next.length === 6) void submit(next);
  }

  async function forgotPin() {
    localStorage.removeItem(PIN_KEY);
    localStorage.removeItem(FAILS_KEY);
    sessionStorage.removeItem(ACTIVE_KEY);
    await signOut({ redirectTo: "/login?reason=pin" });
  }

  useEffect(() => {
    if (mode === "open" || mode === "loading") return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") setEntry((s) => s.slice(0, -1));
      else if (e.key === "Enter" && entry.length >= 4) void submit(entry);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (mode === "open") return <>{children}</>;
  if (mode === "loading") return <div className="min-h-dvh bg-bg" aria-busy="true" />;

  const title = mode === "setup" ? "Choose a PIN" : mode === "confirm" ? "Confirm your PIN" : "Enter your PIN";
  const sub =
    mode === "locked"
      ? "PocketLedger is locked."
      : "4 to 6 digits. It stays on this device and locks the app when you step away.";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-bg p-6">
      <div className="w-full max-w-xs text-center">
        <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent">
          <Lock className="size-6" aria-hidden />
        </div>
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-1 text-sm text-muted">{sub}</p>
        <div className="my-6 flex justify-center gap-3" aria-label={`${entry.length} digits entered`} role="status">
          {Array.from({ length: 6 }).map((_, i) => (
            <span key={i} className={cn("size-3 rounded-full border border-border", i < entry.length && "bg-accent border-accent")} />
          ))}
        </div>
        {error && (
          <p className="mb-4 text-sm text-debit" role="alert">
            {error}
          </p>
        )}
        <div className="grid grid-cols-3 gap-3">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <PadKey key={d} onClick={() => press(d)}>
              {d}
            </PadKey>
          ))}
          <PadKey onClick={() => setEntry((s) => s.slice(0, -1))} aria-label="Delete digit">
            ⌫
          </PadKey>
          <PadKey onClick={() => press("0")}>0</PadKey>
          <PadKey onClick={() => entry.length >= 4 && submit(entry)} aria-label="Submit PIN" disabled={entry.length < 4 || busy}>
            OK
          </PadKey>
        </div>
        {mode === "locked" && (
          <button className="mt-6 text-sm text-muted underline" onClick={forgotPin}>
            Forgot PIN? Sign in with Google again
          </button>
        )}
      </div>
    </div>
  );
}

function PadKey(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className="h-14 rounded-2xl bg-surface text-xl font-medium tabular shadow-sm border border-border active:bg-surface-2 disabled:opacity-40"
    />
  );
}

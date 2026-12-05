"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CloudUpload, LogIn, UserPlus } from "lucide-react";
import { useAccount } from "@/lib/account";
import { getState, useStore } from "@/lib/store";
import { Modal } from "../ui";

/**
 * Guest mode. Anyone can try every part of TEMT without an account, but only a signed-in user's work is saved, to
 * their organisation's workspace in the cloud. A guest's work stays in memory for the visit and moves into their
 * account if they sign in or sign up before closing the page.
 */

interface SaveRequest { what: string; save: () => void }
let pending: SaveRequest | undefined;
const listeners = new Set<() => void>();

/** Save straight away for a signed-in user; ask a guest to sign in first. */
export function saveOrAsk(save: () => void, what = "this shipment") {
  if (getState().keeping === "account") { save(); return; }
  pending = { what, save };
  listeners.forEach((listener) => listener());
}

const signInHref = (mode: "signin" | "signup", next: string) => `/signin/?${mode === "signup" ? "mode=signup&" : ""}next=${encodeURIComponent(next)}`;

/** Asks a guest to sign in or create an account before saving; the work is kept and saved once they do. */
export function GuestSaveDialog() {
  const [request, setRequest] = useState<SaveRequest>();
  const router = useRouter();
  const pathname = usePathname() ?? "/app/";
  const offline = useAccount((value) => value.status === "unavailable");
  useEffect(() => {
    const show = () => setRequest(pending);
    listeners.add(show);
    return () => { listeners.delete(show); };
  }, []);
  const close = () => { pending = undefined; setRequest(undefined); };
  const keep = () => { request?.save(); close(); };
  const account = (mode: "signin" | "signup") => { request?.save(); close(); router.push(signInHref(mode, pathname)); };
  return (
    <Modal open={!!request} onClose={close} title={`Sign in to save ${request?.what ?? "this shipment"}`} footer={<>
      <button type="button" className="btn btn-ghost" onClick={keep}>Keep for this visit only</button>
      {!offline && <button type="button" className="btn btn-secondary" onClick={() => account("signin")}><LogIn size={15} aria-hidden="true" /> Sign in</button>}
      {!offline && <button type="button" className="btn btn-primary" onClick={() => account("signup")}><UserPlus size={15} aria-hidden="true" /> Create free account</button>}
    </>}>
      <div className="grid gap-3 text-[14px] leading-relaxed text-grey-700">
        <p className="flex items-start gap-2.5"><CloudUpload size={18} className="mt-0.5 shrink-0 text-maroon-600" aria-hidden="true" />
          <span>Saved shipments go to your organisation's TEMT workspace in the cloud, so they are there on any device and in every report.</span></p>
        {offline
          ? <p className="callout callout-warn text-[13px]">TEMT's server cannot be reached right now, so signing in is paused. You can keep this for this visit and sign in later, before closing the page.</p>
          : <p>Creating an account takes a minute: your name, organisation and work email. {request?.what ? capitalise(request.what) : "This shipment"} is kept while you sign in and saved to your account as soon as you do.</p>}
        <p className="text-[13px] text-grey-600">Kept for this visit only, it shows on the dashboard and in reports, but it is gone when you close or reload the page.</p>
      </div>
    </Modal>
  );
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A strip under the top bar while working as a guest: nothing is saved until you sign in. */
export function GuestBanner() {
  const hydrated = useStore((state) => state.hydrated);
  const guest = useStore((state) => state.keeping === "guest");
  const unsaved = useStore((state) => state.shipments.reduce((count, row) => count + (row.source === "sample" ? 0 : 1), 0));
  const status = useAccount((value) => value.status);
  const pathname = usePathname() ?? "/app/";
  if (!hydrated || !guest) return null;
  const offline = status === "unavailable";
  return (
    <div className="no-print border-b border-[#f0dfb5] bg-[#fdf6e8] px-4 py-2.5 md:px-8" data-tour="guest-banner">
      <div className="mx-auto flex w-full max-w-[1320px] flex-wrap items-center gap-x-4 gap-y-2 text-[13px] leading-snug text-[#6b4a06]">
        <p className="min-w-[240px] flex-1" role="status">
          <strong>Guest mode.</strong>{" "}
          {offline
            ? "TEMT's server cannot be reached right now, so nothing can be saved. You can still calculate."
            : unsaved
              ? `${unsaved} ${unsaved === 1 ? "shipment" : "shipments"} from this visit ${unsaved === 1 ? "is" : "are"} not saved. Create a free account or sign in to keep ${unsaved === 1 ? "it" : "them"}.`
              : "Try everything; nothing is saved. Create a free account to save shipments and reports for your organisation."}
        </p>
        {!offline && (
          <div className="flex shrink-0 gap-2">
            <Link prefetch={false} href={signInHref("signup", pathname)} className="btn btn-primary btn-sm"><UserPlus size={14} aria-hidden="true" /> Create free account</Link>
            <Link prefetch={false} href={signInHref("signin", pathname)} className="btn btn-secondary btn-sm"><LogIn size={14} aria-hidden="true" /> Sign in</Link>
          </div>
        )}
      </div>
    </div>
  );
}

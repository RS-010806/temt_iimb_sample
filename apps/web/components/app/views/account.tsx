"use client";

import Link from "next/link";
import { useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { LogIn, CheckCircle2, CloudUpload, Download, Eye, EyeOff, FileClock, History, KeyRound, LaptopMinimal, LoaderCircle, LogOut, MonitorSmartphone, ShieldCheck, Trash2, UserRound } from "lucide-react";
import { MODE_LABELS, type TransportMode } from "@temt/calculator";
import {
  changePassword, deleteAccount, downloadAccountExport, listActivity, listReports, listSessions, retrySync, revokeOtherSessions, revokeSession, signIn, signOut, signUp,
  updateProfile, useAccount, workspaceSummary, type ActivityInfo, type ReportInfo, type SessionInfo, type WorkspaceSummary,
} from "@/lib/account";
import { totals } from "@/lib/analytics";
import { EXPORT_FORMATS } from "@/lib/exports/common";
import { emissionsText, fmt, formatDate } from "@/lib/format";
import { useComputed } from "@/lib/store";
import { relative, SyncIcon, syncLabel } from "../account-menu";
import { Field, FieldIdContext, Modal, PageHeader, Segmented, cx, useToast } from "../../ui";

const ACTIVITY: Record<string, string> = {
  account_created: "Account created", signed_in: "Signed in", profile_updated: "Profile updated", password_changed: "Password changed", session_revoked: "Session signed out",
  sessions_revoked: "Other sessions signed out", workspace_synced: "Workspace synced", report_generated: "Report generated",
};
const message = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");

/** Industries offered at sign-up; anything else goes under "Other". */
export const INDUSTRIES = [
  "Automotive and auto components", "Cement and building materials", "Chemicals and fertilisers", "Consumer goods (FMCG)", "E-commerce and retail",
  "Electronics and electricals", "Energy, oil and gas", "Food and agriculture", "Logistics and transport services", "Metals and mining",
  "Pharmaceuticals and healthcare", "Textiles and apparel", "Paper, packaging and plastics", "Engineering and capital goods",
  "Research, consulting and education", "Government and public sector", "Other",
] as const;

function IndustrySelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useContext(FieldIdContext);
  const listed = (INDUSTRIES as readonly string[]).includes(value);
  return (
    <select id={id} className="input" value={listed || !value ? value : "Other"} onChange={(event) => onChange(event.target.value)} required>
      <option value="" disabled>Choose an industry</option>
      {INDUSTRIES.map((industry) => <option key={industry} value={industry}>{industry}</option>)}
    </select>
  );
}

function Card({ title, description, icon, children, className }: { title: string; description?: ReactNode; icon: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("card card-pad", className)}>
      <div className="mb-4 flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-maroon-50 text-maroon-700">{icon}</span>
        <div><h2 className="card-title">{title}</h2>{description && <p className="mt-0.5 text-[13px] text-grey-600">{description}</p>}</div>
      </div>
      {children}
    </section>
  );
}

function PasswordInput({ value, onChange, autoComplete, label }: { value: string; onChange: (value: string) => void; autoComplete: string; label?: string }) {
  const [show, setShow] = useState(false);
  const id = useContext(FieldIdContext);
  return (
    <div className="input-affix">
      <input id={id} className="input" type={show ? "text" : "password"} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete} aria-label={label} required />
      <button type="button" className="absolute right-3 grid h-7 w-7 place-items-center rounded-md text-grey-500 hover:text-ink" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
    </div>
  );
}

function StorageNote() {
  const storage = useAccount((value) => value.storage);
  if (!storage || storage.persistent) return null;
  return (
    <p className="callout callout-warn text-[13px]">
      TEMT's cloud database is not connected yet, so accounts reset when the server restarts. Work you saved stays in this browser and uploads again when you sign up again. The site owner connects the database once (see the deployment guide).
    </p>
  );
}

export function AuthPanel({ initialMode = "signin", onSignedIn, onModeChange }: { initialMode?: "signin" | "signup"; onSignedIn?: () => void; onModeChange?: (mode: "signin" | "signup") => void }) {
  const [mode, setMode] = useState<"signin" | "signup">(initialMode);
  useEffect(() => setMode(initialMode), [initialMode]);
  const [form, setForm] = useState({ name: "", organisation: "", industry: "", city: "", jobTitle: "", email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(undefined);
    try {
      if (mode === "signin") await signIn({ email: form.email, password: form.password });
      else {
        if (!form.organisation.trim()) throw new Error("Enter your organisation's name.");
        if (!form.industry) throw new Error("Choose your organisation's industry.");
        await signUp({ name: form.name, organisation: form.organisation, industry: form.industry, city: form.city, jobTitle: form.jobTitle, email: form.email, password: form.password });
      }
      onSignedIn?.();
    } catch (caught) { setError(message(caught)); } finally { setBusy(false); }
  };
  return (
    <div className="grid gap-6 lg:grid-cols-[1.05fr_1fr]">
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-maroon-800 via-maroon-900 to-maroon-950 p-7 text-white">
        <p className="eyebrow eyebrow-light">TEMT account</p>
        <h2 className="display mt-2 text-[30px] leading-tight">Your organisation's freight footprint, saved in one place.</h2>
        <p className="mt-3 max-w-md text-[15px] leading-relaxed text-maroon-100">Anyone can try TEMT as a guest. An account saves your shipments, settings and reports to your organisation's workspace in TEMT's cloud database.</p>
        <ul className="mt-6 grid gap-3 text-[14px]">
          {[
            [CloudUpload, "Save shipments and settings to the cloud and open them on any device"],
            [FileClock, "Keep a history of every report you generate"],
            [MonitorSmartphone, "See active sessions and sign out anywhere"],
            [Download, "Download or delete everything with one click"],
          ].map(([Icon, text]) => { const I = Icon as typeof CloudUpload; return <li key={text as string} className="flex items-center gap-3"><span className="grid h-8 w-8 place-items-center rounded-lg bg-white/10"><I size={16} aria-hidden="true" /></span>{text as string}</li>; })}
        </ul>
        <p className="mt-6 flex items-start gap-2 text-[12.5px] leading-relaxed text-maroon-200"><ShieldCheck size={15} className="mt-0.5 shrink-0" aria-hidden="true" /> Passwords are hashed with scrypt, sessions use secure HttpOnly cookies, and every database query is parameterised.</p>
      </div>
      <form className="card card-pad grid content-start gap-4" onSubmit={submit} noValidate>
        <Segmented ariaLabel="Account" value={mode} onChange={(value) => { setMode(value); setError(undefined); onModeChange?.(value); }} options={[{ value: "signin", label: "Sign in" }, { value: "signup", label: "Create account" }]} />
        {mode === "signup" && (
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <Field label="Your name"><input className="input" value={form.name} onChange={(event) => set({ name: event.target.value })} autoComplete="name" required /></Field>
            <Field label="Job title" hint="Optional"><input className="input" value={form.jobTitle} onChange={(event) => set({ jobTitle: event.target.value })} autoComplete="organization-title" /></Field>
            <div className="sm:col-span-2"><Field label="Organisation" hint="The company or institution whose freight you measure"><input className="input" value={form.organisation} onChange={(event) => set({ organisation: event.target.value })} autoComplete="organization" required /></Field></div>
            <Field label="Industry"><IndustrySelect value={form.industry} onChange={(industry) => set({ industry })} /></Field>
            <Field label="City" hint="Optional"><input className="input" value={form.city} onChange={(event) => set({ city: event.target.value })} autoComplete="address-level2" /></Field>
          </div>
        )}
        <Field label="Work email"><input className="input" type="email" value={form.email} onChange={(event) => set({ email: event.target.value })} autoComplete="email" required /></Field>
        <Field label="Password" hint={mode === "signup" ? "At least 10 characters. A short phrase works well." : undefined}><PasswordInput value={form.password} onChange={(password) => set({ password })} autoComplete={mode === "signup" ? "new-password" : "current-password"} /></Field>
        {error && <p className="callout callout-warn text-[13px]" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy && <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />}{mode === "signin" ? "Sign in" : "Create account"}</button>
        <p className="text-[12.5px] leading-relaxed text-grey-600">{mode === "signin" ? "Your saved work opens as soon as you sign in. Anything you saved as a guest during this visit is added to it." : "Anything you saved as a guest during this visit becomes the first work in your new account."}</p>
        <StorageNote />
      </form>
    </div>
  );
}

function WorkspaceCard() {
  const sync = useAccount((value) => value.sync);
  const rows = useComputed();
  const local = useMemo(() => totals(rows), [rows]);
  const [summary, setSummary] = useState<WorkspaceSummary>();
  const [error, setError] = useState<string>();
  useEffect(() => { workspaceSummary().then(setSummary, (caught) => setError(message(caught))); }, [sync.version]);
  const server = summary?.summary;
  const matches = server ? Math.abs(server.wtwKg - local.wtwKg) < Math.max(1, local.wtwKg * 1e-6) && server.shipments === rows.length : false;
  return (
    <Card title="Cloud workspace" description="Changes sync automatically a few seconds after you make them." icon={<CloudUpload size={18} aria-hidden="true" />} className="xl:col-span-2">
      <div className="grid gap-4 md:grid-cols-[1.1fr_1fr_1fr]">
        <div className="rounded-xl bg-stone-50 p-4">
          <p className="flex items-center gap-2 text-sm font-bold"><SyncIcon status={sync.status} size={16} /> {syncLabel(sync)}</p>
          <p className="mt-1 text-[13px] text-grey-600">{sync.version ? `Version ${sync.version}` : "No copy in your account yet"}{summary?.device ? ` · last from ${summary.device}` : ""}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary btn-sm" onClick={retrySync} disabled={sync.status === "syncing" || sync.status === "conflict"}>Sync now</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void downloadAccountExport()}><Download size={14} aria-hidden="true" /> Download my data</button>
          </div>
        </div>
        <div className="rounded-xl border border-stone-200 p-4">
          <p className="text-xs font-semibold text-grey-600">This browser</p>
          <p className="num mt-1 text-xl font-bold">{emissionsText(local.wtwKg)}</p>
          <p className="text-[13px] text-grey-600">{fmt(rows.length)} shipments · {fmt(local.tonneKm / 1e6, 2)} million t-km</p>
        </div>
        <div className="rounded-xl border border-stone-200 p-4">
          <p className="text-xs font-semibold text-grey-600">Account copy, recalculated on the server</p>
          {server ? <>
            <p className="num mt-1 text-xl font-bold">{emissionsText(server.wtwKg)}</p>
            <p className="text-[13px] text-grey-600">{fmt(server.shipments)} shipments{server.calculated < server.shipments ? ` (${fmt(server.shipments - server.calculated)} not calculable)` : ""}</p>
            {matches && <p className="mt-1 flex items-center gap-1 text-[12.5px] font-semibold text-ok"><CheckCircle2 size={13} aria-hidden="true" /> Matches this browser</p>}
          </> : <p className="mt-1 text-[13px] text-grey-600">{error ?? (summary ? "Nothing synced yet." : "Loading…")}</p>}
        </div>
      </div>
      {server && Object.keys(server.byMode).length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {Object.entries(server.byMode).sort((a, b) => b[1] - a[1]).map(([mode, kg]) => <span key={mode} className="badge badge-stone"><span className="dot" style={{ background: `var(--mode-${mode})` }} aria-hidden="true" />{MODE_LABELS[mode as TransportMode]} {emissionsText(kg)}</span>)}
        </div>
      )}
    </Card>
  );
}

function ProfileCard() {
  const user = useAccount((value) => value.user)!;
  const toast = useToast();
  const [form, setForm] = useState({ name: user.name, organisation: user.organisation, industry: user.industry ?? "", city: user.city ?? "", jobTitle: user.jobTitle });
  const [busy, setBusy] = useState(false);
  const dirty = form.name !== user.name || form.organisation !== user.organisation || form.industry !== (user.industry ?? "") || form.city !== (user.city ?? "") || form.jobTitle !== user.jobTitle;
  return (
    <Card title="Profile" description={`Signed in as ${user.email} since ${formatDate(user.createdAt.slice(0, 10))}.`} icon={<UserRound size={18} aria-hidden="true" />}>
      <form className="grid gap-4" onSubmit={async (event) => { event.preventDefault(); setBusy(true); try { await updateProfile(form); toast({ tone: "ok", message: "Profile saved." }); } catch (caught) { toast({ tone: "warn", message: message(caught) }); } finally { setBusy(false); } }}>
        <Field label="Name"><input className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} autoComplete="name" /></Field>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field label="Organisation"><input className="input" value={form.organisation} onChange={(event) => setForm({ ...form, organisation: event.target.value })} autoComplete="organization" /></Field>
          <Field label="Job title"><input className="input" value={form.jobTitle} onChange={(event) => setForm({ ...form, jobTitle: event.target.value })} autoComplete="organization-title" /></Field>
          <Field label="Industry"><IndustrySelect value={form.industry} onChange={(industry) => setForm({ ...form, industry })} /></Field>
          <Field label="City"><input className="input" value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} autoComplete="address-level2" /></Field>
        </div>
        <button type="submit" className="btn btn-primary justify-self-start" disabled={!dirty || busy}>Save profile</button>
      </form>
    </Card>
  );
}

function ReportsCard() {
  const version = useAccount((value) => value.sync.version);
  const [reports, setReports] = useState<ReportInfo[]>();
  useEffect(() => { listReports().then(setReports, () => setReports([])); }, [version]);
  const label = (format: string) => EXPORT_FORMATS.find((item) => item.id === format)?.label ?? format;
  return (
    <Card title="Report history" description="Every report generated while signed in, on any device." icon={<FileClock size={18} aria-hidden="true" />}>
      {!reports ? <p className="text-[13px] text-grey-600">Loading…</p> : reports.length === 0 ? <p className="text-[13px] text-grey-600">No reports yet. Reports you export from the Reports page appear here.</p> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Generated</th><th>Period</th><th>Format</th><th className="right">Emissions</th></tr></thead>
          <tbody>{reports.slice(0, 12).map((report) => <tr key={report.id}><td>{formatDate(report.createdAt.slice(0, 10))}</td><td>{report.period}</td><td>{label(report.format)}</td><td className="right num">{emissionsText(report.wtwKg)}</td></tr>)}</tbody>
        </table></div>
      )}
    </Card>
  );
}

function SecurityCard() {
  const toast = useToast();
  const [sessions, setSessions] = useState<SessionInfo[]>();
  const [pw, setPw] = useState({ current: "", next: "" });
  const [busy, setBusy] = useState(false);
  const refresh = () => listSessions().then(setSessions, () => setSessions([]));
  useEffect(() => { void refresh(); }, []);
  return (
    <Card title="Security" description="Change your password and manage where you are signed in." icon={<KeyRound size={18} aria-hidden="true" />}>
      <form className="grid gap-3" onSubmit={async (event) => { event.preventDefault(); setBusy(true); try { await changePassword(pw.current, pw.next); setPw({ current: "", next: "" }); toast({ tone: "ok", message: "Password changed. Other sessions were signed out." }); void refresh(); } catch (caught) { toast({ tone: "warn", message: message(caught) }); } finally { setBusy(false); } }}>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <Field label="Current password"><PasswordInput value={pw.current} onChange={(current) => setPw({ ...pw, current })} autoComplete="current-password" /></Field>
          <Field label="New password" hint="At least 10 characters"><PasswordInput value={pw.next} onChange={(next) => setPw({ ...pw, next })} autoComplete="new-password" /></Field>
        </div>
        <button type="submit" className="btn btn-secondary btn-sm justify-self-start" disabled={busy || !pw.current || pw.next.length < 10}>Change password</button>
      </form>
      <div className="mt-5 border-t border-stone-200 pt-4">
        <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-bold">Active sessions</h3>
          {sessions && sessions.length > 1 && <button type="button" className="btn btn-ghost btn-sm" onClick={async () => { try { const { revoked } = await revokeOtherSessions(); toast({ tone: "ok", message: `Signed out ${revoked} other session${revoked === 1 ? "" : "s"}.` }); } catch (caught) { toast({ tone: "warn", message: message(caught) }); } void refresh(); }}>Sign out other sessions</button>}
        </div>
        <ul className="mt-2 grid gap-2">
          {(sessions ?? []).map((session) => (
            <li key={session.id} className="flex items-center gap-3 rounded-lg bg-stone-50 px-3 py-2.5 text-[13px]">
              <LaptopMinimal size={16} className="shrink-0 text-grey-600" aria-hidden="true" />
              <span className="min-w-0 flex-1"><span className="font-semibold">{session.device}</span>{session.current && <span className="badge badge-ok ml-2">This browser</span>}<span className="block text-xs text-grey-600">Active {relative(session.lastSeenAt)} · signed in {formatDate(session.createdAt.slice(0, 10))}</span></span>
              {!session.current && <button type="button" className="btn btn-ghost btn-sm" onClick={async () => { try { await revokeSession(session.id); } catch (caught) { toast({ tone: "warn", message: message(caught) }); } void refresh(); }}>Sign out</button>}
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function ActivityCard() {
  const version = useAccount((value) => value.sync.version);
  const [activity, setActivity] = useState<ActivityInfo[]>();
  useEffect(() => { listActivity().then(setActivity, () => setActivity([])); }, [version]);
  return (
    <Card title="Account activity" description="Sign-ins, syncs, reports and security changes." icon={<History size={18} aria-hidden="true" />}>
      <ol className="grid gap-2.5">
        {(activity ?? []).slice(0, 10).map((item, i) => (
          <li key={i} className="flex gap-3 text-[13px]"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-maroon-400" aria-hidden="true" /><span className="min-w-0 flex-1"><span className="font-semibold">{ACTIVITY[item.kind] ?? item.kind}</span>{item.detail && <span className="text-grey-600"> · {item.detail}</span>}</span><span className="shrink-0 text-xs text-grey-500">{relative(item.at)}</span></li>
        ))}
        {activity?.length === 0 && <li className="text-[13px] text-grey-600">No activity yet.</li>}
      </ol>
    </Card>
  );
}

function DangerCard() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  return (
    <section className="card card-pad border-maroon-200 xl:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div><h2 className="card-title">Delete account</h2><p className="mt-0.5 text-[13px] text-grey-600">Permanently removes your account, its workspace copy, report history and sessions from TEMT's server.</p></div>
        <button type="button" className="btn btn-danger btn-sm" onClick={() => setOpen(true)}><Trash2 size={15} aria-hidden="true" /> Delete account</button>
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Delete your TEMT account?" footer={<>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={!password || busy} onClick={async () => { setBusy(true); setError(undefined); try { await deleteAccount(password); setOpen(false); } catch (caught) { setError(message(caught)); } finally { setBusy(false); } }}>Delete permanently</button>
      </>}>
        <div className="grid gap-4">
          <p className="text-[14px] text-grey-700">This cannot be undone. Your workspace is also removed from this browser. Download your data first if you may need it.</p>
          <Field label="Confirm with your password"><PasswordInput value={password} onChange={setPassword} autoComplete="current-password" /></Field>
          {error && <p className="callout callout-warn text-[13px]" role="alert">{error}</p>}
        </div>
      </Modal>
    </section>
  );
}

export function AccountView() {
  const account = useAccount((value) => value);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const toast = useToast();
  if (account.status === "loading") return <div className="grid min-h-[40vh] place-items-center text-grey-600"><LoaderCircle className="animate-spin" aria-label="Loading account" /></div>;
  if (account.status === "unavailable") {
    return (
      <div>
        <PageHeader eyebrow="Account" title="Account" description="Sign-in needs TEMT's server, which could not be reached." />
        <p className="callout callout-info max-w-2xl text-[14px]">You can still calculate. If you were signed in, your work stays in this browser and syncs to your account when the server is back. Try again in a minute: a sleeping server can take up to a minute to wake.</p>
      </div>
    );
  }
  if (account.status === "signed-out") {
    return (
      <div>
        <PageHeader eyebrow="Account" title="You are not signed in" description="As a guest you can try everything, but nothing is saved. Sign in or create a free account to save shipments and reports to your organisation's workspace in the cloud." />
        <Link prefetch={false} href="/signin/?next=/app/account/" className="btn btn-primary"><LogIn size={16} aria-hidden="true" /> Sign in or create an account</Link>
      </div>
    );
  }
  const user = account.user!;
  return (
    <div>
      <PageHeader eyebrow="Account" title={user.name} description={[user.jobTitle, user.organisation, user.industry, user.city].filter(Boolean).join(" · ") || user.email}
        actions={<button type="button" className="btn btn-secondary" onClick={() => setConfirmSignOut(true)}><LogOut size={16} aria-hidden="true" /> Sign out</button>} />
      <div className="mb-6"><StorageNote /></div>
      <div className="grid gap-6 xl:grid-cols-2">
        <WorkspaceCard />
        <ProfileCard />
        <SecurityCard />
        <ReportsCard />
        <ActivityCard />
        <DangerCard />
      </div>
      <Modal open={confirmSignOut} onClose={() => setConfirmSignOut(false)} title="Sign out of TEMT?" footer={<>
        <button type="button" className="btn btn-ghost" onClick={() => setConfirmSignOut(false)}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={async () => { const { synced } = await signOut(); setConfirmSignOut(false); if (!synced) toast({ tone: "warn", message: "Some changes had not reached your account. They stay in this browser and sync when you next sign in here." }); }}>Sign out</button>
      </>}>
        <p className="text-[14px] text-grey-700">Your work stays saved in your account. Signing out removes it from this browser, so the next person here starts as a guest.</p>
      </Modal>
    </div>
  );
}

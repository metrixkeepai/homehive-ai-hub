import { ViewToggle, useViewMode } from "./ViewToggle";
import { Plus, Users } from "lucide-react";
import { useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useStore } from "./store";
import { openUpgrade } from "./Upgrade";
import {
  membershipDirectory,
  sendMemberRecovery,
  manageMember,
  inviteMember,
  type DirectoryEntry,
} from "@/lib/membership.functions";
import { toast } from "sonner";

export function Membership({ id, section }: { id?: string; section: "team" | "family" }) {
  const { current, properties, email } = useStore(),
    cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<DirectoryEntry | null>(null);
  const [filter, setFilter] = useState("");
  const [mode, setMode] = useViewMode(section);
  const key = ["members", email, current.ownerId, current.id];
  const q = useQuery({
    queryKey: key,
    // Opening a form against the initial empty identity can remount it mid-entry.
    enabled: Boolean(email),
    refetchInterval: 20_000,
    queryFn: () =>
      membershipDirectory({ data: { ownerId: current.ownerId, workspaceId: current.id } }),
  });
  const saved = () => {
    setOpen(false);
    setEdit(null);
    void cache.invalidateQueries({ queryKey: ["members"] });
  };
  const action = useMutation({
    mutationFn: manageMember,
    onSuccess: saved,
    onError: (e: Error) => toast.error(e.message),
  });
  const invite = useMutation({
    mutationFn: inviteMember,
    onSuccess: () => {
      saved();
      toast.success("Invitation queued for delivery.");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const recover = useMutation({
    mutationFn: sendMemberRecovery,
    onSuccess: () => toast.success("Password reset requested."),
    onError: (e: Error) => toast.error(e.message),
  });
  const resend = (member: DirectoryEntry) =>
    invite.mutate({
      data: {
        ownerId: current.ownerId,
        workspaceId: current.id,
        name: member.display_name,
        email: member.email,
        role: member.role,
        resend: true,
        assignment: member.assignment_id,
      },
    });
  const title = section === "family" ? "Family" : "Team";
  const member = q.data?.entries.find((v) => v.id === id);
  const start = () => {
    if (q.data && q.data.limit !== null && q.data.used >= q.data.limit) {
      openUpgrade({
        ok: false,
        reason: "limit",
        feature: "users",
        max: q.data.limit,
        label: "members",
      });
      return;
    }
    setEdit(null);
    setOpen(true);
  };
  if (q.isPending) return <p className="p-8">Loading members…</p>;
  if (q.error || !q.data)
    return <p className="p-8">{q.error?.message ?? "Members unavailable."}</p>;
  if (id && !member) return <p className="p-8">Member unavailable.</p>;
  const entries = q.data.entries.filter((m) => m.state !== "removed");
  const visible = entries.filter((m) =>
    (m.display_name + " " + m.email).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const active = 1 + entries.filter((m) => m.state === "active").length;
  const pending = entries.filter((m) => ["invited", "delivery uncertain"].includes(m.state)).length;
  const empty = filter.trim()
    ? "No matching members."
    : section === "family"
      ? "No family members yet."
      : "No team members yet.";
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 md:px-6">
      <nav className="text-sm text-muted-foreground">
        <Link to="/app">Home</Link> /{" "}
        <Link to="/app/$section" params={{ section }}>
          {title}
        </Link>
      </nav>
      {member ? (
        <>
          <section className="rounded-3xl bg-midnight-glow p-8 text-midnight-foreground">
            <h1 className="font-display text-4xl">{member.display_name}</h1>
            <p>{member.email}</p>
            <p className="capitalize">
              {member.state} · {member.role}
            </p>
          </section>
          <section className="rounded-2xl border bg-card p-6">
            <h2 className="font-display text-2xl">Access</h2>
            <p>
              {current.name} ·{" "}
              {properties.find((p) => p.id === member.assignment_id)?.title ?? "Workspace"}
            </p>
            <p>Invited {new Date(member.invited_at).toLocaleDateString("en-GB")}</p>
            {member.joined_at && (
              <p>Joined {new Date(member.joined_at).toLocaleDateString("en-GB")}</p>
            )}
            {q.data.canManage && member.state !== "removed" && (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button
                  onClick={() => {
                    setEdit(member);
                    setOpen(true);
                  }}
                >
                  Edit member
                </Button>
                {["invited", "expired", "delivery uncertain"].includes(member.state) && (
                  <Button disabled={invite.isPending} onClick={() => resend(member)}>
                    Resend invite
                  </Button>
                )}
                {member.temporarySetup && (
                  <Button
                    disabled={invite.isPending}
                    variant="outline"
                    onClick={() => resend(member)}
                  >
                    Reset temporary password
                  </Button>
                )}
                {member.state === "active" && (
                  <Button
                    disabled={recover.isPending}
                    variant="outline"
                    onClick={() => recover.mutate({ data: { id: member.id } })}
                  >
                    Send password reset
                  </Button>
                )}
                {["active", "inactive"].includes(member.state) && (
                  <Button
                    disabled={action.isPending}
                    onClick={() =>
                      action.mutate({
                        data: {
                          id: member.id,
                          action: member.state === "active" ? "deactivate" : "reactivate",
                        },
                      })
                    }
                  >
                    {member.state === "active" ? "Deactivate" : "Reactivate"}
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={action.isPending}
                  onClick={() => {
                    if (window.confirm("Remove this person’s workspace access?"))
                      action.mutate({ data: { id: member.id, action: "remove" } });
                  }}
                >
                  Remove member
                </Button>
              </div>
            )}
          </section>
        </>
      ) : (
        <>
          <header className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="flex items-center gap-3 font-display text-4xl">
                <Users className="h-7 w-7 text-primary" />
                {title}
              </h1>
              <p className="mt-2 text-muted-foreground">
                {section === "family"
                  ? "Share your home with the people who live in it."
                  : "Manage the people who share your workspace."}
              </p>
            </div>
            {q.data.canManage && (
              <button
                onClick={start}
                className="flex items-center gap-2 rounded-full bg-aurora px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-glow"
              >
                <Plus className="h-4 w-4" />
                Invite member
              </button>
            )}
          </header>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              ["Total members", active + pending],
              ["Active", active],
            ].map(([label, value]) => (
              <div key={label} className="rounded-2xl border bg-card p-4 shadow-soft">
                <p className="font-display text-2xl">{value}</p>
                <p className="text-sm text-muted-foreground">{label}</p>
              </div>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            {q.data.used} / {q.data.limit ?? "unlimited"} seats · Owner, active members and pending
            invitations
          </p>
          <div className="flex items-center gap-3">
            <input
              aria-label="Filter members"
              placeholder="Filter members…"
              className="min-w-0 flex-1 rounded-full border bg-card px-4 py-2"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <ViewToggle mode={mode} onChange={setMode} />
          </div>
          {mode === "table" ? (
            <div className="overflow-x-auto rounded-2xl border bg-card shadow-soft">
              <table className="w-full text-left text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    {["Name", "Email", "Status", "Role"].map((label) => (
                      <th key={label} className="p-4">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((m) => (
                    <tr key={m.id} className="border-t">
                      <td className="p-4">
                        <Link
                          to="/app/$section/$id"
                          params={{ section, id: m.id }}
                          className="font-semibold"
                        >
                          {m.display_name}
                        </Link>
                      </td>
                      <td className="p-4">{m.email}</td>
                      <td className="p-4 capitalize">{m.state}</td>
                      <td className="p-4 capitalize">{m.role}</td>
                    </tr>
                  ))}
                  {!visible.length && (
                    <tr>
                      <td colSpan={4} className="p-8 text-center text-muted-foreground">
                        {empty}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : visible.length ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {visible.map((m) => (
                <Link
                  key={m.id}
                  to="/app/$section/$id"
                  params={{ section, id: m.id }}
                  className="rounded-2xl border bg-card p-5 shadow-soft"
                >
                  <strong>{m.display_name}</strong>
                  <p className="text-sm text-muted-foreground">{m.email}</p>
                  <span className="mt-2 inline-block rounded-full bg-primary/10 px-2 py-1 text-xs font-semibold capitalize text-primary">
                    {m.state}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border bg-card p-8 text-center text-muted-foreground shadow-soft">
              {empty}
            </div>
          )}
        </>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>{edit ? "Edit member" : "Invite member"}</DialogTitle>
          <form
            key={edit?.id ?? "invite"}
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const v = new FormData(e.currentTarget),
                name = String(v.get("name")),
                role = v.get("role") === "admin" ? "admin" : "member";
              if (edit) {
                action.mutate({ data: { id: edit.id, action: "edit", name, role } });
                return;
              }
              invite.mutate({
                data: {
                  ownerId: current.ownerId,
                  workspaceId: current.id,
                  name,
                  email: String(v.get("email")),
                  temporaryPassword: String(v.get("temporaryPassword") || "") || undefined,
                  role,
                  assignment: String(v.get("assignment") ?? "") || null,
                },
              });
            }}
          >
            <label>
              Name
              <input
                className="block w-full rounded-xl border p-2"
                required
                name="name"
                maxLength={120}
                defaultValue={edit?.display_name}
              />
            </label>
            {!edit && (
              <>
                <label>
                  Email
                  <input
                    className="block w-full rounded-xl border p-2"
                    name="email"
                    required
                    type="email"
                  />
                </label>
                <label>
                  Property / location
                  <select className="block w-full rounded-xl border p-2" name="assignment">
                    <option value="">Whole workspace</option>
                    {properties.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label>
              Role
              <select
                className="block w-full rounded-xl border p-2"
                name="role"
                defaultValue={edit?.role ?? "member"}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </label>
            {!edit && (
              <div>
                <label>
                  Temporary password
                  <input
                    name="temporaryPassword"
                    autoComplete="off"
                    minLength={8}
                    maxLength={72}
                    className="block w-full rounded-xl border p-2"
                  />
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={(e) => {
                    const input = e.currentTarget.form?.elements.namedItem("temporaryPassword");
                    if (input instanceof HTMLInputElement)
                      input.value = Array.from(crypto.getRandomValues(new Uint8Array(18)), (n) =>
                        n.toString(16).padStart(2, "0"),
                      ).join("");
                  }}
                >
                  Generate temporary password
                </Button>
              </div>
            )}
            <Button disabled={invite.isPending || action.isPending}>
              {edit ? "Save changes" : "Send invitation"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}

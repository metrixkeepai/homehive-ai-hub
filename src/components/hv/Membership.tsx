import { useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useStore } from "./store";
import { openUpgrade } from "./Upgrade";
import {
  membershipDirectory,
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
  const key = ["members", email, current.ownerId, current.id];
  const q = useQuery({
    queryKey: key,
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
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-8">
      <nav>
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
                  <Button
                    disabled={invite.isPending}
                    onClick={() =>
                      invite.mutate({
                        data: {
                          ownerId: current.ownerId,
                          workspaceId: current.id,
                          name: member.display_name,
                          email: member.email,
                          role: member.role,
                          assignment: member.assignment_id,
                        },
                      })
                    }
                  >
                    Resend invite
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
          <header className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="font-display text-4xl">{title}</h1>
            {q.data.canManage && <Button onClick={start}>Invite member</Button>}
          </header>
          <p>
            {q.data.used} / {q.data.limit ?? "unlimited"} seats · Owner, active members and pending
            invitations
          </p>
          <input
            aria-label="Filter members"
            placeholder="Filter members…"
            className="w-full rounded-full border bg-card px-4 py-2"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            {q.data.entries
              .filter((m) =>
                (m.display_name + " " + m.email).toLowerCase().includes(filter.toLowerCase()),
              )
              .map((m) => (
                <Link
                  key={m.id}
                  to="/app/$section/$id"
                  params={{ section, id: m.id }}
                  className="rounded-2xl border bg-card p-5"
                >
                  <strong>{m.display_name}</strong>
                  <p>{m.email}</p>
                  <span className="capitalize">{m.state}</span>
                </Link>
              ))}
          </div>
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
            <Button disabled={invite.isPending || action.isPending}>
              {edit ? "Save changes" : "Send invitation"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}

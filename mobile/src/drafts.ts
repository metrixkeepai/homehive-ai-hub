import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { vault, native } from "./session";
const memory = new Map<string, string>();
let pending: Promise<unknown> = Promise.resolve();
const queue = <T>(work: () => Promise<T>): Promise<T> => {
  const run = pending.then(work, work);
  pending = run.catch(() => {});
  return run;
};
const options = { directory: Directory.Library, encoding: Encoding.UTF8 } as const;
function bytes64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 16384)
    text += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(text);
}
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function keyFor(user: string, create: boolean) {
  const name = "draft-key-" + user;
  let raw = await vault.getItem(name);
  if (!raw && create) {
    raw = bytes64(crypto.getRandomValues(new Uint8Array(32)));
    await vault.setItem(name, raw);
  }
  return raw
    ? crypto.subtle.importKey("raw", decode(raw), "AES-GCM", false, ["encrypt", "decrypt"])
    : null;
}
const location = (user: string, ws: string | null) =>
  "matrixkeep-drafts/" + user + "/" + (ws ?? "personal");
const pointer = (user: string, ws: string | null) =>
  "draft-pointer-" + user + "-" + (ws ?? "personal");
const remove = (path: string) =>
  Filesystem.deleteFile({ path, directory: options.directory }).catch(() => {});
export const saveDraft = (user: string, ws: string | null, value: string | null) =>
  queue(async () => {
    const dir = location(user, ws);
    if (!native) {
      if (value) memory.set(dir, value);
      else memory.delete(dir);
      return;
    }
    const p = pointer(user, ws),
      previous = await vault.getItem(p);
    if (!value) {
      if (previous) {
        await vault.removeItem(p);
        await remove(dir + "/" + previous);
      }
      return;
    }
    const key = await keyFor(user, true);
    if (!key) throw Error("Device draft encryption is unavailable.");
    const iv = crypto.getRandomValues(new Uint8Array(12)),
      filename = crypto.randomUUID();
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(dir) },
      key,
      new TextEncoder().encode(value),
    );
    await Filesystem.writeFile({
      ...options,
      path: dir + "/" + filename,
      recursive: true,
      data: JSON.stringify([Date.now(), bytes64(iv), bytes64(new Uint8Array(cipher))]),
    });
    await vault.setItem(p, filename);
    if (previous) await remove(dir + "/" + previous);
  });
export const readDraft = (user: string, ws: string | null) =>
  queue(async () => {
    const dir = location(user, ws);
    if (!native) return memory.get(dir) ?? null;
    const p = pointer(user, ws),
      filename = await vault.getItem(p);
    if (!filename) return null;
    const key = await keyFor(user, false);
    if (!key) {
      await vault.removeItem(p);
      return null;
    }
    const [when, nonce, cipher] = JSON.parse(
      String((await Filesystem.readFile({ ...options, path: dir + "/" + filename })).data),
    );
    if (Date.now() - when > 86400000) {
      await vault.removeItem(p);
      await remove(dir + "/" + filename);
      return null;
    }
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decode(nonce), additionalData: new TextEncoder().encode(dir) },
      key,
      decode(cipher),
    );
    return new TextDecoder().decode(plain);
  });
export const discardAccountDrafts = (user: string) =>
  queue(async () => {
    for (const path of memory.keys())
      if (path.startsWith("matrixkeep-drafts/" + user + "/")) memory.delete(path);
    await vault.removeItem("draft-key-" + user);
    if (native)
      await Filesystem.rmdir({
        path: "matrixkeep-drafts/" + user,
        directory: options.directory,
        recursive: true,
      }).catch(() => {});
  });

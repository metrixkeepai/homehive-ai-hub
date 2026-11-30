import { createClient } from "@supabase/supabase-js";
import { Capacitor } from "@capacitor/core";
import { SecureStorage, KeychainAccess } from "@aparajita/capacitor-secure-storage";
import { NativeBiometric } from "@capgo/capacitor-native-biometric";
import type { Database } from "../../src/integrations/supabase/types";
export const environment = __MOBILE_ENV__;
export const native = Capacitor.isNativePlatform();
const memory = new Map<string, string>();
export const vault = {
  async getItem(key: string): Promise<string | null> {
    if (!native) return memory.get(key) ?? null;
    const value = await SecureStorage.get(key, false, false);
    return typeof value === "string" ? value : null;
  },
  async setItem(key: string, value: string) {
    if (native)
      await SecureStorage.set(key, value, false, false, KeychainAccess.whenUnlockedThisDeviceOnly);
    else memory.set(key, value);
  },
  async removeItem(key: string) {
    if (native) await SecureStorage.remove(key, false);
    else memory.delete(key);
  },
};
export async function verifyDevice() {
  if (!native || !(await NativeBiometric.isAvailable({ useFallback: true })).isAvailable)
    throw Error("Device unlock is unavailable. Sign in again or enable a device credential.");
  await NativeBiometric.verifyIdentity({
    reason: "Unlock MatrixKeep",
    title: "Unlock MatrixKeep",
    useFallback: true,
  });
}
export const db = createClient<Database>(environment.supabase, environment.key, {
  auth: {
    storage: vault,
    storageKey: "matrixkeep-" + environment.env,
    flowType: "pkce",
    detectSessionInUrl: false,
    autoRefreshToken: true,
    persistSession: true,
  },
  global: {
    fetch: (input, init) => {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
      if (
        headers.get("Authorization") === "Bearer " + environment.key &&
        environment.key.startsWith("sb_publishable_")
      )
        headers.delete("Authorization");
      return fetch(input, { ...init, headers });
    },
  },
});

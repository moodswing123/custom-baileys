import fs from "node:fs";
import path from "node:path";
import {
  AuthenticationCreds,
  AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  SignalDataTypeMap,
} from "@whiskeysockets/baileys";

/**
 * Atomic single-file auth state inspired by @itsliaaa/baileys.
 * Prevents multi-file disk thrashing and session corruption on Pterodactyl & Termux.
 */
export async function useSingleFileAuthState(filePath = "./auth_session.json"): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  clearState: () => Promise<void>;
}> {
  const dir = path.dirname(filePath);
  if (dir && dir !== ".") {
    await fs.promises.mkdir(dir, { recursive: true });
  }

  let creds: AuthenticationCreds;
  let keys: Record<string, Record<string, any>> = {};

  if (fs.existsSync(filePath)) {
    try {
      const raw = await fs.promises.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw, BufferJSON.reviver);
      creds = parsed.creds || initAuthCreds();
      keys = parsed.keys || {};
    } catch {
      creds = initAuthCreds();
      keys = {};
    }
  } else {
    creds = initAuthCreds();
  }

  let writeTimer: NodeJS.Timeout | null = null;
  let writing = false;
  let pendingWrite = false;

  const flushToDisk = async () => {
    if (writing) {
      pendingWrite = true;
      return;
    }
    writing = true;
    try {
      const tmpPath = `${filePath}.tmp`;
      const serialized = JSON.stringify({ creds, keys }, BufferJSON.replacer);
      await fs.promises.writeFile(tmpPath, serialized, "utf8");
      await fs.promises.rename(tmpPath, filePath);
    } catch (err) {
      console.error("[VICTORY-SESSION] Failed to persist session:", err);
    } finally {
      writing = false;
      if (pendingWrite) {
        pendingWrite = false;
        await flushToDisk();
      }
    }
  };

  const scheduleSave = () => {
    if (writeTimer) clearTimeout(writeTimer);
    writeTimer = setTimeout(() => {
      flushToDisk();
    }, 350);
  };

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        const data: { [id: string]: SignalDataTypeMap[T] } = {};
        for (const id of ids) {
          let value = keys[type]?.[id];
          if (type === "app-state-sync-key" && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value);
          }
          if (value) data[id] = value;
        }
        return data;
      },
      set: async (data: any) => {
        for (const category in data) {
          keys[category] = keys[category] || {};
          for (const id in data[category]) {
            const value = data[category][id];
            if (value) keys[category][id] = value;
            else delete keys[category][id];
          }
        }
        scheduleSave();
      },
    },
  };

  return {
    state,
    saveCreds: flushToDisk,
    clearState: async () => {
      if (writeTimer) clearTimeout(writeTimer);
      await fs.promises.unlink(filePath).catch(() => {});
    },
  };
}

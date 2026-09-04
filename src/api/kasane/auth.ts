import { getKasaneClient, resetKasaneClient } from "./client";
import { kasaneConfig } from "./config";

let cachedToken: string | null = null;
let inflightToken: Promise<string> | null = null;

/**
 * 有効なトークンを返す。無ければ/失効していればログインする。
 * 同時呼び出しは1回のログインに集約する。
 */
export async function ensureToken(): Promise<string> {
  if (cachedToken) {
    return cachedToken;
  }
  if (!inflightToken) {
    inflightToken = (async () => {
      const client = await getKasaneClient();
      const res = await client.auth.login({
        username: kasaneConfig.username,
        password: kasaneConfig.password,
      });
      cachedToken = res.token;
      return res.token;
    })().finally(() => {
      inflightToken = null;
    });
  }
  return inflightToken;
}

/** トークンを破棄する（401受信時など）。 */
export function clearToken(): void {
  cachedToken = null;
  resetKasaneClient();
}

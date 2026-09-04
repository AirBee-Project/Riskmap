import { KasaneClient } from "@airbee-project/kasane-client";
import { kasaneConfig } from "./config";

let clientPromise: Promise<KasaneClient> | null = null;
let clientInstance: KasaneClient | null = null;

/**
 * Kasane 公式クライアント（KasaneClient）を取得する。
 * 未接続の場合は自動的に connect() を実行する。
 */
export async function getKasaneClient(): Promise<KasaneClient> {
  if (clientInstance) {
    return clientInstance;
  }
  if (!clientPromise) {
    clientPromise = KasaneClient.connect(
      kasaneConfig.baseUrl,
      kasaneConfig.username,
      kasaneConfig.password,
    ).then((client) => {
      clientInstance = client;
      return client;
    });
  }
  return clientPromise;
}

/**
 * クライアントインスタンスと認証をリセットする。
 */
export function resetKasaneClient(): void {
  if (clientInstance) {
    clientInstance.logout();
    clientInstance = null;
  }
  clientPromise = null;
}

/// <reference types="vite/client" />

// viteへの型追加
interface ImportMetaEnv {
  readonly VITE_KASANE_API_BASE_URL: string;
  readonly VITE_KASANE_USERNAME: string;
  readonly VITE_KASANE_PASSWORD: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** `bun run dev:trace` (vite --mode trace) のときだけ true。vite.config.ts の define で注入される */
declare const __KASANE_TRACE__: boolean;

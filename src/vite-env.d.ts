/// <reference types="vite/client" />

// viteへの型追加
interface ImportMetaEnv {
  readonly VITE_SID_BASE_URL?: string;
  readonly VITE_SID_PROXY_TARGET?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

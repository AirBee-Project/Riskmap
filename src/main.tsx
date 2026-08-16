import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./root.css";

// 旧バージョンのタイルキャッシュ。数百MB残りうるので一度だけ掃除する
indexedDB?.deleteDatabase("KasaneCacheDB");

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Failed to find the root element");

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

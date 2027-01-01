import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { ScreenNotice } from "./components/ScreenShare";
import { applyPalette, currentPalette } from "./lib/palette";

applyPalette(currentPalette());

// La misma página sirve a las dos ventanas: la app y el aviso de «están viendo tu pantalla».
const notice = (window as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } })
  .__TAURI_INTERNALS__?.metadata?.currentWindow?.label === "aviso-pantalla";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {notice ? <ScreenNotice /> : <App />}
  </React.StrictMode>,
);

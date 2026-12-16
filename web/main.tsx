// The client's entry: the page's one script.
import { createRoot } from "react-dom/client";
// For what it does when it is loaded: from then on the page follows the system's appearance.
import "./appearance.ts";
import { App } from "./app.tsx";

createRoot(document.getElementById("app")!).render(<App />);

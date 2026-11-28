import { render } from "solid-js/web";
import { App } from "./App.tsx";
import { connectLive } from "./live.ts";
import "./styles.css";
import "./looks.css";
import "./looks.ts";

const root = document.getElementById("root")!;

if (new URLSearchParams(location.search).has("mock")) {
  // Песочница интерфейса на фейковых данных: демон не нужен, в основной бандл не попадает.
  void import("./sandbox/index.tsx").then(({ Sandbox }) => render(() => <Sandbox />, root));
} else {
  connectLive();
  render(() => <App />, root);
}

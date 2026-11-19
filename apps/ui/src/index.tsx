import { render } from "solid-js/web";
import { App } from "./App.tsx";
import { connectLive } from "./live.ts";
import "./styles.css";

connectLive();
render(() => <App />, document.getElementById("root")!);

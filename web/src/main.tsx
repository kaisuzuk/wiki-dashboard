import { render } from "preact";
import { App } from "./App";
import { events } from "./events";
import "./app.css";

events.start();
render(<App />, document.getElementById("app")!);

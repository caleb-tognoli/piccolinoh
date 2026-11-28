import { render } from "preact";
// First: takes a sign-in out of the address bar before anything reads it.
import "./account";
import { JoinScreen } from "./JoinScreen";
import { wrappedToken } from "./lib/wrapped";
import { linkHash } from "./room";
import { SessionView } from "./SessionView";
import { session } from "./store";
import "./style.css";
import { WrappedPage } from "./WrappedPage";

function App() {
  const wrapped = wrappedToken(linkHash.value);
  if (wrapped) return <WrappedPage token={wrapped} />;
  return session.value ? <SessionView /> : <JoinScreen />;
}

render(<App />, document.getElementById("app")!);

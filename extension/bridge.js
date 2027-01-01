// Passes captured data from the page to the extension. Only runs in a capture tab.
if (/^#ytto=mp[34]-\d+$/.test(location.hash)) {
  const port = browser.runtime.connect();
  const relay = document.createElement("iframe");
  const viaPort = (message) => port.postMessage(message);
  const viaRelay = (message) => {
    if (relay.isConnected) relay.contentWindow.postMessage(message, new URL(relay.src).origin);
    else viaPort(message);
  };
  let kept;
  const giveKept = () => { if (kept) window.postMessage({ yttoKept: kept }, location.origin); };
  let pass;
  let early = []; // captured before the way out is known
  const use = (way) => {
    if (pass) return;
    pass = way;
    early.forEach(pass);
    early = undefined;
  };
  window.addEventListener("message", (e) => {
    if (e.source !== window || e.origin !== location.origin || !e.data?.ytto) return;
    if (e.data.type === "hello") giveKept(); // hook.js may start listening after the chunks were first offered
    else if (pass) pass(e.data);
    else early.push(e.data);
  });
  // Firefox's main process keeps a copy of everything sent through the port for minutes or longer, so the relay comes first.
  // The relay can't reach the background page from a private window.
  setTimeout(use, 5000, viaPort);
  port.onMessage.addListener((m) => {
    if (m.ready) return use(viaRelay);
    kept = m.kept;
    giveKept();
    relay.src = `${browser.runtime.getURL("relay.html")}#${m.session}`;
    relay.hidden = true;
    document.documentElement.append(relay);
  });
}

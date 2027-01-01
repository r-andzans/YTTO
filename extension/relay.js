// Runs in a hidden frame in the capture tab and passes its messages on to the background page.
const channel = new BroadcastChannel(location.hash.slice(1));
window.addEventListener("message", (e) => {
  if (e.source === parent && e.origin === "https://www.youtube.com") channel.postMessage(e.data);
});
channel.postMessage({ type: "ready" });

const $ = (id) => document.getElementById(id);
const form = document.querySelector("form");
let current; // { id, title } of the video in the active tab

const show = ({ busy, cancellable, text, percent, video = current }) => {
  $("controls").disabled = busy || !current;
  $("bar").hidden = !busy;
  $("cancel").hidden = !cancellable;
  if (percent === undefined) $("bar").removeAttribute("value");
  else $("bar").value = percent;
  if ($("status").textContent !== text) $("status").textContent = text;
  $("title").textContent = video?.title ?? "Open a YouTube video to download it.";
  $("thumb").hidden = !video;
  const src = video && `https://i.ytimg.com/vi/${encodeURIComponent(video.id)}/mqdefault.jpg`;
  if (src && $("thumb").src !== src) $("thumb").src = src;
};

const refresh = async () => show(await browser.runtime.sendMessage({ type: "status" }));

for (const [name, value] of Object.entries(localStorage)) {
  const input = form.querySelector(`input[name="${name}"][value="${value}"]`);
  if (input) input.checked = true;
}
form.addEventListener("change", (e) => localStorage.setItem(e.target.name, e.target.value));

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const choices = Object.fromEntries(new FormData(form));
  show(await browser.runtime.sendMessage({ type: "start", video: current, ...choices }));
});

$("cancel").addEventListener("click", async () => show(await browser.runtime.sendMessage({ type: "cancel" })));

browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  const id = tab.url?.startsWith("https://www.youtube.com/watch") && new URL(tab.url).searchParams.get("v");
  if (id) current = { id, title: tab.title.replace(/^\(\d+\+?\) | - YouTube$/g, "") };
  refresh();
  setInterval(refresh, 500);
});

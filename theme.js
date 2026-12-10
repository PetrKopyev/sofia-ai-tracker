const root = document.documentElement;
const KEY = "sofia-theme";
const paint = (t) => {
  root.dataset.theme = t;
  const b = document.getElementById("theme-toggle");
  if (b) b.textContent = t === "light" ? "☾" : "☀︎";
};
paint(localStorage.getItem(KEY) === "light" ? "light" : "dark");
document.addEventListener("DOMContentLoaded", () => {
  paint(root.dataset.theme);
  document.getElementById("theme-toggle").addEventListener("click", () => {
    const next = root.dataset.theme === "light" ? "dark" : "light";
    localStorage.setItem(KEY, next);
    paint(next);
  });
});

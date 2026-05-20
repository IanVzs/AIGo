// 仅使用 window.__TAURI__ 全局对象
let greetInputEl;
let greetMsgEl;

function getTauriInvoke() {
  if (typeof window === 'undefined') {
    return null;
  }

  const tauri =
    window.__TAURI__ ||
    (window.parent && window.parent !== window ? window.parent.__TAURI__ : undefined);

  if (!tauri) {
    return null;
  }

  if (tauri.core && typeof tauri.core.invoke === 'function') {
    return tauri.core.invoke.bind(tauri.core);
  }

  if (typeof tauri.invoke === 'function') {
    return tauri.invoke.bind(tauri);
  }

  return null;
}

async function greet() {
  // Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
  const invoke = getTauriInvoke();
  if (invoke) {
    greetMsgEl.textContent = await invoke("greet", { name: greetInputEl.value });
  }
}

window.addEventListener("DOMContentLoaded", () => {
  greetInputEl = document.querySelector("#greet-input");
  greetMsgEl = document.querySelector("#greet-msg");
  
  if (greetInputEl && greetMsgEl) {
    document.querySelector("#greet-form").addEventListener("submit", (e) => {
      e.preventDefault();
      greet();
    });
  }
});

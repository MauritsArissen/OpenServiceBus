import { useSyncExternalStore } from "react";

export type ThemePreference = "light" | "dark" | "system";

export const LS_THEME = "osb_theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

export function parsePreference(stored: string | null): ThemePreference {
  return stored === "light" || stored === "dark" ? stored : "system";
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): "light" | "dark" {
  if (preference === "system") return systemPrefersDark ? "dark" : "light";
  return preference;
}

let memory: string | null = null;
const listeners = new Set<() => void>();

function readPreference(): ThemePreference {
  try {
    return parsePreference(localStorage.getItem(LS_THEME));
  } catch {
    return parsePreference(memory);
  }
}

function apply() {
  const theme = resolveTheme(readPreference(), window.matchMedia(DARK_QUERY).matches);
  document.documentElement.classList.toggle("dark", theme === "dark");
  listeners.forEach((l) => l());
}

export function setThemePreference(preference: ThemePreference) {
  memory = preference;
  try {
    localStorage.setItem(LS_THEME, preference);
  } catch {
    memory = preference;
  }
  apply();
}

export function initTheme() {
  window.matchMedia(DARK_QUERY).addEventListener("change", apply);
  window.addEventListener("storage", (e) => {
    if (e.key === LS_THEME || e.key === null) apply();
  });
  apply();
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, readPreference);
}

export function useResolvedTheme(): "light" | "dark" {
  return useSyncExternalStore(subscribe, () =>
    document.documentElement.classList.contains("dark") ? "dark" : "light",
  );
}

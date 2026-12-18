/**
 * Which company's books this browser tab is working in. Kept per TAB, so switching company in one tab can never make
 * another open tab post into the wrong books. A new tab starts with the one last chosen.
 */
const KEY = "fin.book";

export function currentFinBook(): string | null {
  if (typeof window === "undefined") return null;
  try {
    let id = window.sessionStorage.getItem(KEY);
    if (id === null) {
      id = window.localStorage.getItem(KEY) ?? "";
      window.sessionStorage.setItem(KEY, id);
    }
    return id || null;
  } catch {
    return null;
  }
}

export function chooseFinBook(id: string | null): void {
  try {
    window.sessionStorage.setItem(KEY, id ?? "");
    window.localStorage.setItem(KEY, id ?? "");
  } catch {
    // Private windows may refuse storage: the default books are used.
  }
}

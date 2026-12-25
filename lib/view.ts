/** View choices remembered on this device only; never part of the shared league. */
const PREFIX = "fbb:view:";

export function readView(key: string): string | null {
  try {
    return localStorage.getItem(PREFIX + key);
  } catch {
    return null; // storage blocked: the default view is fine
  }
}

export function saveView(key: string, value: string): void {
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch {
    // storage blocked: the choice lasts until reload
  }
}

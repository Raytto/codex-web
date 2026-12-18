// Old gateways strictly validate the hello capability object. Negotiate new
// optional fields in the server's auth reply only for known compatible releases.
export function workerAtLeast(version: string, major: number, minor: number, patch: number): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!parts) return false;
  const target = [major, minor, patch];
  for (let index = 0; index < target.length; index++) {
    const value = Number(parts[index + 1]);
    if (!Number.isSafeInteger(value)) return false;
    if (value !== target[index]) return value > target[index];
  }
  return true;
}

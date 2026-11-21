// Decides how a failed /api/books request should be shown.
// "auth": the Access session is gone; only a full page load reaches login.
export function failureKind(response) {
  if (!response) return "network";
  if (response.type === "opaqueredirect" || response.redirected) return "auth";
  if (response.status === 401 || response.status === 403) return "auth";
  if (response.status >= 300 && response.status < 400) return "auth";
  const type = response.headers?.get?.("Content-Type") || "";
  if (response.ok && !/json/i.test(type)) return "auth";
  return "server";
}

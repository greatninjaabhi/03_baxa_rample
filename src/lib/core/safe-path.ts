/** Only paths on this site: "/x" is kept; "https://...", "//host", "/\host" and anything else become "/". */
export function safeLocalPath(target: string): string {
  return /^\/(?![/\\])/.test(target) ? target : "/";
}

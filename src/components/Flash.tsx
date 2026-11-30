export function Flash({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const error = typeof searchParams.error === "string" ? searchParams.error : null;
  const ok = typeof searchParams.ok === "string" ? searchParams.ok : null;
  const warn = typeof searchParams.warn === "string" ? searchParams.warn : null;
  return (
    <>
      {error && <div className="alert error" role="alert">{error}</div>}
      {warn && <div className="alert warn">{warn}</div>}
      {ok && <div className="alert ok">{ok}</div>}
    </>
  );
}

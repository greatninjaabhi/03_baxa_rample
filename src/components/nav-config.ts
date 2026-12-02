// Navigation: five tabs for the business owner. The Rample team tools (Review,
// Models, Ops) live in the account menu, not in the tab bar.
export type SectionId = "studio" | "marketing" | "library" | "team";

export interface TopTab { href: string; label: string; match: string[] }

export const TABS: TopTab[] = [
  { href: "/dashboard", label: "Home", match: ["/dashboard", "/create"] },
  { href: "/drafts", label: "My videos", match: ["/drafts", "/posted", "/projects"] },
  { href: "/onboarding", label: "Photos", match: ["/onboarding"] },
  { href: "/profile", label: "My business", match: ["/profile", "/calendar"] },
  { href: "/marketing", label: "Auto-posting", match: ["/marketing"] },
];

export const TEAM_LINKS = [
  { href: "/staff/review", label: "Review queue" },
  { href: "/staff/registry", label: "Video models" },
  { href: "/staff/ops", label: "Operations" },
];

export const isActive = (path: string, match: string[]) => match.some((m) => path === m || path.startsWith(`${m}/`));

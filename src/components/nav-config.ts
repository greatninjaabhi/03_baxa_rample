// Navigation map for the shell: top tabs, the icon rail and each section's sub-nav.
export type SectionId = "studio" | "marketing" | "library" | "team";

export interface SubItem { id: string; href: string; label: string }

export const SECTIONS: Record<SectionId, { label: string; items: SubItem[] }> = {
  studio: {
    label: "Content Studio",
    items: [
      { id: "create", href: "/dashboard", label: "Create" },
      { id: "draft", href: "/drafts", label: "Draft" },
      { id: "posted", href: "/posted", label: "Posted" },
    ],
  },
  marketing: {
    label: "Marketing",
    items: [
      { id: "automatic", href: "/marketing", label: "Automatic" },
      { id: "calendar", href: "/calendar", label: "Calendar" },
    ],
  },
  library: {
    label: "Library",
    items: [
      { id: "photos", href: "/onboarding", label: "Photos" },
      { id: "profile", href: "/profile", label: "Profile" },
    ],
  },
  team: {
    label: "Team",
    items: [
      { id: "review", href: "/staff/review", label: "Review" },
      { id: "models", href: "/staff/registry", label: "Models" },
      { id: "ops", href: "/staff/ops", label: "Ops" },
    ],
  },
};

export const TOP_TABS = [
  { href: "/dashboard", label: "Studio", match: ["/dashboard", "/drafts", "/projects"] },
  { href: "/marketing", label: "Marketing", match: ["/marketing", "/calendar"] },
  { href: "/onboarding", label: "Library", match: ["/onboarding", "/profile"] },
  { href: "/posted", label: "Analysis", match: ["/posted"] },
];

export const RAIL = [
  { href: "/marketing", label: "Marketing · Automatic Mode", icon: "grid", match: ["/marketing", "/calendar"] },
  { href: "/dashboard", label: "Content Studio", icon: "folder", match: ["/dashboard", "/drafts", "/posted", "/projects"] },
  { href: "/profile", label: "Business profile", icon: "doc", match: ["/profile"] },
  { href: "/onboarding", label: "Photo library", icon: "image", match: ["/onboarding"] },
  { href: "/staff/review", label: "Team tools: Review, Models, Ops", icon: "gear", match: ["/staff"] },
];

export const isActive = (path: string, match: string[]) => match.some((m) => path === m || path.startsWith(`${m}/`));

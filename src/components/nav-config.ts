// Navigation map: every tab lives in the top bar, grouped by section.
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

export interface TopTab { href: string; label: string; match: string[] }

/** The top bar's tabs, one group per section (a thin divider separates groups). */
export const TOP_GROUPS: { section: SectionId; tabs: TopTab[] }[] = [
  {
    section: "studio",
    tabs: [
      { href: "/dashboard", label: "Create", match: ["/dashboard"] },
      { href: "/drafts", label: "Draft", match: ["/drafts", "/projects"] },
      { href: "/posted", label: "Posted", match: ["/posted"] },
    ],
  },
  {
    section: "marketing",
    tabs: [
      { href: "/marketing", label: "Automatic", match: ["/marketing"] },
      { href: "/calendar", label: "Calendar", match: ["/calendar"] },
    ],
  },
  {
    section: "library",
    tabs: [
      { href: "/onboarding", label: "Photos", match: ["/onboarding"] },
      { href: "/profile", label: "Profile", match: ["/profile"] },
    ],
  },
  {
    section: "team",
    tabs: [
      { href: "/staff/review", label: "Review", match: ["/staff/review"] },
      { href: "/staff/registry", label: "Models", match: ["/staff/registry"] },
      { href: "/staff/ops", label: "Ops", match: ["/staff/ops"] },
    ],
  },
];

export const isActive = (path: string, match: string[]) => match.some((m) => path === m || path.startsWith(`${m}/`));

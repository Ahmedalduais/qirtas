const STORAGE_KEY = "cersei-recent-projects";
const LIMIT = 8;

export type RecentProject = {
  path: string;
  name: string;
  openedAt: number;
};

function samePath(left: string, right: string): boolean {
  const normalize = (value: string) =>
    value.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return normalize(left) === normalize(right);
}

export function loadRecentProjects(): RecentProject[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RecentProject =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as RecentProject).path === "string" &&
          typeof (item as RecentProject).name === "string",
      )
      .slice(0, LIMIT);
  } catch {
    return [];
  }
}

function save(projects: RecentProject[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
  } catch {
    /* private mode: recents stay in memory for this session */
  }
}

export function rememberProject(project: Omit<RecentProject, "openedAt">) {
  const rest = loadRecentProjects().filter(
    (entry) => !samePath(entry.path, project.path),
  );
  save([{ ...project, openedAt: Date.now() }, ...rest].slice(0, LIMIT));
}

export function forgetProject(path: string) {
  save(loadRecentProjects().filter((entry) => !samePath(entry.path, path)));
}

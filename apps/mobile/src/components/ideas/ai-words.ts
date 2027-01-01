import type { IdeateBuild } from "@/lib/ideate/api";

export function buildProgress(build: Pick<IdeateBuild, "phase"> | undefined): string {
  switch (build?.phase) {
    case "sources":
      return "Reading your idea";
    case "directing":
      return "Choosing four directions";
    case "reviewing":
      return "Checking the posts";
    default:
      return "Writing four posts";
  }
}

/** The server answers this way when nobody has given it an AI key. */
export function aiIsMissing(problem: string): boolean {
  return /\bis not configured\b/i.test(problem);
}

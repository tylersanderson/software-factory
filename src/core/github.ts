import { runGit } from "./git.js";

export function githubRepoSpecFromRemoteUrl(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;
  const normalize = (host: string, owner: string, repo: string): string | undefined => {
    const cleanRepo = repo.replace(/\.git$/i, "");
    if (!host || !owner || !cleanRepo || owner.includes("/") || cleanRepo.includes("/")) {
      return undefined;
    }
    const lowerHost = host.toLowerCase();
    return lowerHost === "github.com"
      ? `${owner}/${cleanRepo}`
      : `${lowerHost}/${owner}/${cleanRepo}`;
  };

  const scpLike = trimmed.match(/^(?:[^@\s]+@)?([^:\s]+):([^/\s]+)\/([^/\s]+?)\/?$/);
  if (scpLike) return normalize(scpLike[1]!, scpLike[2]!, scpLike[3]!);

  const urlLike = trimmed.match(
    /^(https?|ssh):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/([^/\s]+)\/([^/\s]+?)\/?$/i,
  );
  if (urlLike) return normalize(urlLike[2]!, urlLike[3]!, urlLike[4]!);
  return undefined;
}

export function githubRepoArgs(cwd: string, remote: string): string[] {
  const url = runGit(cwd, ["remote", "get-url", remote], { allowFailure: true }).stdout.trim();
  const spec = githubRepoSpecFromRemoteUrl(url);
  return spec ? ["--repo", spec] : [];
}

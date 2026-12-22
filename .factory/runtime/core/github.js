import { runGit } from "./git.js";
function validHost(host) {
    return /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host) && !host.includes("..");
}
function validOwner(owner) {
    return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) && !owner.endsWith("-");
}
function validRepo(repo) {
    return /^[A-Za-z0-9._-]{1,100}$/.test(repo) && repo !== "." && repo !== "..";
}
export function githubRepoTargetFromRemoteUrl(remoteUrl) {
    const trimmed = remoteUrl.trim();
    let hasAsciiWhitespaceOrControl = false;
    for (let index = 0; index < trimmed.length; index += 1) {
        if (trimmed.charCodeAt(index) <= 0x20)
            hasAsciiWhitespaceOrControl = true;
    }
    if (!trimmed || hasAsciiWhitespaceOrControl) {
        // URLs with embedded ASCII whitespace/control characters are never safe to forward.
        return undefined;
    }
    const normalize = (host, owner, repo) => {
        const cleanRepo = repo.replace(/\.git$/i, "");
        const lowerHost = host.toLowerCase();
        if (!validHost(lowerHost) || !validOwner(owner) || !validRepo(cleanRepo))
            return undefined;
        return {
            host: lowerHost,
            owner,
            repo: cleanRepo,
            spec: lowerHost === "github.com" ? `${owner}/${cleanRepo}` : `${lowerHost}/${owner}/${cleanRepo}`,
        };
    };
    const scpLike = trimmed.match(/^(?:[^@\s]+@)?([^:\s]+):([^/\s]+)\/([^/\s]+?)\/?$/);
    if (scpLike)
        return normalize(scpLike[1], scpLike[2], scpLike[3]);
    const urlLike = trimmed.match(/^(https?|ssh):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/([^/\s]+)\/([^/\s]+?)\/?$/i);
    if (urlLike)
        return normalize(urlLike[2], urlLike[3], urlLike[4]);
    return undefined;
}
export function githubRepoSpecFromRemoteUrl(remoteUrl) {
    return githubRepoTargetFromRemoteUrl(remoteUrl)?.spec;
}
export function githubRepoTarget(cwd, remote) {
    const url = runGit(cwd, ["remote", "get-url", remote], { allowFailure: true }).stdout.trim();
    return githubRepoTargetFromRemoteUrl(url);
}
export function githubRepoArgs(cwd, remote) {
    const target = githubRepoTarget(cwd, remote);
    return target ? ["--repo", target.spec] : [];
}
export function githubApiArgs(cwd, remote, endpointSuffix) {
    const target = githubRepoTarget(cwd, remote);
    if (!target)
        return undefined;
    const endpoint = `repos/${target.owner}/${target.repo}/${endpointSuffix.replace(/^\/+/, "")}`;
    return target.host === "github.com" ? [endpoint] : [endpoint, "--hostname", target.host];
}

/**
 * The revision the running image was deployed from.
 *
 * The deploy transports `SENTRY_RELEASE` (the workflow's `github.sha`) to the
 * edge functions' environment, so it already names the commit that is live:
 * Sentry ties every error to it. Health reporting the same value turns
 * "which commit is deployed?" into a request against the running service
 * instead of an inference from CI logs, which is the question a release check
 * most needs answered and the one a stale checkout answers wrongly.
 *
 * Only a revision is exposed. The environment is read by a service that also
 * carries credentials, and a value that is not shaped like a commit SHA is not
 * echoed back to an unauthenticated caller.
 */

const DEPLOYED_REVISION_PATTERN = /(?:^|@)([0-9a-f]{7,40})$/;

export function resolveDeployedRevision(
  read: (name: string) => string | undefined = (name) => Deno.env.get(name),
): string | null {
  const release = read("SENTRY_RELEASE")?.trim().toLowerCase();
  if (!release) return null;
  const match = DEPLOYED_REVISION_PATTERN.exec(release);
  return match === null ? null : match[1];
}

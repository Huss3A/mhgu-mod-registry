import { Octokit, type OctokitOptions } from "@octokit/core";
import { paginateRest } from "@octokit/plugin-paginate-rest";
import { restEndpointMethods } from "@octokit/plugin-rest-endpoint-methods";
import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";

export let rateLimitReached = false;

function createOctokit(token: string | undefined) {
  const OctokitWithPlugins = Octokit.plugin(
    retry,
    throttling,
    paginateRest,
    restEndpointMethods,
  );
  return new OctokitWithPlugins({
    auth: token,
    baseUrl: process.env.GITHUB_API_URL ?? "https://api.github.com",
    retry: {
      // Make it retry for everything, even 404s,
      // since the GH API some times randomly returns 404 in the latest release.
      doNotRetry: [],
    },
    throttle: {
      onRateLimit: (retryAfter: number, options: OctokitOptions) => {
        console.warn(
          `Request quota exhausted for request ${options.method} ${options.url}`
        );

        if (options.request && options.request.retryCount <= 2) {
          return true;
        }

        rateLimitReached = true;
        return false;
      },
      onSecondaryRateLimit: (retryAfter: number, options: OctokitOptions) => {
        console.warn(
          `Abuse detected for request ${options.method} ${options.url}`
        );

        if (options.request && options.request.retryCount <= 2) {
          return true;
        }

        rateLimitReached = true;
        return false;
      },
    },
  });
}

export type CreatedOctokit = ReturnType<typeof createOctokit>;
let createdOctokit: CreatedOctokit;

export function getOctokit() {
  // Without a token, GitHub allows 60 requests per hour. That's enough for a small local list.
  const token = process.env.GH_TOKEN || undefined;
  if (!createdOctokit) {
    createdOctokit = createOctokit(token);
  }
  return createdOctokit;
}

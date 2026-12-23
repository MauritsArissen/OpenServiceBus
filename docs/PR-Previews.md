# PR Preview Environments

Every open pull request into `main` gets its own live environment at
`https://pr-<number>.openservicebus.net` - for example PR #43 runs at
`pr-43.openservicebus.net`. Use it to try a change on real devices (phone, tablet,
another browser) without checking anything out locally.

## What a preview contains

The same demo-style setup as [demo.openservicebus.net](https://demo.openservicebus.net):
the broker and the Explorer UI built from the PR's code, plus the demo seeder generating
live topology and traffic, wiping and reseeding on the usual reset boundaries.

- The Explorer runs in demo mode: the connection is pinned to the co-located broker and
  the connection inputs are locked, so a public preview can never be pointed at another
  host.
- Storage is in-memory - state is throwaway and resets on every redeploy.
- Only the Explorer's HTTP surface is public (behind Cloudflare). The AMQP port is not
  reachable from outside; the Explorer backend talks to the broker inside the container.

## Lifecycle

| PR event | Effect |
| --- | --- |
| Opened / reopened | Image built, pushed to a private GHCR package, deployed |
| New push to the branch | Rebuilt and redeployed in place (superseded builds are cancelled) |
| Closed or merged | Containers, nginx config, and image tags removed |
| Manual (`Run workflow` with a PR number) | Same teardown, for when a `closed` event was never delivered |

The `PR preview` workflow (`.github/workflows/pr-preview.yml`) posts and maintains a
comment on the PR with the preview URL and the deployed commit. It is fully separate
from the CI workflow - a red build does not block the preview and vice versa.

Previews for branches in this repository deploy automatically. PRs from forks deploy
through the `PR preview (fork)` environment, which requires a maintainer to approve
every run - each new push needs a fresh approval, and the images are built from the
pinned head SHA shown in the approval UI while the deploy scripts always come from the
trusted base branch.

### Why the workflow opts in to checking out fork code

Since v6.1.0, `actions/checkout` refuses to check out a fork's code in a
`pull_request_target` run unless the step sets `allow-unsafe-pr-checkout: true`. The
`Checkout PR head (image build context)` step sets it, because a preview has to be built
from the fork's code. These guard rails make that acceptable, so keep them in place when
changing the workflow:

- **Approval first.** The whole deploy job, checkout included, waits for a maintainer to
  approve the `PR preview (fork)` environment. Never remove its required reviewer: that
  approval is what stands between a fork and a run with deploy secrets.
- **Pinned commit.** The checkout uses the head SHA of the approved run, so a later push
  cannot change what was approved.
- **No token in the build context.** The checkout sets `persist-credentials: false`, so
  the workflow's `GITHUB_TOKEN` is not left behind for a fork's Dockerfile to copy.
- **Fork code runs only in containers.** It is used as Docker build context and never
  executed directly on the runner or the VPS host.

Approving still means running someone else's code on the VPS, inside the preview
containers. Review the diff first, in particular the Dockerfiles and `docker/entrypoint.sh`.

### Retrying after a workflow change

Re-running an old run reuses the workflow file from when that run started. To pick up a
fix to `pr-preview.yml` on an open PR, close and reopen the PR (or push a new commit),
then approve the new run.

## Unknown subdomains

The deploy script also writes a catch-all nginx config that redirects any
`*.openservicebus.net` subdomain without its own server block to the website's 404 page.
It is deliberately not a `default_server`: the VPS hosts other domains and defines its own
default, and a second one makes `nginx -t` fail and blocks every preview deploy.

## Required Actions policy

The workflow runs on `pull_request_target` (that is what lets an approved fork run reach
the deploy secrets). From December 2, 2026 GitHub blocks `pull_request_target` on public
repositories by default, so the repository carries an Actions event policy ("Allow
pull_request_target for PR previews", Settings - Actions - policies) scoped to
`.github/workflows/pr-preview.yml` that allows exactly its two triggers,
`pull_request_target` and `workflow_dispatch`. If that policy is ever deleted, preview
runs stop with a policy-blocked error; recreate it with the same scope and events.

## Images

Preview images are pushed to `ghcr.io/mauritsarissen/openservicebus-preview` (and
`...-preview-seeder`), tagged `pr-<number>`. These packages are private and separate
from the public `openservicebus` release image; tags are deleted when the PR closes.

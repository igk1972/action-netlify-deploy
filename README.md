# action-netlify-deploy

GitHub Action for deploying static sites and functions to Netlify.

<img src="docs/assets/deploy-url-comment.png" width="650">

Deploy URLs are commented on your pull requests and commit comments.

## Usage

```yaml
name: Deploy to Netlify
on:
  push:
  pull_request:

permissions:
  statuses: write
  deployments: write
  pull-requests: write

jobs:
  deploy:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4

      # Build your site...

      - uses: igk1972/action-netlify-deploy@v1
        with:
          publish-dir: './dist'
          production-branch: main
          github-token: ${{ secrets.GITHUB_TOKEN }}
          deploy-message: 'Deploy ${{ github.sha }}'
        env:
          NETLIFY_AUTH_TOKEN: ${{ secrets.NETLIFY_AUTH_TOKEN }}
          NETLIFY_SITE_ID: ${{ secrets.NETLIFY_SITE_ID }}
```

### With functions

```yaml
      - uses: igk1972/action-netlify-deploy@v1
        with:
          publish-dir: './dist'
          functions-dir: './functions'
          production-branch: main
          github-token: ${{ secrets.GITHUB_TOKEN }}
        env:
          NETLIFY_AUTH_TOKEN: ${{ secrets.NETLIFY_AUTH_TOKEN }}
          NETLIFY_SITE_ID: ${{ secrets.NETLIFY_SITE_ID }}
```

> **Note:** `functions-dir` should point to a directory with pre-built, ready-to-deploy function files or directories. No bundling is performed by this action.

### Patch deploys

With `patch-deploy: true` the action merges the publish directory into the current production deploy instead of replacing it, so paths you do not build this run are preserved. The existing manifest comes from the Netlify API — a request that can take minutes on a large site and occasionally fails and gets retried.

`manifest-cache-path` points at a JSON file that keeps a copy of that manifest, so the API call can be skipped:

```yaml
      - uses: actions/cache@v4
        with:
          path: .netlify-manifest.json
          key: netlify-manifest-${{ github.run_id }}
          restore-keys: |
            netlify-manifest-

      - uses: igk1972/action-netlify-deploy@v1
        with:
          publish-dir: './dist'
          production-branch: main
          patch-deploy: true
          manifest-cache-path: .netlify-manifest.json
        env:
          NETLIFY_AUTH_TOKEN: ${{ secrets.NETLIFY_AUTH_TOKEN }}
          NETLIFY_SITE_ID: ${{ secrets.NETLIFY_SITE_ID }}
```

The cache records which deploy the manifest belongs to and is only used when it still matches the site's current published deploy; anything else (missing file, deploy published elsewhere, unreadable content) falls back to the API. It is written after every production deploy, patch or not.

Note that the cached manifest is the file set this action sent to Netlify. If a deploy is created by something other than this action, the ids stop matching and the cache is ignored — but the cache file itself is a convenience, not a source of truth, and deleting it is always safe.

The cache key must rotate (`github.run_id` above): `actions/cache` skips the save step on an exact key hit, so a static key would freeze the first manifest in place and expire it 30 days later.

## Inputs

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `publish-dir` | Yes | | Directory to deploy |
| `functions-dir` | No | | Pre-built functions directory |
| `deploy-message` | No | | Custom deploy message |
| `production-branch` | No | | Branch that triggers production deploy |
| `production-deploy` | No | `false` | Force production deploy |
| `alias` | No | | URL prefix for draft deploys |
| `github-token` | No | | GitHub token for PR/commit comments |
| `enable-pull-request-comment` | No | `true` | Comment deploy URL on PRs |
| `enable-commit-comment` | No | `true` | Comment deploy URL on commits |
| `enable-commit-status` | No | `true` | Set GitHub commit status |
| `overwrites-pull-request-comment` | No | `true` | Update existing PR comment |
| `enable-github-deployment` | No | `true` | Create GitHub Deployment |
| `github-deployment-environment` | No | | Custom environment name |
| `github-deployment-description` | No | | Custom deployment description |
| `fails-without-credentials` | No | `false` | Fail if credentials missing |
| `patch-deploy` | No | `false` | Merge local files into the existing deploy instead of replacing it |
| `manifest-cache-path` | No | | JSON file caching the production deploy manifest |
| `concurrent-upload` | No | `5` | Parallel file uploads |
| `concurrent-hash` | No | `100` | Parallel hash operations |
| `max-retry` | No | `5` | Upload retry attempts |
| `deploy-timeout` | No | `1200` | Deploy timeout in seconds |

## Outputs

| Output | Description |
|--------|-------------|
| `deploy-url` | The URL of the deployment |

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `NETLIFY_AUTH_TOKEN` | Yes | Netlify personal access token |
| `NETLIFY_SITE_ID` | Yes | Netlify site API ID |

## Acknowledgments

Based on the original idea by [Ryo Ota](https://github.com/nwtgck/actions-netlify).

## License

MIT

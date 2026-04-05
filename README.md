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

      - uses: your-username/action-netlify-deploy@v1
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
      - uses: your-username/action-netlify-deploy@v1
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

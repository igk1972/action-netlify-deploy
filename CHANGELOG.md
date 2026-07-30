# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)

## [1.3.0] - 2026-07-30

### Added
- `manifest-cache-path` input: caches the production deploy manifest in a JSON file so `patch-deploy` can skip the slow and flaky manifest request. The cache is only used while it still matches the site's current published deploy, and is written after every production deploy
- README section on patch deploys and the manifest cache, plus the missing `patch-deploy` row in the inputs table

## [1.2.1] - 2026-07-24

### Added
- Log every retry attempt for API requests (429/502/503) and file uploads, so transient retries are no longer silent

## [1.2.0] - 2026-07-24

### Added
- `patch-deploy` now warns when used on a non-production deploy (existing files are taken from the current production deploy, not the draft/branch)
- Symlinks skipped during file collection are logged as a warning instead of being silently dropped
- CI check that the committed `dist/` matches the rebuilt source

### Changed
- Fetching the existing manifest (`patch-deploy`) and creating the deploy now retry indefinitely on transient errors with a 2-minute pause; only a 4xx is fatal
- Commit comments target the pull request head SHA (matching the commit status) and update an existing comment instead of creating duplicates
- Existing deploy manifest size is logged in MB

### Fixed
- Fail fast with a clear error when Netlify requires files not available locally, instead of hanging until the deploy timeout

### Removed
- Unused `wait` helper and leftover template tests

## [1.1.0] - 2026-04-07

### Added
- `patch-deploy` mode for incremental site updates (merge local files into the existing deploy instead of a full replace)

## [1.0.0] - 2026-04-05

### Added
- Custom Netlify deploy implementation (no dependency on `netlify` npm package)
- Static file deployment with SHA1 content-addressable uploads
- Netlify Functions deployment (pre-built, zipped with fflate)
- Configurable concurrency, retry, and timeout via action inputs
- Deploy progress reporting in GitHub Actions logs
- PR comments, commit comments, commit statuses, GitHub Deployments

### Technical
- Zero runtime dependencies beyond `@actions/core`, `@actions/github`, and `fflate`
- esbuild bundler (~1MB bundle)
- Node.js 24 runtime
- TypeScript 6, Jest 30, Biome linter/formatter

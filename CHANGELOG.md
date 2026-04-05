# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)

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

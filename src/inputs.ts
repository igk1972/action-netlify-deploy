import * as core from '@actions/core'

// Why use function rather than raw string? => Inputs should be lazy evaluated.
export interface Inputs {
  publishDir(): string
  functionsDir(): string | undefined
  deployMessage(): string | undefined
  productionBranch(): string | undefined
  productionDeploy(): boolean
  enablePullRequestComment(): boolean
  enableCommitComment(): boolean
  enableCommitStatus(): boolean
  githubToken(): string
  overwritesPullRequestComment(): boolean
  alias(): string | undefined
  enableGithubDeployment(): boolean
  githubDeploymentEnvironment(): string | undefined
  githubDeploymentDescription(): string | undefined
  failsWithoutCredentials(): boolean
  patchDeploy(): boolean
  manifestCachePath(): string | undefined
  concurrentUpload(): number
  concurrentHash(): number
  maxRetry(): number
  deployTimeout(): number
}

export const defaultInputs: Inputs = {
  publishDir() {
    return core.getInput('publish-dir', {required: true})
  },
  functionsDir() {
    return core.getInput('functions-dir') || undefined
  },
  deployMessage() {
    return core.getInput('deploy-message') || undefined
  },
  productionBranch() {
    return core.getInput('production-branch') || undefined
  },
  productionDeploy(): boolean {
    return core.getInput('production-deploy') === 'true'
  },
  enablePullRequestComment() {
    return (core.getInput('enable-pull-request-comment') || 'true') === 'true'
  },
  enableCommitComment() {
    return (core.getInput('enable-commit-comment') || 'true') === 'true'
  },
  enableCommitStatus() {
    return (core.getInput('enable-commit-status') || 'true') === 'true'
  },
  githubToken() {
    return core.getInput('github-token')
  },
  overwritesPullRequestComment() {
    return (
      (core.getInput('overwrites-pull-request-comment') || 'true') === 'true'
    )
  },
  alias() {
    return core.getInput('alias') || undefined
  },
  enableGithubDeployment() {
    return (core.getInput('enable-github-deployment') || 'true') === 'true'
  },
  githubDeploymentEnvironment(): string | undefined {
    return core.getInput('github-deployment-environment') || undefined
  },
  githubDeploymentDescription(): string | undefined {
    return core.getInput('github-deployment-description') || undefined
  },
  failsWithoutCredentials(): boolean {
    return core.getInput('fails-without-credentials') === 'true'
  },
  patchDeploy(): boolean {
    return core.getInput('patch-deploy') === 'true'
  },
  manifestCachePath(): string | undefined {
    return core.getInput('manifest-cache-path') || undefined
  },
  concurrentUpload(): number {
    const val = Number.parseInt(core.getInput('concurrent-upload'), 10)
    return Number.isNaN(val) || val < 1 ? 5 : val
  },
  concurrentHash(): number {
    const val = Number.parseInt(core.getInput('concurrent-hash'), 10)
    return Number.isNaN(val) || val < 1 ? 100 : val
  },
  maxRetry(): number {
    const val = Number.parseInt(core.getInput('max-retry'), 10)
    return Number.isNaN(val) || val < 0 ? 5 : val
  },
  deployTimeout(): number {
    const val = Number.parseInt(core.getInput('deploy-timeout'), 10)
    return Number.isNaN(val) || val < 10 ? 1200 : val
  }
}

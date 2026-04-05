module.exports = (request, options) => {
  if (
    request.startsWith('@actions/') ||
    request.startsWith('@octokit/') ||
    request === 'universal-user-agent' ||
    request === 'before-after-hook'
  ) {
    try {
      return options.defaultResolver(request, {
        ...options,
        conditions: ['node', 'import', 'default']
      })
    } catch {
      // fall through
    }
  }
  return options.defaultResolver(request, options)
}

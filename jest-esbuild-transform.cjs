const {transformSync} = require('esbuild')

module.exports = {
  process(source, filename) {
    const result = transformSync(source, {
      loader: filename.endsWith('.ts') ? 'ts' : 'js',
      format: 'cjs',
      target: 'node24',
      sourcefile: filename,
      sourcemap: 'inline'
    })
    return {code: result.code}
  }
}

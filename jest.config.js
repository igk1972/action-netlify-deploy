module.exports = {
  clearMocks: true,
  moduleFileExtensions: ['js', 'ts'],
  testEnvironment: 'node',
  testMatch: ['**/*.test.ts'],
  resolver: './jest-esm-resolver.cjs',
  transform: {
    '^.+\\.ts$': 'ts-jest',
    '^.+\\.js$': './jest-esbuild-transform.cjs'
  },
  transformIgnorePatterns: [],
  verbose: true
}

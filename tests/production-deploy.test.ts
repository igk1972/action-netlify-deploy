import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {context} from '@actions/github'
import {mocked} from 'jest-mock'
import {defaultInputs} from '../src/inputs'
import {run} from '../src/main'
import {deploy} from '../src/netlify-deploy'

jest.mock('../src/netlify-deploy')
jest.mock('../src/inputs')
jest.mock('@actions/github')

const mockDeploy = mocked(deploy)
mockDeploy.mockResolvedValue({
  deployId: 'test-deploy-id',
  deploy: {ssl_url: '', deploy_ssl_url: '', id: 'test-deploy-id'}
})
mocked(defaultInputs.githubToken).mockReturnValue('')

let tmpDir: string

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-publish-'))
  mocked(defaultInputs.publishDir).mockReturnValue(tmpDir)
})

afterAll(() => {
  fs.rmSync(tmpDir, {recursive: true, force: true})
})

process.env.NETLIFY_AUTH_TOKEN = 'dummy-netlify-auth-token'
process.env.NETLIFY_SITE_ID = 'dummy-netlify-site-id'

describe('Draft deploy', () => {
  test('deploy should have draft true when production-deploy input is false', async () => {
    mocked(defaultInputs.productionDeploy).mockReturnValue(false)

    await run(defaultInputs)

    expect(mockDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        siteId: 'dummy-netlify-site-id',
        token: 'dummy-netlify-auth-token',
        draft: true
      })
    )
  })

  test('deploy should have draft false when production-deploy input is true', async () => {
    mocked(defaultInputs.productionDeploy).mockReturnValue(true)

    await run(defaultInputs)

    expect(mockDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: false
      })
    )
  })

  test('deploy should have draft false when production-branch matches context ref', async () => {
    mocked(defaultInputs.productionDeploy).mockReturnValue(false)
    mocked(defaultInputs.productionBranch).mockReturnValue('master')

    context.ref = 'refs/heads/master'

    await run(defaultInputs)

    expect(mockDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: false
      })
    )
  })

  test('deploy should have draft true when production-branch does not match context ref', async () => {
    mocked(defaultInputs.productionDeploy).mockReturnValue(false)
    mocked(defaultInputs.productionBranch).mockReturnValue('master')

    context.ref = 'refs/heads/not-master'

    await run(defaultInputs)

    expect(mockDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: true
      })
    )
  })

  test('deploy should have draft true when production-branch is not defined', async () => {
    mocked(defaultInputs.productionDeploy).mockReturnValue(false)
    mocked(defaultInputs.productionBranch).mockReturnValue(undefined)

    context.ref = 'refs/heads/master'

    await run(defaultInputs)

    expect(mockDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: true
      })
    )
  })
})

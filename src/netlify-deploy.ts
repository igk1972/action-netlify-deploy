import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {zipSync} from 'fflate'

const API_BASE = 'https://api.netlify.com/api/v1'
const DEFAULT_CONCURRENT_UPLOAD = 5
const DEFAULT_CONCURRENT_HASH = 100
const DEFAULT_MAX_RETRY = 5
const DEFAULT_DEPLOY_TIMEOUT = 1200
const DEPLOY_POLL_INTERVAL = 1000
const UPLOAD_INITIAL_DELAY = 5000
const UPLOAD_MAX_DELAY = 90_000

export interface DeployResult {
  deployId: string
  deploy: {ssl_url: string; deploy_ssl_url: string; id: string}
}

export interface StatusInfo {
  type: string
  msg: string
  phase: string
}

export interface DeployOptions {
  siteId: string
  token: string
  dir: string
  fnDir?: string
  draft?: boolean
  message?: string
  branch?: string
  concurrentUpload?: number
  concurrentHash?: number
  maxRetry?: number
  deployTimeout?: number
  statusCb?: (status: StatusInfo) => void
}

interface FileEntry {
  normalizedPath: string
  filepath: string
  hash: string
  assetType: 'file' | 'function'
}

function shouldInclude(relativePath: string): boolean {
  const parts = relativePath.split('/')
  for (const part of parts) {
    if (part === 'node_modules') return false
    if (part === '__MACOSX') return false
    if (part.startsWith('.') && part !== '.well-known') return false
  }
  return true
}

async function hashBuffer(data: Buffer, algorithm: string): Promise<string> {
  return crypto.createHash(algorithm).update(data).digest('hex')
}

async function hashFileStream(filepath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1')
    const stream = fs.createReadStream(filepath)
    stream.on('data', (data: string | Buffer) => hash.update(data))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function collectFiles(
  dir: string,
  filter: (rel: string) => boolean
): Promise<{relativePath: string; fullPath: string}[]> {
  const entries = await fs.promises.readdir(dir, {recursive: true})
  const result: {relativePath: string; fullPath: string}[] = []
  for (const entry of entries) {
    const relativePath = String(entry)
    const normalized = relativePath.split(path.sep).join('/')
    if (!filter(normalized)) continue
    const fullPath = path.join(dir, relativePath)
    const stat = await fs.promises.stat(fullPath)
    if (stat.isFile()) {
      result.push({relativePath, fullPath})
    }
  }
  return result
}

async function runConcurrent<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  let active = 0
  let index = 0

  await new Promise<void>((resolve, reject) => {
    function next(): void {
      while (active < concurrency && index < items.length) {
        const item = items[index++]
        active++
        fn(item)
          .then(() => {
            active--
            next()
          })
          .catch(reject)
      }
      if (active === 0 && index >= items.length) {
        resolve()
      }
    }
    if (items.length === 0) resolve()
    else next()
  })
}

async function hashFiles(
  dir: string,
  concurrentHash: number,
  statusCb: (status: StatusInfo) => void
): Promise<{files: Record<string, string>; fileMap: Map<string, FileEntry[]>}> {
  statusCb({type: 'hashing', msg: 'Hashing files...', phase: 'start'})

  const fileList = await collectFiles(dir, shouldInclude)
  const files: Record<string, string> = {}
  const fileMap = new Map<string, FileEntry[]>()

  await runConcurrent(
    fileList,
    concurrentHash,
    async ({relativePath, fullPath}) => {
      const normalizedPath = relativePath.split(path.sep).join('/')
      const hash = await hashFileStream(fullPath)
      files[normalizedPath] = hash
      const entry: FileEntry = {
        normalizedPath,
        filepath: fullPath,
        hash,
        assetType: 'file'
      }
      const existing = fileMap.get(hash)
      if (existing) existing.push(entry)
      else fileMap.set(hash, [entry])
    }
  )

  statusCb({
    type: 'hashing',
    msg: `Finished hashing ${Object.keys(files).length} files`,
    phase: 'stop'
  })

  return {files, fileMap}
}

async function zipDirectory(dir: string): Promise<Buffer> {
  const fileList = await collectFiles(dir, () => true)
  const zipData: Record<string, Uint8Array> = {}
  for (const {relativePath, fullPath} of fileList) {
    const normalized = relativePath.split(path.sep).join('/')
    zipData[normalized] = await fs.promises.readFile(fullPath)
  }
  return Buffer.from(zipSync(zipData))
}

async function zipSingleFile(filepath: string): Promise<Buffer> {
  const content = await fs.promises.readFile(filepath)
  const name = path.basename(filepath)
  return Buffer.from(zipSync({[name]: content}))
}

async function hashFunctions(
  fnDir: string,
  statusCb: (status: StatusInfo) => void
): Promise<{
  functions: Record<string, string>
  fnMap: Map<string, FileEntry>
}> {
  statusCb({
    type: 'hashing',
    msg: 'Hashing functions...',
    phase: 'start'
  })

  const functions: Record<string, string> = {}
  const fnMap = new Map<string, FileEntry>()
  const fnEntries = await fs.promises.readdir(fnDir, {withFileTypes: true})

  for (const entry of fnEntries) {
    const name = entry.name.replace(/\.[^.]+$/, '')
    const fullPath = path.join(fnDir, entry.name)

    let zipBuffer: Buffer
    if (entry.isDirectory()) {
      zipBuffer = await zipDirectory(fullPath)
    } else if (entry.isFile()) {
      zipBuffer = await zipSingleFile(fullPath)
    } else {
      continue
    }

    const tmpPath = path.join(fnDir, `${name}.zip`)
    await fs.promises.writeFile(tmpPath, zipBuffer)
    const hash = await hashBuffer(zipBuffer, 'sha256')
    functions[name] = hash
    fnMap.set(hash, {
      normalizedPath: name,
      filepath: tmpPath,
      hash,
      assetType: 'function'
    })
  }

  statusCb({
    type: 'hashing',
    msg: `Finished hashing ${Object.keys(functions).length} functions`,
    phase: 'stop'
  })

  return {functions, fnMap}
}

async function apiRequest(
  token: string,
  method: string,
  endpoint: string,
  body?: unknown,
  binary = false
): Promise<unknown> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'User-Agent': 'actions-netlify'
  }

  let requestBody: BodyInit | undefined
  if (body !== undefined) {
    if (binary) {
      headers['Content-Type'] = 'application/octet-stream'
      requestBody = body as BodyInit
    } else {
      headers['Content-Type'] = 'application/json'
      requestBody = JSON.stringify(body)
    }
  }

  const response = await fetch(`${API_BASE}${endpoint}`, {
    method,
    headers,
    body: requestBody
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `Netlify API ${method} ${endpoint}: ${response.status} ${text}`
    )
  }

  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('json')) {
    return response.json()
  }
  return response.text()
}

async function createSiteDeploy(
  token: string,
  siteId: string,
  files: Record<string, string>,
  functions: Record<string, string>,
  opts: {draft?: boolean; message?: string; branch?: string}
): Promise<{
  id: string
  required: string[]
  required_functions: string[]
  ssl_url: string
  deploy_ssl_url: string
}> {
  const body: Record<string, unknown> = {
    files,
    async: Object.keys(files).length > 100,
    draft: opts.draft ?? false
  }
  if (Object.keys(functions).length > 0) body.functions = functions
  if (opts.branch) body.branch = opts.branch

  const queryParams = opts.message
    ? `?title=${encodeURIComponent(opts.message)}`
    : ''

  return apiRequest(
    token,
    'POST',
    `/sites/${siteId}/deploys${queryParams}`,
    body
  ) as Promise<{
    id: string
    required: string[]
    required_functions: string[]
    ssl_url: string
    deploy_ssl_url: string
  }>
}

async function uploadWithRetry(
  token: string,
  deployId: string,
  entry: FileEntry,
  maxRetry: number
): Promise<void> {
  const endpoint =
    entry.assetType === 'function'
      ? `/deploys/${deployId}/functions/${encodeURI(entry.normalizedPath)}`
      : `/deploys/${deployId}/files/${encodeURI(entry.normalizedPath)}`

  let lastError: Error | undefined
  for (let attempt = 0; attempt <= maxRetry; attempt++) {
    try {
      const content = await fs.promises.readFile(entry.filepath)
      await apiRequest(token, 'PUT', endpoint, content, true)
      return
    } catch (err) {
      lastError = err as Error
      if (attempt < maxRetry) {
        const delay = Math.min(
          UPLOAD_INITIAL_DELAY * 1.5 ** attempt * (0.5 + Math.random() * 0.5),
          UPLOAD_MAX_DELAY
        )
        await new Promise(r => setTimeout(r, delay))
      }
    }
  }
  throw lastError
}

async function uploadEntries(
  token: string,
  deployId: string,
  uploadList: FileEntry[],
  concurrentUpload: number,
  maxRetry: number,
  statusCb: (status: StatusInfo) => void
): Promise<void> {
  statusCb({
    type: 'upload',
    msg: `Uploading ${uploadList.length} files`,
    phase: 'start'
  })

  let uploaded = 0
  await runConcurrent(uploadList, concurrentUpload, async entry => {
    uploaded++
    statusCb({
      type: 'upload',
      msg: `(${uploaded}/${uploadList.length}) Uploading ${entry.normalizedPath}...`,
      phase: 'progress'
    })
    await uploadWithRetry(token, deployId, entry, maxRetry)
  })

  statusCb({
    type: 'upload',
    msg: `Finished uploading ${uploadList.length} files`,
    phase: 'stop'
  })
}

async function pollDeploy(
  token: string,
  siteId: string,
  deployId: string,
  timeout: number,
  statusCb: (status: StatusInfo) => void
): Promise<{id: string; ssl_url: string; deploy_ssl_url: string}> {
  statusCb({
    type: 'wait-for-deploy',
    msg: 'Waiting for deploy to go live...',
    phase: 'start'
  })

  const deadline = Date.now() + timeout * 1000
  while (Date.now() < deadline) {
    const deploy = (await apiRequest(
      token,
      'GET',
      `/sites/${siteId}/deploys/${deployId}`
    )) as {
      id: string
      state: string
      ssl_url: string
      deploy_ssl_url: string
      error_message?: string
    }

    if (deploy.state === 'ready') {
      statusCb({
        type: 'wait-for-deploy',
        msg: 'Deploy is live!',
        phase: 'stop'
      })
      return deploy
    }

    if (deploy.state === 'error') {
      throw new Error(
        `Deploy failed: ${deploy.error_message ?? 'unknown error'}`
      )
    }

    await new Promise(r => setTimeout(r, DEPLOY_POLL_INTERVAL))
  }

  throw new Error(`Deploy timed out after ${timeout} seconds`)
}

export async function deploy(options: DeployOptions): Promise<DeployResult> {
  const {
    siteId,
    token,
    dir,
    fnDir,
    draft = false,
    message,
    branch,
    concurrentUpload = DEFAULT_CONCURRENT_UPLOAD,
    concurrentHash = DEFAULT_CONCURRENT_HASH,
    maxRetry = DEFAULT_MAX_RETRY,
    deployTimeout = DEFAULT_DEPLOY_TIMEOUT,
    statusCb = () => {}
  } = options

  // Step 1: Hash files and functions
  const {files, fileMap} = await hashFiles(dir, concurrentHash, statusCb)

  let functions: Record<string, string> = {}
  let fnMap = new Map<string, FileEntry>()
  if (fnDir) {
    const fnResult = await hashFunctions(fnDir, statusCb)
    functions = fnResult.functions
    fnMap = fnResult.fnMap
  }

  const filesCount = Object.keys(files).length
  const functionsCount = Object.keys(functions).length
  if (filesCount === 0 && functionsCount === 0) {
    throw new Error('No files or functions to deploy')
  }

  // Step 2: Create deploy
  statusCb({
    type: 'create-deploy',
    msg: 'CDN diffing files...',
    phase: 'start'
  })
  const siteDeploy = await createSiteDeploy(token, siteId, files, functions, {
    draft,
    message,
    branch
  })

  const requiredFns = Array.isArray(siteDeploy.required_functions)
    ? siteDeploy.required_functions
    : []
  statusCb({
    type: 'create-deploy',
    msg: `CDN requesting ${siteDeploy.required.length} files${requiredFns.length ? ` and ${requiredFns.length} functions` : ''}`,
    phase: 'stop'
  })

  // Step 3: Build upload list
  const uploadList: FileEntry[] = []
  for (const sha of siteDeploy.required) {
    const entries = fileMap.get(sha)
    if (entries) uploadList.push(entries[0])
  }
  for (const sha of requiredFns) {
    const entry = fnMap.get(sha)
    if (entry) uploadList.push(entry)
  }

  // Step 4: Upload
  if (uploadList.length > 0) {
    await uploadEntries(
      token,
      siteDeploy.id,
      uploadList,
      concurrentUpload,
      maxRetry,
      statusCb
    )
  }

  // Step 5: Wait for deploy to be ready
  const finalDeploy = await pollDeploy(
    token,
    siteId,
    siteDeploy.id,
    deployTimeout,
    statusCb
  )

  return {
    deployId: finalDeploy.id,
    deploy: finalDeploy
  }
}

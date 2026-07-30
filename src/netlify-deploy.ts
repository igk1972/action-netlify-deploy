import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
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
const API_RETRY_STATUSES = [429, 502, 503]
const API_MAX_RETRY = 3
const API_RETRY_DEFAULT_DELAY = 5000
const MANIFEST_RETRY_DELAY = 120_000
const MANIFEST_CACHE_VERSION = 1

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
  patch?: boolean
  manifestCachePath?: string
  message?: string
  branch?: string
  concurrentUpload?: number
  concurrentHash?: number
  maxRetry?: number
  deployTimeout?: number
  statusCb?: (status: StatusInfo) => void
}

export interface ManifestCache {
  version: number
  siteId: string
  deployId: string
  files: Record<string, string>
}

export interface FileEntry {
  normalizedPath: string
  filepath: string
  hash: string
  assetType: 'file' | 'function'
}

export function shouldInclude(relativePath: string): boolean {
  const parts = relativePath.split('/')
  for (const part of parts) {
    if (part === 'node_modules') return false
    if (part === '__MACOSX') return false
    if (part.startsWith('.') && part !== '.well-known') return false
  }
  return true
}

function hashBuffer(data: Buffer, algorithm: string): string {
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

export async function collectFiles(
  dir: string,
  filter: (rel: string) => boolean,
  statusCb: (status: StatusInfo) => void = () => {}
): Promise<{relativePath: string; fullPath: string}[]> {
  const entries = await fs.promises.readdir(dir, {recursive: true})
  const result: {relativePath: string; fullPath: string}[] = []
  const skippedSymlinks: string[] = []
  for (const entry of entries) {
    const relativePath = String(entry)
    const normalized = relativePath.split(path.sep).join('/')
    if (!filter(normalized)) continue
    const fullPath = path.join(dir, relativePath)
    const lstat = await fs.promises.lstat(fullPath)
    if (lstat.isSymbolicLink()) {
      // Symlinks are not followed (a link could point outside the publish dir);
      // record them so we can warn rather than drop them silently.
      skippedSymlinks.push(normalized)
    } else if (lstat.isFile()) {
      result.push({relativePath, fullPath})
    }
  }
  if (skippedSymlinks.length > 0) {
    const shown = skippedSymlinks.slice(0, 20).join(', ')
    const more = skippedSymlinks.length > 20 ? ', ...' : ''
    statusCb({
      type: 'warning',
      msg: `Skipped ${skippedSymlinks.length} symlink(s) not deployed: ${shown}${more}`,
      phase: 'progress'
    })
  }
  return result
}

export async function runConcurrent<T>(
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

  const fileList = await collectFiles(dir, shouldInclude, statusCb)
  const files: Record<string, string> = {}
  const fileMap = new Map<string, FileEntry[]>()

  await runConcurrent(
    fileList,
    concurrentHash,
    async ({relativePath, fullPath}) => {
      const normalizedPath = relativePath.split(path.sep).join('/')
      const hash = await hashFileStream(fullPath)
      files[`/${normalizedPath}`] = hash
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
  tmpFiles: string[]
}> {
  statusCb({
    type: 'hashing',
    msg: 'Hashing functions...',
    phase: 'start'
  })

  const functions: Record<string, string> = {}
  const fnMap = new Map<string, FileEntry>()
  const tmpFiles: string[] = []
  const fnEntries = await fs.promises.readdir(fnDir, {withFileTypes: true})
  const tmpDir = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'netlify-fn-')
  )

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

    const tmpPath = path.join(tmpDir, `${name}.zip`)
    await fs.promises.writeFile(tmpPath, zipBuffer)
    tmpFiles.push(tmpPath)
    const hash = hashBuffer(zipBuffer, 'sha256')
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

  return {functions, fnMap, tmpFiles}
}

async function cleanupTmpFiles(tmpFiles: string[]): Promise<void> {
  for (const f of tmpFiles) {
    await fs.promises.unlink(f).catch(() => {})
  }
  if (tmpFiles.length > 0) {
    const dir = path.dirname(tmpFiles[0])
    await fs.promises.rmdir(dir).catch(() => {})
  }
}

function encodePath(normalizedPath: string): string {
  return normalizedPath.split('/').map(encodeURIComponent).join('/')
}

async function apiRequest(
  token: string,
  method: string,
  endpoint: string,
  body?: unknown,
  binary = false,
  statusCb: (status: StatusInfo) => void = () => {}
): Promise<unknown> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'User-Agent': 'action-netlify-deploy'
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

  for (let attempt = 0; attempt <= API_MAX_RETRY; attempt++) {
    const response = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers,
      body: requestBody
    })

    if (
      API_RETRY_STATUSES.includes(response.status) &&
      attempt < API_MAX_RETRY
    ) {
      const retryAfter = response.headers.get('retry-after')
      const delay = retryAfter
        ? Number.parseInt(retryAfter, 10) * 1000
        : API_RETRY_DEFAULT_DELAY * (attempt + 1)
      statusCb({
        type: 'retry',
        msg: `Netlify API ${method} ${endpoint} returned ${response.status}; retry ${attempt + 1}/${API_MAX_RETRY} in ${Math.round(delay / 1000)}s`,
        phase: 'progress'
      })
      await new Promise(r => setTimeout(r, delay))
      continue
    }

    if (!response.ok) {
      const text = await response.text()
      throw new Error(
        `Netlify API ${method} ${endpoint}: ${response.status} ${text.slice(0, 500)}`
      )
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.includes('json')) {
      return response.json()
    }
    return response.text()
  }

  throw new Error(`Netlify API ${method} ${endpoint}: max retries exceeded`)
}

interface DeployResponse {
  id: string
  required: string[]
  required_functions: string[]
  ssl_url: string
  deploy_ssl_url: string
  isAsync: boolean
}

async function createSiteDeploy(
  token: string,
  siteId: string,
  files: Record<string, string>,
  functions: Record<string, string>,
  opts: {draft?: boolean; message?: string; branch?: string},
  statusCb: (status: StatusInfo) => void = () => {}
): Promise<DeployResponse> {
  const isAsync = Object.keys(files).length > 100
  const body: Record<string, unknown> = {
    files,
    async: isAsync,
    draft: opts.draft ?? false
  }
  if (Object.keys(functions).length > 0) body.functions = functions
  if (opts.branch) body.branch = opts.branch

  const queryParams = opts.message
    ? `?title=${encodeURIComponent(opts.message)}`
    : ''

  const url = `${API_BASE}/sites/${siteId}/deploys${queryParams}`
  const headers = {
    Authorization: `Bearer ${token}`,
    'User-Agent': 'action-netlify-deploy',
    'Content-Type': 'application/json'
  }
  const requestBody = JSON.stringify(body)

  // Sending the (potentially tens of MB) manifest can intermittently fail, so
  // retry indefinitely on any transient error; only a 4xx (bad token, invalid
  // manifest) is fatal. A retry may create a duplicate deploy if a prior attempt
  // succeeded but its response was lost.
  let attempt = 0
  while (true) {
    attempt++
    let reason = 'unknown error'
    let fatal: Error | undefined
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: requestBody
      })
      if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 429
      ) {
        const text = await response.text()
        fatal = new Error(
          `Netlify API POST /sites/${siteId}/deploys: ${response.status} ${text.slice(0, 500)}`
        )
      } else if (!response.ok) {
        reason = `HTTP ${response.status}`
      } else {
        const data = (await response.json()) as Record<string, unknown>
        if (!data || typeof data.id !== 'string') {
          throw new Error('Invalid deploy response: missing id')
        }
        return {
          id: data.id,
          required: Array.isArray(data.required) ? data.required : [],
          required_functions: Array.isArray(data.required_functions)
            ? data.required_functions
            : [],
          ssl_url: (data.ssl_url as string) ?? '',
          deploy_ssl_url: (data.deploy_ssl_url as string) ?? '',
          isAsync
        }
      }
    } catch (err) {
      reason = (err as Error).message
    }

    if (fatal) throw fatal

    statusCb({
      type: 'create-deploy',
      msg: `Deploy creation failed (attempt ${attempt}): ${reason}. Retrying in 2 min...`,
      phase: 'progress'
    })
    await new Promise(r => setTimeout(r, MANIFEST_RETRY_DELAY))
  }
}

async function uploadWithRetry(
  token: string,
  deployId: string,
  entry: FileEntry,
  maxRetry: number,
  statusCb: (status: StatusInfo) => void = () => {}
): Promise<void> {
  const encodedPath = encodePath(entry.normalizedPath)
  const endpoint =
    entry.assetType === 'function'
      ? `/deploys/${deployId}/functions/${encodedPath}`
      : `/deploys/${deployId}/files/${encodedPath}`

  let lastError: Error | undefined
  for (let attempt = 0; attempt <= maxRetry; attempt++) {
    try {
      const content = await fs.promises.readFile(entry.filepath)
      await apiRequest(token, 'PUT', endpoint, content, true, statusCb)
      return
    } catch (err) {
      lastError = err as Error
      if (attempt < maxRetry) {
        const delay = Math.min(
          UPLOAD_INITIAL_DELAY * 1.5 ** attempt * (0.5 + Math.random() * 0.5),
          UPLOAD_MAX_DELAY
        )
        statusCb({
          type: 'retry',
          msg: `Retry upload ${entry.normalizedPath} (${attempt + 1}/${maxRetry}) in ${Math.round(delay / 1000)}s: ${lastError.message}`,
          phase: 'progress'
        })
        await new Promise(r => setTimeout(r, delay))
      }
    }
  }
  throw new Error(
    `Failed to upload ${entry.normalizedPath} after ${maxRetry + 1} attempts: ${lastError?.message}`
  )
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
    await uploadWithRetry(token, deployId, entry, maxRetry, statusCb)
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
    const data = (await apiRequest(
      token,
      'GET',
      `/sites/${siteId}/deploys/${deployId}`,
      undefined,
      false,
      statusCb
    )) as Record<string, unknown>

    const state = data.state as string

    if (state === 'ready') {
      statusCb({
        type: 'wait-for-deploy',
        msg: 'Deploy is live!',
        phase: 'stop'
      })
      return {
        id: data.id as string,
        ssl_url: (data.ssl_url as string) ?? '',
        deploy_ssl_url: (data.deploy_ssl_url as string) ?? ''
      }
    }

    if (state === 'error') {
      throw new Error(
        `Deploy failed: ${(data.error_message as string) ?? 'unknown error'}`
      )
    }

    await new Promise(r => setTimeout(r, DEPLOY_POLL_INTERVAL))
  }

  throw new Error(`Deploy timed out after ${timeout} seconds`)
}

async function fetchSiteFiles(
  token: string,
  siteId: string,
  statusCb: (status: StatusInfo) => void = () => {}
): Promise<Record<string, string>> {
  const url = `${API_BASE}/sites/${siteId}/files`
  const headers = {
    Authorization: `Bearer ${token}`,
    'User-Agent': 'action-netlify-deploy'
  }

  // The manifest can be tens of MB and the endpoint intermittently 500s or
  // truncates the body. Retry indefinitely with a long pause; only a 4xx
  // (bad token, missing site) is treated as fatal since it can never recover.
  let attempt = 0
  while (true) {
    attempt++
    let reason = 'unknown error'
    let fatal: Error | undefined
    try {
      const response = await fetch(url, {headers})
      if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 429
      ) {
        const text = await response.text()
        fatal = new Error(
          `Netlify API GET /sites/${siteId}/files: ${response.status} ${text.slice(0, 500)}`
        )
      } else if (!response.ok) {
        reason = `HTTP ${response.status}`
      } else {
        const text = await response.text()
        const sizeMb = (Buffer.byteLength(text) / 1024 / 1024).toFixed(1)
        const data = JSON.parse(text)
        const files: Record<string, string> = {}
        if (Array.isArray(data)) {
          for (const file of data as {path?: string; sha?: string}[]) {
            if (file.path && file.sha) {
              files[file.path] = file.sha
            }
          }
        }
        statusCb({
          type: 'patch',
          msg: `Existing deploy manifest: ${Object.keys(files).length} files, ${sizeMb} MB`,
          phase: 'progress'
        })
        return files
      }
    } catch (err) {
      reason = (err as Error).message
    }

    if (fatal) throw fatal

    statusCb({
      type: 'patch',
      msg: `Manifest fetch failed (attempt ${attempt}): ${reason}. Retrying in 2 min...`,
      phase: 'progress'
    })
    await new Promise(r => setTimeout(r, MANIFEST_RETRY_DELAY))
  }
}

// A cached manifest is only usable for the exact deploy it was written from:
// patch mode merges local files over it, so a manifest belonging to any other
// deploy would resurrect deleted files or drop live ones. Anything unexpected
// invalidates the cache rather than raising - the API remains the source of truth.
export function parseManifestCache(
  raw: string,
  siteId: string,
  deployId: string
): Record<string, string> | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') return undefined
  const cache = parsed as Partial<ManifestCache>
  if (cache.version !== MANIFEST_CACHE_VERSION) return undefined
  if (cache.siteId !== siteId || cache.deployId !== deployId) return undefined
  const files = cache.files
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    return undefined
  }
  for (const hash of Object.values(files)) {
    if (typeof hash !== 'string') return undefined
  }
  return files as Record<string, string>
}

async function fetchPublishedDeployId(
  token: string,
  siteId: string,
  statusCb: (status: StatusInfo) => void
): Promise<string | undefined> {
  try {
    const site = (await apiRequest(
      token,
      'GET',
      `/sites/${siteId}`,
      undefined,
      false,
      statusCb
    )) as {published_deploy?: {id?: string}}
    return site?.published_deploy?.id
  } catch (err) {
    statusCb({
      type: 'patch',
      msg: `Could not read the published deploy id (${(err as Error).message}); ignoring the manifest cache`,
      phase: 'progress'
    })
    return undefined
  }
}

async function readManifestCache(
  cachePath: string,
  token: string,
  siteId: string,
  statusCb: (status: StatusInfo) => void
): Promise<Record<string, string> | undefined> {
  let raw: string
  try {
    raw = await fs.promises.readFile(cachePath, 'utf8')
  } catch {
    statusCb({
      type: 'patch',
      msg: `No manifest cache at ${cachePath}; fetching from the API`,
      phase: 'progress'
    })
    return undefined
  }

  const deployId = await fetchPublishedDeployId(token, siteId, statusCb)
  if (!deployId) return undefined

  const files = parseManifestCache(raw, siteId, deployId)
  if (!files) {
    statusCb({
      type: 'patch',
      msg: `Manifest cache at ${cachePath} does not match published deploy ${deployId}; fetching from the API`,
      phase: 'progress'
    })
    return undefined
  }

  statusCb({
    type: 'patch',
    msg: `Manifest cache hit for deploy ${deployId}: ${Object.keys(files).length} files`,
    phase: 'progress'
  })
  return files
}

async function writeManifestCache(
  cachePath: string,
  siteId: string,
  deployId: string,
  files: Record<string, string>,
  statusCb: (status: StatusInfo) => void
): Promise<void> {
  const cache: ManifestCache = {
    version: MANIFEST_CACHE_VERSION,
    siteId,
    deployId,
    files
  }
  const tmpPath = `${cachePath}.tmp`
  try {
    await fs.promises.mkdir(path.dirname(path.resolve(cachePath)), {
      recursive: true
    })
    // Write through a temp file so a cancelled job cannot leave a truncated
    // manifest behind that the next run would have to parse and reject.
    await fs.promises.writeFile(tmpPath, JSON.stringify(cache))
    await fs.promises.rename(tmpPath, cachePath)
    statusCb({
      type: 'patch',
      msg: `Cached manifest of deploy ${deployId} (${Object.keys(files).length} files) to ${cachePath}`,
      phase: 'progress'
    })
  } catch (err) {
    await fs.promises.unlink(tmpPath).catch(() => {})
    statusCb({
      type: 'warning',
      msg: `Failed to write the manifest cache to ${cachePath}: ${(err as Error).message}`,
      phase: 'progress'
    })
  }
}

async function waitForPrepared(
  token: string,
  siteId: string,
  deployId: string,
  timeout: number,
  statusCb: (status: StatusInfo) => void
): Promise<{required: string[]; required_functions: string[]}> {
  statusCb({
    type: 'wait-for-prepared',
    msg: 'Waiting for async deploy to be prepared...',
    phase: 'start'
  })

  const deadline = Date.now() + timeout * 1000
  while (Date.now() < deadline) {
    const data = (await apiRequest(
      token,
      'GET',
      `/sites/${siteId}/deploys/${deployId}`,
      undefined,
      false,
      statusCb
    )) as Record<string, unknown>

    const state = data.state as string

    if (
      state === 'prepared' ||
      state === 'uploading' ||
      state === 'uploaded' ||
      state === 'ready'
    ) {
      statusCb({
        type: 'wait-for-prepared',
        msg: 'Deploy prepared, proceeding with uploads',
        phase: 'stop'
      })
      return {
        required: Array.isArray(data.required) ? data.required : [],
        required_functions: Array.isArray(data.required_functions)
          ? data.required_functions
          : []
      }
    }

    if (state === 'error') {
      throw new Error(
        `Deploy failed during preparation: ${(data.error_message as string) ?? 'unknown error'}`
      )
    }

    await new Promise(r => setTimeout(r, DEPLOY_POLL_INTERVAL))
  }

  throw new Error(`Deploy preparation timed out after ${timeout} seconds`)
}

// Map the SHAs Netlify requested to local files/functions to upload. Any
// required SHA absent from the maps is content we cannot supply (e.g. a
// preserved remote file in patch mode) and is reported via `missing`.
export function buildUploadList(
  required: string[],
  fileMap: Map<string, FileEntry[]>,
  requiredFunctions: string[],
  fnMap: Map<string, FileEntry>
): {uploadList: FileEntry[]; missing: string[]} {
  const uploadList: FileEntry[] = []
  const missing: string[] = []
  for (const sha of required) {
    const entries = fileMap.get(sha)
    if (entries) uploadList.push(entries[0])
    else missing.push(sha)
  }
  for (const sha of requiredFunctions) {
    const entry = fnMap.get(sha)
    if (entry) uploadList.push(entry)
    else missing.push(sha)
  }
  return {uploadList, missing}
}

export async function deploy(options: DeployOptions): Promise<DeployResult> {
  const {
    siteId,
    token,
    dir,
    fnDir,
    draft = false,
    patch = false,
    manifestCachePath,
    message,
    branch,
    concurrentUpload = DEFAULT_CONCURRENT_UPLOAD,
    concurrentHash = DEFAULT_CONCURRENT_HASH,
    maxRetry = DEFAULT_MAX_RETRY,
    deployTimeout = DEFAULT_DEPLOY_TIMEOUT,
    statusCb = () => {}
  } = options

  // Step 1: Hash local files and functions
  const {files, fileMap} = await hashFiles(dir, concurrentHash, statusCb)

  let functions: Record<string, string> = {}
  let fnMap = new Map<string, FileEntry>()
  let tmpFiles: string[] = []
  if (fnDir) {
    const fnResult = await hashFunctions(fnDir, statusCb)
    functions = fnResult.functions
    fnMap = fnResult.fnMap
    tmpFiles = fnResult.tmpFiles
  }

  // In patch mode, merge local files into the existing site manifest
  if (patch) {
    statusCb({
      type: 'patch',
      msg: 'Fetching existing deploy manifest...',
      phase: 'start'
    })
    let existingFiles: Record<string, string> | undefined
    if (manifestCachePath) {
      existingFiles = await readManifestCache(
        manifestCachePath,
        token,
        siteId,
        statusCb
      )
    }
    if (!existingFiles) {
      existingFiles = await fetchSiteFiles(token, siteId, statusCb)
    }
    let preserved = 0
    for (const [filePath, hash] of Object.entries(existingFiles)) {
      if (!(filePath in files)) {
        files[filePath] = hash
        preserved++
      }
    }
    statusCb({
      type: 'patch',
      msg: `Merged ${Object.keys(files).length - preserved} local files with ${preserved} existing files`,
      phase: 'stop'
    })
  }

  const filesCount = Object.keys(files).length
  const functionsCount = Object.keys(functions).length
  if (filesCount === 0 && functionsCount === 0) {
    throw new Error('No files or functions to deploy')
  }

  try {
    // Step 2: Create deploy
    statusCb({
      type: 'create-deploy',
      msg: 'CDN diffing files...',
      phase: 'start'
    })
    const deployStartTime = Date.now()
    const siteDeploy = await createSiteDeploy(
      token,
      siteId,
      files,
      functions,
      {draft, message, branch},
      statusCb
    )

    // For async deploys, wait until Netlify finishes diffing to get real required lists
    let {required, required_functions} = siteDeploy
    if (siteDeploy.isAsync) {
      const prepared = await waitForPrepared(
        token,
        siteId,
        siteDeploy.id,
        deployTimeout,
        statusCb
      )
      required = prepared.required
      required_functions = prepared.required_functions
    }

    statusCb({
      type: 'create-deploy',
      msg: `CDN requesting ${required.length} files${required_functions.length ? ` and ${required_functions.length} functions` : ''}`,
      phase: 'stop'
    })

    // Step 3: Build upload list. A required SHA missing from the local maps is
    // a file Netlify needs but we cannot supply (e.g. a preserved remote file in
    // patch mode); uploading a partial set would hang until the deploy times
    // out, so fail fast with a clear error instead.
    const {uploadList, missing} = buildUploadList(
      required,
      fileMap,
      required_functions,
      fnMap
    )
    if (missing.length > 0) {
      throw new Error(
        `Netlify requires ${missing.length} file(s)/function(s) that are not available locally ` +
          `(e.g. ${missing.slice(0, 5).join(', ')}). In patch mode this means the existing deploy ` +
          'references content no longer on the CDN; retry, or run a full (non-patch) deploy.'
      )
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
    const elapsed = Math.floor((Date.now() - deployStartTime) / 1000)
    const remainingTimeout = Math.max(deployTimeout - elapsed, 10)
    const finalDeploy = await pollDeploy(
      token,
      siteId,
      siteDeploy.id,
      remainingTimeout,
      statusCb
    )

    // Only a production deploy becomes the site's published deploy, and only
    // that manifest is what patch mode merges over on the next run.
    if (manifestCachePath && !draft) {
      await writeManifestCache(
        manifestCachePath,
        siteId,
        finalDeploy.id,
        files,
        statusCb
      )
    }

    return {
      deployId: finalDeploy.id,
      deploy: finalDeploy
    }
  } finally {
    if (tmpFiles.length > 0) {
      await cleanupTmpFiles(tmpFiles)
    }
  }
}

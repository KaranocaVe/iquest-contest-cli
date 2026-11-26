import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { ApiError } from './api.js'

export async function readText(path) {
  if (path !== '-') return readFile(path, 'utf8')
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) text += chunk
  return text
}

export function inferLanguage(path) {
  return { '.cu': 'cuda', '.cpp': 'cuda', '.py': 'python' }[extname(path).toLowerCase()]
}

export async function readKernel(path, { contestId, problemSlug, language = inferLanguage(path), gpu }) {
  if (!language) throw new ApiError('Supply --language for this file or stdin.', { code: 'USAGE' })
  if (path === '-' && process.stdin.isTTY) {
    throw new ApiError('Pipe the source to stdin when using -.', { code: 'USAGE' })
  }
  const code = await readText(path)
  if (!code.trim() || code.length > 524_288) {
    throw new ApiError('Kernel source must contain 1 to 524,288 characters.', { code: 'USAGE' })
  }
  return { contestId, problemSlug, code, language, gpuType: gpu.toUpperCase() }
}

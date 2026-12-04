import { limits, renameActivity, validName } from './pka.js'
import { zipSync } from './vendor/fflate.js'

function outputName(filename, used) {
  const clean = filename.slice(0, -4).normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const base = (Array.from(clean).slice(0, 100).join('') || 'Activity') + '-renamed'
  let output = base + '.pka'
  let number = 2
  while (used.has(output.toLowerCase())) output = base + '-' + number++ + '.pka'
  used.add(output.toLowerCase())
  return output
}

self.onmessage = async ({ data: { files, name } }) => {
  if (!validName(name) || files.length > limits.files ||
      files.reduce((total, file) => total + file.size, 0) > limits.totalSize) {
    self.postMessage({ type: 'fatal', message: 'Check the file limits and the user name.' })
    return
  }
  const names = new Set()
  const archive = Object.create(null)
  let count = 0

  for (const [index, file] of files.entries()) {
    self.postMessage({ type: 'working', index })
    try {
      if (!/\.pka$/i.test(file.name)) throw new Error('Choose a .pka activity.')
      if (file.size > limits.fileSize) throw new Error('File exceeds the 16 MB limit.')
      const result = await renameActivity(new Uint8Array(await file.arrayBuffer()), name)
      const filename = outputName(file.name, names)
      archive[filename] = result
      count++
      self.postMessage({ type: 'success', index, filename, blob: new Blob([result]) })
    } catch (error) {
      self.postMessage({ type: 'failure', index, message: error.message })
    }
  }

  let blob
  let zipFailed = false
  if (count > 1) {
    try {
      blob = new Blob([zipSync(archive, { level: 0 })], { type: 'application/zip' })
    } catch {
      zipFailed = true
    }
  }
  self.postMessage({ type: 'done', count, blob, zipFailed })
}

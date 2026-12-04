import { encrypt, makeSession } from './vendor/twofish.js'

export const MiB = 1024 * 1024
export const limits = { files: 20, fileSize: 16 * MiB, totalSize: 64 * MiB, expandedSize: 48 * MiB }
const blockSize = 16
const session = makeSession(new Uint8Array(blockSize).fill(0x89))

// Packet Tracer's modern PKA container uses Twofish-EAX around a Qt zlib stream.
function doubleBlock(block) {
  const doubled = new Uint8Array(blockSize)
  let carry = 0
  for (let i = blockSize - 1; i >= 0; i--) {
    doubled[i] = (block[i] << 1) | carry
    carry = block[i] >>> 7
  }
  if (carry) doubled[blockSize - 1] ^= 0x87
  return doubled
}

const zeroEncrypted = new Uint8Array(blockSize)
encrypt(new Uint8Array(blockSize), 0, zeroEncrypted, 0, session)
const completeKey = doubleBlock(zeroEncrypted)
const partialKey = doubleBlock(completeKey)

function mac(domain, bytes) {
  const state = new Uint8Array(blockSize)
  state[blockSize - 1] = domain
  let offset = 0
  if (bytes.length) {
    encrypt(state, 0, state, 0, session)
    while (offset + blockSize < bytes.length) {
      for (let i = 0; i < blockSize; i++) state[i] ^= bytes[offset + i]
      encrypt(state, 0, state, 0, session)
      offset += blockSize
    }
    const remainder = bytes.length - offset
    for (let i = 0; i < remainder; i++) state[i] ^= bytes[offset + i]
    if (remainder < blockSize) state[remainder] ^= 0x80
  }
  const key = bytes.length % blockSize ? partialKey : completeKey
  for (let i = 0; i < blockSize; i++) state[i] ^= key[i]
  encrypt(state, 0, state, 0, session)
  return state
}

const nonce = mac(0, new Uint8Array(blockSize).fill(0x10))
const headerMac = mac(1, new Uint8Array())

function tag(body) {
  const result = mac(2, body)
  for (let i = 0; i < blockSize; i++) result[i] ^= nonce[i] ^ headerMac[i]
  return result
}

function equal(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

function counterMode(bytes) {
  const counter = nonce.slice()
  const keystream = new Uint8Array(blockSize)
  const output = new Uint8Array(bytes.length)
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    encrypt(counter, 0, keystream, 0, session)
    const length = Math.min(blockSize, bytes.length - offset)
    for (let i = 0; i < length; i++) output[offset + i] = bytes[offset + i] ^ keystream[i]
    for (let i = blockSize - 1; i >= 0; i--) {
      counter[i]++
      if (counter[i]) break
    }
  }
  return output
}

function reverseLayer(bytes, reverse) {
  const length = bytes.length
  const output = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    const mirror = length - 1 - i
    const index = reverse ? mirror : i
    output[i] = bytes[mirror] ^ ((length * (1 - index)) & 255)
  }
  return output
}

function applyLengthMask(bytes) {
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= (bytes.length - i) & 255
  return bytes
}

async function unpack(input) {
  if (input.length < 6) throw new Error('Empty or invalid Packet Tracer file.')
  const sealed = reverseLayer(input, false)
  const body = sealed.subarray(0, -blockSize)
  const modern = sealed.length >= blockSize + 6 && equal(tag(body), sealed.subarray(-blockSize))
  const payload = applyLengthMask(modern ? counterMode(body) : input.slice())
  const zlibHeader = (payload[4] << 8) | payload[5]
  if ((payload[4] & 15) !== 8 || zlibHeader % 31 !== 0) {
    throw new Error('Unsupported or damaged Packet Tracer file.')
  }
  const size = new DataView(payload.buffer).getUint32(0)
  if (size === 0 || size > limits.expandedSize) {
    throw new Error('Activity exceeds the 48 MB expanded size limit or is damaged.')
  }
  const xml = new Uint8Array(size)
  const reader = new Blob([payload.subarray(4)]).stream()
    .pipeThrough(new DecompressionStream('deflate')).getReader()
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > size) throw new Error('Unexpected expanded size.')
      xml.set(value, offset)
      offset += value.length
    }
    if (offset !== size) throw new Error('Unexpected expanded size.')
  } catch {
    await reader.cancel().catch(() => {})
    throw new Error('The activity’s compressed data is damaged.')
  } finally {
    reader.releaseLock()
  }
  return { xml, modern }
}

async function pack(xml, modern) {
  const stream = new Blob([xml]).stream().pipeThrough(new CompressionStream('deflate'))
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer())
  const payload = new Uint8Array(compressed.length + 4)
  new DataView(payload.buffer).setUint32(0, xml.length)
  payload.set(compressed, 4)
  applyLengthMask(payload)
  if (!modern) return payload
  const body = counterMode(payload)
  const sealed = new Uint8Array(body.length + blockSize)
  sealed.set(body)
  sealed.set(tag(body), body.length)
  return reverseLayer(sealed, true)
}

// A byte string keeps offsets aligned with the file, including legacy control
// bytes and non-UTF-8 data outside the profile. Never parse activity HTML as DOM.
function byteString(bytes) {
  const chunks = []
  for (let start = 0; start < bytes.length; start += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)))
  }
  return chunks.join('')
}

const openRoot = /^(?:\xef\xbb\xbf)?\s*(?:<\?xml[^?]*\?>\s*)?<PACKETTRACER5_ACTIVITY\s*>/
const tagPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'<>])*>/g

function scanChildren(text, parent, start, wanted, first = false) {
  const tokens = new RegExp(tagPattern)
  tokens.lastIndex = start
  const stack = []
  const found = []
  let current
  for (let token; (token = tokens.exec(text));) {
    const [raw, closing, tagName] = token
    const selfClosing = raw.endsWith('/>')
    if (!tagName) continue
    const end = tokens.lastIndex
    if (closing) {
      if (stack.length === 0 && tagName === parent) return { found, close: token.index }
      if (stack.pop() !== tagName) break
      if (!stack.length && current) {
        found.push({ ...current, close: token.index, end })
        if (first) return { found }
        current = undefined
      }
    } else {
      if (!stack.length && tagName === wanted) {
        const element = { start: token.index, openEnd: end, raw, selfClosing: Boolean(selfClosing) }
        if (selfClosing) {
          found.push({ ...element, end })
          if (first) return { found }
        } else {
          current = element
        }
      }
      if (!selfClosing) stack.push(tagName)
      if (stack.length > 512) break
    }
  }
  throw new Error('The activity structure is damaged or unsupported.')
}

function patchName(xml, name) {
  const text = byteString(xml)
  const root = text.match(openRoot)
  if (!root) throw new Error('The file is not a supported Packet Tracer activity.')

  const { found: [working] } = scanChildren(text, 'PACKETTRACER5_ACTIVITY', root[0].length, 'PACKETTRACER5', true)
  if (!working || working.selfClosing) throw new Error('No saved working network was found.')
  const network = scanChildren(text, 'PACKETTRACER5', working.openEnd, 'USER_PROFILE')
  if (network.found.length > 1) throw new Error('More than one saved profile was found.')
  const profile = network.found[0]
  const escaped = name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const nameElement = '<NAME>' + escaped + '</NAME>'
  let start, end, replacement
  if (!profile) {
    start = end = network.close
    replacement = '<USER_PROFILE>' + nameElement + '<EMAIL/><ADDITIONAL_INFO/></USER_PROFILE>'
  } else if (profile.selfClosing) {
    start = profile.start
    end = profile.end
    replacement = profile.raw.slice(0, -2) + '>' + nameElement + '</USER_PROFILE>'
  } else {
    const names = scanChildren(text, 'USER_PROFILE', profile.openEnd, 'NAME')
    if (names.found.length > 1) throw new Error('More than one saved name was found.')
    const entry = names.found[0]
    if (!entry) {
      start = end = names.close
      replacement = nameElement
    } else if (entry.selfClosing) {
      start = entry.start
      end = entry.end
      replacement = entry.raw.slice(0, -2) + '>' + escaped + '</NAME>'
    } else {
      start = entry.openEnd
      end = entry.close
      replacement = escaped
    }
  }

  const bytes = new TextEncoder().encode(replacement)
  const updated = new Uint8Array(start + bytes.length + xml.length - end)
  updated.set(xml.subarray(0, start))
  updated.set(bytes, start)
  updated.set(xml.subarray(end), start + bytes.length)
  return updated
}

export function validName(name) {
  return Boolean(name.trim()) && name.length <= 120 && !/[\x00-\x1f\ufffe\uffff]/.test(name)
}

export async function renameActivity(input, name) {
  if (!validName(name)) throw new Error('Enter a name between 1 and 120 characters.')
  if (input.length > limits.fileSize) throw new Error('File exceeds the 16 MB limit.')
  const { xml, modern } = await unpack(input)
  const updated = patchName(xml, name)
  if (updated.length > limits.expandedSize) throw new Error('Activity exceeds the expanded size limit.')
  const result = await pack(updated, modern)
  if (!equal((await unpack(result)).xml, updated)) throw new Error('Could not verify the generated activity.')
  return result
}

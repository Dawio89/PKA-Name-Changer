import { limits, MiB, validName } from './pka.js'
import { bindDownload, prepareDownload } from './download.js?v=3'

const select = id => document.getElementById(id)
const nameInput = select('user-name')
const picker = select('files')
const drop = select('drop-zone')
const generate = select('generate')
const cancel = select('cancel')
const clear = select('clear')
const queue = select('queue')
const empty = select('empty')
const count = select('count')
const result = select('result')
const status = select('status')
const zip = select('zip')
const notice = select('file-notice')

let entries = []
let worker
let zipDownload
let summary = ''

function reportDownloadError(message) {
  result.hidden = false
  status.textContent = message
}

function downloadLink(download) {
  const link = document.createElement('a')
  bindDownload(link, download, reportDownloadError)
  link.textContent = 'Download'
  link.setAttribute('aria-label', 'Download ' + download.file.name)
  return link
}

function render() {
  generate.disabled = Boolean(worker) || !entries.length || !validName(nameInput.value)
  nameInput.disabled = Boolean(worker)
  picker.disabled = Boolean(worker)
  cancel.hidden = !worker
  clear.hidden = !entries.length || Boolean(worker)
  empty.hidden = entries.length !== 0
  count.textContent = entries.length === 1 ? '1 file selected' : entries.length + ' files selected'
  result.hidden = !summary
  status.textContent = summary
  zip.hidden = !zipDownload
  if (zipDownload) bindDownload(zip, zipDownload, reportDownloadError)
  else {
    zip.removeAttribute('href')
    zip.onclick = null
  }

  queue.replaceChildren()
  entries.forEach((entry, index) => {
    const row = document.createElement('li')
    row.className = 'file-row'
    const info = document.createElement('div')
    info.className = 'file-info'
    const title = document.createElement('p')
    title.className = 'file-title'
    title.textContent = entry.file.name
    const state = document.createElement('p')
    state.className = 'file-state'
    if (entry.error) state.classList.add('error')
    state.textContent = entry.label ?? (entry.file.size / MiB).toFixed(2) + ' MB'
    info.append(title, state)

    const actions = document.createElement('div')
    actions.className = 'file-actions'
    if (entry.download) actions.append(downloadLink(entry.download))
    if (!worker) {
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'quiet'
      remove.textContent = 'Remove'
      remove.setAttribute('aria-label', 'Remove ' + entry.file.name)
      remove.addEventListener('click', () => {
        resetResults()
        entries.splice(index, 1)
        render()
        picker.focus()
      })
      actions.append(remove)
    }
    row.append(info, actions)
    queue.append(row)
  })
}

function resetResults() {
  if (zipDownload) URL.revokeObjectURL(zipDownload.url)
  zipDownload = undefined
  summary = ''
  entries = entries.map(({ file, key, download }) => {
    if (download) URL.revokeObjectURL(download.url)
    return { file, key }
  })
}

function addFiles(files) {
  if (worker) return
  const messages = new Set()
  const accepted = []
  const keys = new Set(entries.map(entry => entry.key))
  let total = entries.reduce((sum, entry) => sum + entry.file.size, 0)
  for (const file of files) {
    const key = JSON.stringify([file.name, file.size, file.lastModified])
    if (!/\.pka$/i.test(file.name)) {
      messages.add('Choose .pka files.')
    } else if (file.size > limits.fileSize) {
      messages.add('Files over 16 MB were skipped.')
    } else if (keys.has(key)) {
      messages.add('Duplicate selections were skipped.')
    } else if (entries.length + accepted.length >= limits.files || total + file.size > limits.totalSize) {
      messages.add('The batch limit is 20 files and 64 MB total.')
    } else {
      accepted.push({ file, key })
      keys.add(key)
      total += file.size
    }
  }
  if (accepted.length) {
    resetResults()
    entries.push(...accepted)
  }
  notice.textContent = [...messages].join(' ')
  notice.hidden = !messages.size
  render()
}

function stopWorker() {
  worker?.terminate()
  worker = undefined
}

nameInput.addEventListener('input', () => {
  if (summary) resetResults()
  render()
})
picker.addEventListener('change', () => {
  addFiles(picker.files)
  picker.value = ''
})
clear.addEventListener('click', () => {
  resetResults()
  entries = []
  notice.hidden = true
  render()
  picker.focus()
})
cancel.addEventListener('click', () => {
  stopWorker()
  resetResults()
  summary = 'Generation cancelled.'
  render()
  generate.focus()
})

for (const eventName of ['dragenter', 'dragover', 'drop']) {
  window.addEventListener(eventName, event => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    if (eventName === 'drop') {
      drop.classList.remove('active')
      if (drop.contains(event.target)) addFiles(event.dataTransfer.files)
    } else if (!worker && drop.contains(event.target)) {
      drop.classList.add('active')
      event.dataTransfer.dropEffect = 'copy'
    } else {
      drop.classList.remove('active')
      event.dataTransfer.dropEffect = 'none'
    }
  })
}
drop.addEventListener('dragleave', event => {
  if (!drop.contains(event.relatedTarget)) drop.classList.remove('active')
})

generate.addEventListener('click', () => {
  if (worker || !entries.length || !validName(nameInput.value)) return
  resetResults()
  if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
    summary = 'Use a current browser with Compression Streams support.'
    render()
    return
  }

  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  } catch {
    summary = 'Could not start the file processor.'
    render()
    return
  }

  worker.onmessage = ({ data }) => {
    const entry = entries[data.index]
    if (data.type === 'working') {
      entry.label = 'Processing…'
      summary = 'Processing ' + (data.index + 1) + ' of ' + entries.length + '…'
    } else if (data.type === 'success') {
      entry.label = 'Ready'
      entry.download = prepareDownload(data.blob, data.filename)
    } else if (data.type === 'failure') {
      entry.error = true
      entry.label = data.message
    } else if (data.type === 'done') {
      stopWorker()
      summary = data.count + ' of ' + entries.length + ' ready.'
      if (data.zipFailed) summary += ' Download the files individually.'
      if (data.blob) zipDownload = prepareDownload(data.blob, 'packet-tracer-activities.zip')
      render()
      if (zipDownload) zip.focus()
      else queue.querySelector('a')?.focus()
      return
    } else if (data.type === 'fatal') {
      stopWorker()
      summary = data.message
    }
    render()
  }
  worker.onerror = event => {
    event.preventDefault()
    stopWorker()
    for (const entry of entries) {
      if (entry.label === 'Processing…') entry.label = undefined
    }
    summary = 'The file processor stopped. Try a smaller batch.'
    render()
    generate.focus()
  }
  summary = 'Starting…'
  render()
  cancel.focus()
  worker.postMessage({ files: entries.map(entry => entry.file), name: nameInput.value })
})

render()

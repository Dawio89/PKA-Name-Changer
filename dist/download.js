const workerUrl = new URL('./download-sw.js', import.meta.url)
let serviceWorker
try {
  serviceWorker = navigator.serviceWorker
  serviceWorker?.register(workerUrl).catch(() => {})
} catch {
  // A sandboxed frame can deny service worker access. Named Blob links still work.
}

function stageDownload(controller, id, file) {
  return new Promise(resolve => {
    const channel = new MessageChannel()
    const finish = ready => {
      clearTimeout(timer)
      channel.port1.close()
      resolve(ready)
    }
    const timer = setTimeout(() => finish(false), 1200)
    channel.port1.onmessage = ({ data }) => finish(data === true)
    try {
      controller.postMessage({ id, file }, [channel.port2])
    } catch {
      finish(false)
    }
  })
}

export function prepareDownload(blob, filename) {
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' })
  return { file, url: URL.createObjectURL(file) }
}

async function saveWithPicker(file, extension) {
  let destination
  try {
    destination = await window.showSaveFilePicker({
      suggestedName: file.name,
      types: [{
        description: extension === 'zip' ? 'ZIP archive' : 'Packet Tracer activity',
        accept: { [file.type]: ['.' + extension] },
      }],
    })
  } catch (error) {
    if (error.name === 'AbortError') return true
    if (error.name === 'SecurityError' || error.name === 'NotAllowedError') return false
    throw error
  }

  const writable = await destination.createWritable()
  try {
    await writable.write(file)
    await writable.close()
  } catch (error) {
    await writable.abort().catch(() => {})
    throw error
  }
  return true
}

export function bindDownload(link, download, reportError) {
  link.href = download.url
  link.download = download.file.name
  link.onclick = async event => {
    if (event.defaultPrevented || event.button !== 0 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return
    }

    const controller = serviceWorker?.controller
    const hasWorker = controller?.scriptURL === workerUrl.href
    const hasPicker = typeof window.showSaveFilePicker === 'function'
    if (!hasPicker && !hasWorker) return

    event.preventDefault()
    const extension = download.file.name.endsWith('.zip') ? 'zip' : 'pka'
    try {
      if (hasPicker && await saveWithPicker(download.file, extension)) return

      const id = hasWorker ? crypto.randomUUID() : null
      const staged = id && await stageDownload(controller, id, download.file)
      const trigger = document.createElement('a')
      if (staged) {
        // Navigate through the service worker. Its response supplies the attachment name.
        trigger.href = new URL('./__download/activity.' + extension + '?id=' + id, import.meta.url)
      } else {
        trigger.href = download.url
        trigger.download = download.file.name
      }
      document.body.append(trigger)
      trigger.click()
      trigger.remove()
    } catch {
      reportError('Could not save ' + download.file.name + '. Choose Download to retry.')
    }
  }
}

import fs from 'node:fs/promises'
import path from 'node:path'
import { assertQaPath } from './release-target-policy.mjs'

const [profile, output] = process.argv.slice(2)
const networkProbe = output === '--network-probe'
await assertQaPath(process.cwd(), path.resolve(profile, 'DevToolsActivePort'))
if (!networkProbe) await assertQaPath(process.cwd(), path.resolve(output))
const port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid owned local CDP port.')
const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(10000) })).json()
const matchingPages = pages.filter(item => item.type === 'page' && item.url === 'karaoke://app/index.html')
const page = matchingPages[0]
const debuggerUrl = page && new URL(page.webSocketDebuggerUrl)
if (matchingPages.length !== 1 || debuggerUrl.protocol !== 'ws:'
  || debuggerUrl.hostname !== '127.0.0.1' || debuggerUrl.port !== String(port)) throw new Error('No exact owned local app page.')
const socket = new WebSocket(page.webSocketDebuggerUrl)
const pending = new Map()
let sequence = 0
const deadline = setTimeout(() => {
  for (const request of pending.values()) request.reject(new Error('Installed UI capture timed out.'))
  socket.close()
  process.exitCode = 2
}, 30000)
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data)
  const request = pending.get(message.id)
  if (request) {
    pending.delete(message.id)
    message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result)
  }
}
try {
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  if (networkProbe) {
    const tree = await call('Page.getFrameTree')
    const url = `https://api.github.com/?karaoke-isolation=${crypto.randomUUID()}`
    const { resource } = await call('Network.loadNetworkResource', {
      frameId: tree.frameTree.frame.id, url, options: { disableCache: true, includeCredentials: false },
    })
    if (resource.stream) await call('IO.close', { handle: resource.stream })
    console.log(JSON.stringify({ url, resource }))
  } else {
    const result = await call('Runtime.evaluate', {
      expression: '({ready:document.readyState,children:document.querySelector("#root")?.childElementCount,text:document.body.innerText,width:innerWidth,height:innerHeight})',
      returnByValue: true,
    })
    const dom = result.result.value
    if (dom?.ready !== 'complete' || !dom.children || !dom.text?.includes('Karaoke Studio')
      || dom.width < 100 || dom.height < 100) throw new Error('Rendered installed DOM is not ready.')
    const png = await call('Page.captureScreenshot', { format: 'png', fromSurface: true })
    await fs.writeFile(output, Buffer.from(png.data, 'base64'))
    console.log(JSON.stringify({ dom }))
  }
} finally {
  clearTimeout(deadline)
  socket.close()
}

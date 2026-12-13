const { parentPort } = process
parentPort.on('message', ({ data }) => {
  if (data.type === 'shutdown' && !process.argv.includes('--ignore-shutdown'))
    process.exit(0)
})
if (!process.argv.includes('--withhold-ready'))
  parentPort.postMessage({ type: 'ready' })

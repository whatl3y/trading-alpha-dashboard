import fastifyStatic from '@fastify/static'
import { fileURLToPath } from 'node:url'
import { buildApi } from './app'

const serveWeb = process.argv.includes('--web')
if (serveWeb) {
  process.env.DASHBOARD_DATA_MODE ??= 'postgres'
  process.env.DASHBOARD_DATA_SOURCE ??= 'exchange'
}
const app = buildApi()
if (serveWeb) {
  await app.register(fastifyStatic, { root: fileURLToPath(new URL('../../web/dist/', import.meta.url)) })
  app.setNotFoundHandler((request, reply) => {
    if (
      request.method === 'GET' &&
      request.headers.accept?.includes('text/html') &&
      !/^\/(v1|assets)(\/|$)/.test(request.url)
    ) {
      return reply.sendFile('index.html')
    }
    return reply.code(404).send({ error: 'Resource not found' })
  })
}
const port = Number(process.env.API_PORT ?? 4100)
const host = process.env.API_HOST ?? '127.0.0.1'
try {
  const address = await app.listen({ port, host })
  console.log('Exposure API listening at ' + address)
} catch (error) {
  console.error(error)
  await app.close()
  process.exitCode = 1
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
  })
}

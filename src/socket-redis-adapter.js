'use strict';

/**
 * Installs the Socket.IO Redis adapter using dedicated Redis pub/sub clients.
 * The application Redis client must remain dedicated to commands and Lua scripts.
 */
async function installSocketRedisAdapter(io, redis, createAdapter) {
  if (!io || !redis || typeof redis.duplicate !== 'function' || typeof createAdapter !== 'function') {
    throw new Error('INVALID_SOCKET_REDIS_ADAPTER_CONFIGURATION');
  }
  const pubClient = redis.duplicate();
  const subClient = redis.duplicate();
  await Promise.all([pubClient.connect(), subClient.connect()]);
  io.adapter(createAdapter(pubClient, subClient));
  return {
    pubClient,
    subClient,
    async close() {
      await Promise.all([
        pubClient.isOpen ? pubClient.quit().catch(() => {}) : Promise.resolve(),
        subClient.isOpen ? subClient.quit().catch(() => {}) : Promise.resolve()
      ]);
    }
  };
}

module.exports = { installSocketRedisAdapter };

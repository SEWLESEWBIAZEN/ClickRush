'use strict';

const { randomUUID } = require('node:crypto');

class RedisNodeBus {
  constructor({ pubClient, subClient, nodeId, prefix = 'clickrush:nodes', defaultTimeoutMs = 3000 }) {
    if (!pubClient || !subClient || !nodeId) throw new Error('INVALID_NODE_BUS_CONFIGURATION');
    if (!Number.isSafeInteger(defaultTimeoutMs) || defaultTimeoutMs < 50) throw new Error('INVALID_NODE_BUS_TIMEOUT');
    this.pubClient = pubClient;
    this.subClient = subClient;
    this.nodeId = nodeId;
    this.prefix = prefix;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.handlers = new Map();
    this.pending = new Map();
    this.started = false;
    this.onMessage = this.onMessage.bind(this);
  }

  nodeChannel(nodeId) { return `${this.prefix}:${nodeId}`; }
  responseChannel() { return `${this.prefix}:${this.nodeId}:responses`; }

  async start() {
    if (this.started) return;
    await this.subClient.subscribe(this.nodeChannel(this.nodeId), this.onMessage);
    await this.subClient.subscribe(this.responseChannel(), this.onMessage);
    this.started = true;
  }

  register(type, handler) {
    if (typeof type !== 'string' || !/^[a-z][a-z0-9:._-]{1,63}$/i.test(type) || typeof handler !== 'function') {
      throw new Error('INVALID_NODE_BUS_HANDLER');
    }
    this.handlers.set(type, handler);
    return () => this.handlers.delete(type);
  }

  async request(targetNodeId, type, payload, timeoutMs = this.defaultTimeoutMs) {
    if (!this.started) throw new Error('NODE_BUS_NOT_STARTED');
    if (!targetNodeId || targetNodeId === this.nodeId) throw new Error('INVALID_REMOTE_NODE');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 50) throw new Error('INVALID_NODE_BUS_TIMEOUT');
    const requestId = randomUUID();
    const message = {
      version: 1, kind: 'request', requestId, from: this.nodeId,
      replyTo: this.responseChannel(), type, payload
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('NODE_REQUEST_TIMEOUT'));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.pubClient.publish(this.nodeChannel(targetNodeId), JSON.stringify(message)).catch(error => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error);
      });
    });
  }

  async onMessage(raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!message || message.version !== 1 || typeof message.kind !== 'string') return;

    if (message.kind === 'response') {
      const pending = this.pending.get(message.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.requestId);
      if (message.ok) pending.resolve(message.result);
      else pending.reject(new Error(message.error || 'REMOTE_NODE_ERROR'));
      return;
    }

    if (message.kind !== 'request' || !message.requestId || !message.replyTo || !message.type) return;
    const handler = this.handlers.get(message.type);
    let response;
    try {
      if (!handler) throw new Error('NODE_HANDLER_NOT_FOUND');
      const result = await handler(message.payload, { from: message.from, requestId: message.requestId });
      response = { version: 1, kind: 'response', requestId: message.requestId, ok: true, result };
    } catch (error) {
      response = { version: 1, kind: 'response', requestId: message.requestId, ok: false, error: error.message || 'REMOTE_NODE_ERROR' };
    }
    await this.pubClient.publish(message.replyTo, JSON.stringify(response)).catch(() => {});
  }

  async close() {
    if (!this.started) return;
    await Promise.all([
      this.subClient.unsubscribe(this.nodeChannel(this.nodeId)),
      this.subClient.unsubscribe(this.responseChannel())
    ]);
    this.started = false;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('NODE_BUS_CLOSED'));
      this.pending.delete(id);
    }
  }
}

module.exports = { RedisNodeBus };

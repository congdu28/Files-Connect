import crypto from 'node:crypto';
import type http from 'node:http';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { getNetworkGroupKey, normalizeIp } from './network.js';

export type DeviceType = 'mobile' | 'tablet' | 'desktop';
export type PeerConnectionStatus = 'online' | 'away';

export interface PublicPeerInfo {
  id: string;
  displayName: string;
  deviceType: DeviceType;
  os: string;
  browser: string;
  status: PeerConnectionStatus;
}

export interface SignalingOptions {
  graceHoldMs?: number;
}

interface ConnectedPeer extends PublicPeerInfo {
  ws: WebSocket | null;
  ip: string;
  clientId: string | null;
  defaultGroup: string;
  customRoom: string | null;
  alive: boolean;
  missedPongs: number;
  introduced: boolean;
  disconnectTimer: NodeJS.Timeout | null;
  queuedSignals: Array<Record<string, unknown>>;
}

const DEFAULT_GRACE_HOLD_MS = 180_000;
const HEARTBEAT_INTERVAL_MS = 45_000;
const MAX_QUEUED_SIGNALS = 20;

const RELAYED_SIGNAL_TYPES = new Set([
  'transfer-offer',
  'transfer-accept',
  'transfer-reject',
  'transfer-cancel',
  'transport-fallback',
  'rtc-offer',
  'rtc-answer',
  'rtc-ice',
  'text-offer',
  'text-ack'
]);

const QUEUEABLE_AWAY_SIGNAL_TYPES = new Set(['text-offer', 'transfer-offer']);

const ROOM_CODE_RE = /^[A-Z0-9]{4,12}$/;

function getActiveRoom(peer: ConnectedPeer): string {
  return peer.customRoom ? `room:${peer.customRoom}` : peer.defaultGroup;
}

function toPublicPeer(peer: ConnectedPeer): PublicPeerInfo {
  return {
    id: peer.id,
    displayName: peer.displayName,
    deviceType: peer.deviceType,
    os: peer.os,
    browser: peer.browser,
    status: peer.status
  };
}

function safeSend(ws: WebSocket | null, payload: unknown): boolean {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function sanitizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  return ROOM_CODE_RE.test(cleaned) ? cleaned : null;
}

function sanitizeString(raw: unknown, fallback: string, maxLen = 64): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function sanitizeDeviceType(raw: unknown): DeviceType {
  if (raw === 'mobile' || raw === 'tablet' || raw === 'desktop') return raw;
  return 'desktop';
}

const ALLOWED_WS_PATHS = new Set(['/ws', '/api/ws', '/api/index']);

function pickHeaderIp(header: string | string[] | undefined): string | undefined {
  if (typeof header === 'string') {
    return header.split(',')[0]?.trim();
  }
  if (Array.isArray(header) && header.length > 0) {
    return header[0]?.split(',')[0]?.trim();
  }
  return undefined;
}

export function attachSignaling(
  server: http.Server,
  options: SignalingOptions = {}
): WebSocketServer {
  const graceHoldMs = options.graceHoldMs ?? DEFAULT_GRACE_HOLD_MS;
  const wss = new WebSocketServer({ noServer: true });
  const peers = new Map<string, ConnectedPeer>();

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (!ALLOWED_WS_PATHS.has(pathname)) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  function getRoomPeers(room: string, excludeId?: string): PublicPeerInfo[] {
    const result: PublicPeerInfo[] = [];
    for (const peer of peers.values()) {
      if (!peer.introduced) continue;
      if (peer.id === excludeId) continue;
      if (getActiveRoom(peer) === room) {
        result.push(toPublicPeer(peer));
      }
    }
    return result;
  }

  function broadcastToRoom(room: string, payload: unknown, excludeId?: string): void {
    for (const peer of peers.values()) {
      if (!peer.introduced) continue;
      if (peer.id === excludeId) continue;
      if (getActiveRoom(peer) === room) {
        safeSend(peer.ws, payload);
      }
    }
  }

  function leaveCurrentRoom(peer: ConnectedPeer): void {
    if (!peer.introduced) return;
    const oldRoom = getActiveRoom(peer);
    broadcastToRoom(oldRoom, { type: 'peer-left', peerId: peer.id }, peer.id);
  }

  function expirePeer(peer: ConnectedPeer): void {
    if (peer.disconnectTimer) {
      clearTimeout(peer.disconnectTimer);
      peer.disconnectTimer = null;
    }
    peer.queuedSignals = [];
    if (peers.get(peer.id) === peer) {
      leaveCurrentRoom(peer);
      peers.delete(peer.id);
    }
  }

  const heartbeat = setInterval(() => {
    for (const peer of peers.values()) {
      if (!peer.ws || peer.status === 'away') {
        continue;
      }
      if (!peer.alive) {
        peer.missedPongs += 1;
        if (peer.missedPongs >= 2) {
          try {
            peer.ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
      } else {
        peer.missedPongs = 0;
      }
      peer.alive = false;
      try {
        peer.ws.ping();
      } catch {
        // ignore
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  server.on('close', () => {
    clearInterval(heartbeat);
    for (const peer of peers.values()) {
      if (peer.disconnectTimer) {
        clearTimeout(peer.disconnectTimer);
        peer.disconnectTimer = null;
      }
    }
    wss.close();
  });

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  wss.on('connection', (ws, req) => {
    const rawIp =
      pickHeaderIp(req.headers['x-vercel-forwarded-for']) ??
      pickHeaderIp(req.headers['x-forwarded-for']) ??
      req.socket.remoteAddress;
    const ip = normalizeIp(rawIp);
    const defaultGroup = getNetworkGroupKey(ip);

    let activePeer: ConnectedPeer = {
      id: crypto.randomUUID(),
      ws,
      ip,
      clientId: null,
      defaultGroup,
      customRoom: null,
      displayName: 'Device',
      deviceType: 'desktop',
      os: 'Unknown',
      browser: 'Browser',
      status: 'online',
      alive: true,
      missedPongs: 0,
      introduced: false,
      disconnectTimer: null,
      queuedSignals: []
    };

    peers.set(activePeer.id, activePeer);

    ws.on('pong', () => {
      if (activePeer.ws !== ws) return;
      activePeer.alive = true;
      activePeer.missedPongs = 0;
    });

    ws.on('message', (data: RawData) => {
      if (activePeer.ws !== ws) return;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg.type;
      if (typeof type !== 'string') return;

      if (type === 'ping') {
        activePeer.alive = true;
        activePeer.missedPongs = 0;
        safeSend(ws, { type: 'pong', ts: Date.now() });
        return;
      }

      if (type === 'hello') {
        const incomingClientId =
          typeof msg.clientId === 'string' && msg.clientId.trim()
            ? msg.clientId.trim().slice(0, 64)
            : null;

        let reattached = false;
        let previousRoom = getActiveRoom(activePeer);
        let wasIntroduced = activePeer.introduced;

        if (incomingClientId) {
          for (const existing of Array.from(peers.values())) {
            if (
              existing.introduced &&
              existing.id !== activePeer.id &&
              existing.clientId === incomingClientId
            ) {
              if (existing.disconnectTimer) {
                clearTimeout(existing.disconnectTimer);
                existing.disconnectTimer = null;
              }
              const oldWs = existing.ws;
              existing.ws = null;
              if (oldWs) {
                try {
                  oldWs.terminate();
                } catch {
                  // ignore
                }
              }

              peers.delete(activePeer.id);
              activePeer = existing;
              activePeer.ws = ws;
              activePeer.alive = true;
              activePeer.missedPongs = 0;
              activePeer.status = 'online';
              reattached = true;
              wasIntroduced = true;
              previousRoom = getActiveRoom(activePeer);
              break;
            }
          }
        }

        activePeer.clientId = incomingClientId;
        activePeer.displayName = sanitizeString(msg.displayName, 'Thiết bị mới', 40);
        activePeer.deviceType = sanitizeDeviceType(msg.deviceType);
        activePeer.os = sanitizeString(msg.os, 'Unknown', 32);
        activePeer.browser = sanitizeString(msg.browser, 'Browser', 32);
        activePeer.customRoom = sanitizeRoomCode(msg.room);
        activePeer.introduced = true;
        activePeer.status = 'online';

        const currentRoom = getActiveRoom(activePeer);

        if (wasIntroduced && previousRoom !== currentRoom) {
          broadcastToRoom(previousRoom, { type: 'peer-left', peerId: activePeer.id }, activePeer.id);
        }

        safeSend(ws, {
          type: 'welcome',
          selfId: activePeer.id,
          room: currentRoom,
          customRoom: activePeer.customRoom,
          peers: getRoomPeers(currentRoom, activePeer.id)
        });

        broadcastToRoom(
          currentRoom,
          {
            type:
              (wasIntroduced || reattached) && previousRoom === currentRoom
                ? 'peer-updated'
                : 'peer-joined',
            peer: toPublicPeer(activePeer)
          },
          activePeer.id
        );

        if (activePeer.queuedSignals.length > 0) {
          const queued = activePeer.queuedSignals.splice(0, activePeer.queuedSignals.length);
          for (const sig of queued) {
            safeSend(ws, sig);
          }
        }
        return;
      }

      if (!activePeer.introduced) return;

      if (type === 'refresh-peers') {
        activePeer.alive = true;
        activePeer.missedPongs = 0;
        const currentRoom = getActiveRoom(activePeer);
        safeSend(ws, {
          type: 'peers-sync',
          room: currentRoom,
          customRoom: activePeer.customRoom,
          peers: getRoomPeers(currentRoom, activePeer.id)
        });
        broadcastToRoom(
          currentRoom,
          {
            type: 'peer-updated',
            peer: toPublicPeer(activePeer)
          },
          activePeer.id
        );
        return;
      }

      if (type === 'update-profile') {
        activePeer.displayName = sanitizeString(msg.displayName, activePeer.displayName, 40);
        const room = getActiveRoom(activePeer);
        broadcastToRoom(
          room,
          {
            type: 'peer-updated',
            peer: toPublicPeer(activePeer)
          },
          activePeer.id
        );
        return;
      }

      if (type === 'join-room') {
        const nextRoomCode = sanitizeRoomCode(msg.room);
        if (!nextRoomCode) {
          safeSend(ws, { type: 'error', message: 'Invalid room code' });
          return;
        }
        if (activePeer.customRoom === nextRoomCode) {
          safeSend(ws, {
            type: 'room-changed',
            room: getActiveRoom(activePeer),
            customRoom: activePeer.customRoom,
            peers: getRoomPeers(getActiveRoom(activePeer), activePeer.id)
          });
          return;
        }

        leaveCurrentRoom(activePeer);
        activePeer.customRoom = nextRoomCode;
        const newRoom = getActiveRoom(activePeer);

        safeSend(ws, {
          type: 'room-changed',
          room: newRoom,
          customRoom: activePeer.customRoom,
          peers: getRoomPeers(newRoom, activePeer.id)
        });
        broadcastToRoom(
          newRoom,
          { type: 'peer-joined', peer: toPublicPeer(activePeer) },
          activePeer.id
        );
        return;
      }

      if (type === 'leave-room') {
        if (!activePeer.customRoom) return;
        leaveCurrentRoom(activePeer);
        activePeer.customRoom = null;
        const newRoom = getActiveRoom(activePeer);

        safeSend(ws, {
          type: 'room-changed',
          room: newRoom,
          customRoom: null,
          peers: getRoomPeers(newRoom, activePeer.id)
        });
        broadcastToRoom(
          newRoom,
          { type: 'peer-joined', peer: toPublicPeer(activePeer) },
          activePeer.id
        );
        return;
      }

      if (RELAYED_SIGNAL_TYPES.has(type)) {
        const targetId = msg.to;
        if (typeof targetId !== 'string') return;

        const target = peers.get(targetId);
        if (!target || !target.introduced) return;
        if (getActiveRoom(target) !== getActiveRoom(activePeer)) return;

        const forwarded: Record<string, unknown> = { ...msg, from: activePeer.id };
        if (safeSend(target.ws, forwarded)) {
          return;
        }

        if (target.status === 'away') {
          if (type === 'transfer-cancel' && typeof msg.transferId === 'string') {
            target.queuedSignals = target.queuedSignals.filter(
              (q) => !(q.type === 'transfer-offer' && q.transferId === msg.transferId)
            );
            return;
          }

          if (QUEUEABLE_AWAY_SIGNAL_TYPES.has(type)) {
            if (target.queuedSignals.length >= MAX_QUEUED_SIGNALS) {
              target.queuedSignals.shift();
            }
            target.queuedSignals.push(forwarded);
            safeSend(ws, {
              type: 'signal-queued',
              to: target.id,
              transferId: msg.transferId,
              id: msg.id
            });
          }
        }
      }
    });

    const handleDisconnect = () => {
      if (activePeer.ws !== ws) return;

      if (!activePeer.introduced || !activePeer.clientId || graceHoldMs <= 0) {
        expirePeer(activePeer);
        return;
      }

      activePeer.ws = null;
      activePeer.status = 'away';
      const currentRoom = getActiveRoom(activePeer);
      broadcastToRoom(
        currentRoom,
        {
          type: 'peer-updated',
          peer: toPublicPeer(activePeer)
        },
        activePeer.id
      );

      if (activePeer.disconnectTimer) {
        clearTimeout(activePeer.disconnectTimer);
      }
      const peerToExpire = activePeer;
      activePeer.disconnectTimer = setTimeout(() => {
        expirePeer(peerToExpire);
      }, graceHoldMs);
      activePeer.disconnectTimer.unref();
    };

    ws.on('close', handleDisconnect);
    ws.on('error', handleDisconnect);
  });

  return wss;
}

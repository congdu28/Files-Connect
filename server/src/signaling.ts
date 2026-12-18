import crypto from 'node:crypto';
import type http from 'node:http';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { getNetworkGroupKey, normalizeIp } from './network.js';

export type DeviceType = 'mobile' | 'tablet' | 'desktop';

export interface PublicPeerInfo {
  id: string;
  displayName: string;
  deviceType: DeviceType;
  os: string;
  browser: string;
}

interface ConnectedPeer extends PublicPeerInfo {
  ws: WebSocket;
  ip: string;
  clientId: string | null;
  defaultGroup: string;
  customRoom: string | null;
  alive: boolean;
  introduced: boolean;
}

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
    browser: peer.browser
  };
}

function safeSend(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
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

export function attachSignaling(server: http.Server): WebSocketServer {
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

  const heartbeat = setInterval(() => {
    for (const peer of peers.values()) {
      if (!peer.alive) {
        peer.ws.terminate();
        continue;
      }
      peer.alive = false;
      peer.ws.ping();
    }
  }, 30_000);
  heartbeat.unref();

  server.on('close', () => {
    clearInterval(heartbeat);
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

    const peer: ConnectedPeer = {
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
      alive: true,
      introduced: false
    };

    peers.set(peer.id, peer);

    ws.on('pong', () => {
      peer.alive = true;
    });

    ws.on('message', (data: RawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg.type;
      if (typeof type !== 'string') return;

      if (type === 'ping') {
        peer.alive = true;
        safeSend(ws, { type: 'pong', ts: Date.now() });
        return;
      }

      if (type === 'hello') {
        const wasIntroduced = peer.introduced;
        const previousRoom = getActiveRoom(peer);
        const incomingClientId =
          typeof msg.clientId === 'string' && msg.clientId.trim()
            ? msg.clientId.trim().slice(0, 64)
            : null;

        if (incomingClientId) {
          for (const existing of Array.from(peers.values())) {
            if (existing.id !== peer.id && existing.clientId === incomingClientId) {
              leaveCurrentRoom(existing);
              peers.delete(existing.id);
              try {
                existing.ws.terminate();
              } catch {
                // ignore
              }
            }
          }
        }

        peer.clientId = incomingClientId;
        peer.displayName = sanitizeString(msg.displayName, 'Thiết bị mới', 40);
        peer.deviceType = sanitizeDeviceType(msg.deviceType);
        peer.os = sanitizeString(msg.os, 'Unknown', 32);
        peer.browser = sanitizeString(msg.browser, 'Browser', 32);
        peer.customRoom = sanitizeRoomCode(msg.room);
        peer.introduced = true;

        const currentRoom = getActiveRoom(peer);

        if (wasIntroduced && previousRoom !== currentRoom) {
          broadcastToRoom(previousRoom, { type: 'peer-left', peerId: peer.id }, peer.id);
        }

        safeSend(ws, {
          type: 'welcome',
          selfId: peer.id,
          room: currentRoom,
          customRoom: peer.customRoom,
          peers: getRoomPeers(currentRoom, peer.id)
        });

        broadcastToRoom(
          currentRoom,
          {
            type: wasIntroduced && previousRoom === currentRoom ? 'peer-updated' : 'peer-joined',
            peer: toPublicPeer(peer)
          },
          peer.id
        );
        return;
      }

      if (!peer.introduced) return;

      if (type === 'refresh-peers') {
        peer.alive = true;
        const currentRoom = getActiveRoom(peer);
        safeSend(ws, {
          type: 'peers-sync',
          room: currentRoom,
          customRoom: peer.customRoom,
          peers: getRoomPeers(currentRoom, peer.id)
        });
        broadcastToRoom(
          currentRoom,
          {
            type: 'peer-joined',
            peer: toPublicPeer(peer)
          },
          peer.id
        );
        return;
      }

      if (type === 'update-profile') {
        peer.displayName = sanitizeString(msg.displayName, peer.displayName, 40);
        const room = getActiveRoom(peer);
        broadcastToRoom(
          room,
          {
            type: 'peer-updated',
            peer: toPublicPeer(peer)
          },
          peer.id
        );
        return;
      }

      if (type === 'join-room') {
        const nextRoomCode = sanitizeRoomCode(msg.room);
        if (!nextRoomCode) {
          safeSend(ws, { type: 'error', message: 'Invalid room code' });
          return;
        }
        if (peer.customRoom === nextRoomCode) {
          safeSend(ws, {
            type: 'room-changed',
            room: getActiveRoom(peer),
            customRoom: peer.customRoom,
            peers: getRoomPeers(getActiveRoom(peer), peer.id)
          });
          return;
        }

        leaveCurrentRoom(peer);
        peer.customRoom = nextRoomCode;
        const newRoom = getActiveRoom(peer);

        safeSend(ws, {
          type: 'room-changed',
          room: newRoom,
          customRoom: peer.customRoom,
          peers: getRoomPeers(newRoom, peer.id)
        });
        broadcastToRoom(newRoom, { type: 'peer-joined', peer: toPublicPeer(peer) }, peer.id);
        return;
      }

      if (type === 'leave-room') {
        if (!peer.customRoom) return;
        leaveCurrentRoom(peer);
        peer.customRoom = null;
        const newRoom = getActiveRoom(peer);

        safeSend(ws, {
          type: 'room-changed',
          room: newRoom,
          customRoom: null,
          peers: getRoomPeers(newRoom, peer.id)
        });
        broadcastToRoom(newRoom, { type: 'peer-joined', peer: toPublicPeer(peer) }, peer.id);
        return;
      }

      if (RELAYED_SIGNAL_TYPES.has(type)) {
        const targetId = msg.to;
        if (typeof targetId !== 'string') return;

        const target = peers.get(targetId);
        if (!target || !target.introduced) return;
        if (getActiveRoom(target) !== getActiveRoom(peer)) return;

        const forwarded: Record<string, unknown> = { ...msg, from: peer.id };
        safeSend(target.ws, forwarded);
      }
    });

    ws.on('close', () => {
      leaveCurrentRoom(peer);
      peers.delete(peer.id);
    });

    ws.on('error', () => {
      leaveCurrentRoom(peer);
      peers.delete(peer.id);
    });
  });

  return wss;
}

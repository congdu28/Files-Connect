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
  msgCount: number;
  msgWindowStart: number;
}

const DEFAULT_GRACE_HOLD_MS = 180_000;
const HEARTBEAT_INTERVAL_MS = 45_000;
const MAX_QUEUED_SIGNALS = 20;
const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const MAX_PEERS = 500;
const RATE_WINDOW_MS = 5_000;
const RATE_LIMIT_MAX = 80;
const RATE_ABUSE_CLOSE_LIMIT = 200;

const RELAYED_SIGNAL_TYPES = new Set([
  'transfer-offer',
  'transfer-accept',
  'transfer-reject',
  'transfer-cancel',
  'transfer-resume-request',
  'transfer-resume-ready',
  'transport-fallback',
  'rtc-offer',
  'rtc-answer',
  'rtc-ice',
  'text-offer',
  'text-ack'
]);

const QUEUEABLE_AWAY_SIGNAL_TYPES = new Set([
  'text-offer',
  'transfer-offer',
  'transfer-resume-request'
]);

const ROOM_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,23}$/;
const AUTO_ROOM_PREFIX = 'P';
const AUTO_ROOM_MIN = 100;
const AUTO_ROOM_MAX = 999;
const AUTO_ROOM_SPAN = AUTO_ROOM_MAX - AUTO_ROOM_MIN + 1;
const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{16,64}$/;
const TRANSFER_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const ALLOWED_WS_PATHS = new Set(['/ws', '/api/ws', '/api/index']);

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
  const cleaned = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-')
    .replace(/[^A-Z0-9_-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 24)
    .replace(/^[-_]+|[-_]+$/g, '');
  return ROOM_CODE_RE.test(cleaned) ? cleaned : null;
}

function sanitizeClientId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  return CLIENT_ID_RE.test(cleaned) ? cleaned : null;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeRelayedMessage(
  type: string,
  msg: Record<string, unknown>,
  senderId: string
): Record<string, unknown> | null {
  if (type === 'text-offer') {
    if (typeof msg.text !== 'string' || msg.text.length === 0 || msg.text.length > 50_000) {
      return null;
    }
    const id = sanitizeString(msg.id, '', 64);
    if (!id) return null;
    return {
      type,
      from: senderId,
      id,
      text: msg.text
    };
  }

  if (type === 'text-ack') {
    const id = sanitizeString(msg.id, '', 64);
    if (!id) return null;
    return {
      type,
      from: senderId,
      id
    };
  }

  if (typeof msg.transferId !== 'string' || !TRANSFER_ID_RE.test(msg.transferId)) {
    return null;
  }
  const transferId = msg.transferId;

  switch (type) {
    case 'transfer-offer': {
      if (!Array.isArray(msg.files) || msg.files.length === 0 || msg.files.length > 200) {
        return null;
      }
      const files: Array<{ name: string; size: number; type: string }> = [];
      for (const item of msg.files) {
        if (!isPlainObject(item)) return null;
        const size = Number(item.size);
        if (!Number.isFinite(size) || size < 0) return null;
        files.push({
          name: sanitizeString(item.name, 'file', 255),
          size: Math.floor(size),
          type: sanitizeString(item.type, 'application/octet-stream', 128)
        });
      }
      const preferredTransport = msg.preferredTransport === 'relay' ? 'relay' : 'auto';
      return {
        type,
        from: senderId,
        transferId,
        files,
        preferredTransport
      };
    }

    case 'transfer-accept':
    case 'transport-fallback': {
      const transport = msg.transport === 'relay' ? 'relay' : msg.transport === 'webrtc' ? 'webrtc' : null;
      if (!transport) return null;
      return {
        type,
        from: senderId,
        transferId,
        transport
      };
    }

    case 'transfer-reject':
    case 'transfer-cancel':
    case 'transfer-resume-request':
      return {
        type,
        from: senderId,
        transferId
      };

    case 'transfer-resume-ready': {
      const resumeIndex = Number(msg.resumeIndex);
      const resumeOffset = Number(msg.resumeOffset);
      if (
        !Number.isInteger(resumeIndex) ||
        resumeIndex < 0 ||
        resumeIndex >= 200 ||
        !Number.isFinite(resumeOffset) ||
        resumeOffset < 0
      ) {
        return null;
      }
      return {
        type,
        from: senderId,
        transferId,
        resumeIndex,
        resumeOffset: Math.floor(resumeOffset)
      };
    }

    case 'rtc-offer':
    case 'rtc-answer': {
      if (!isPlainObject(msg.sdp) || typeof msg.sdp.type !== 'string' || typeof msg.sdp.sdp !== 'string') {
        return null;
      }
      return {
        type,
        from: senderId,
        transferId,
        sdp: {
          type: msg.sdp.type,
          sdp: msg.sdp.sdp
        }
      };
    }

    case 'rtc-ice': {
      if (!isPlainObject(msg.candidate)) return null;
      return {
        type,
        from: senderId,
        transferId,
        candidate: msg.candidate
      };
    }

    default:
      return null;
  }
}

function pickFirstHeaderValue(header: string | string[] | undefined): string | undefined {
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
  const trustProxy = Boolean(process.env.VERCEL) || process.env.TRUST_PROXY === '1';
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES
  });
  const peers = new Map<string, ConnectedPeer>();
  let nextAutoRoomNumber = AUTO_ROOM_MIN;

  function allocateAutoRoom(excludeRoom: string | null): string | null {
    const activeRooms = new Set<string>();
    for (const peer of peers.values()) {
      if (peer.introduced && peer.customRoom) {
        activeRooms.add(peer.customRoom);
      }
    }

    for (let offset = 0; offset < AUTO_ROOM_SPAN; offset += 1) {
      const num = AUTO_ROOM_MIN + ((nextAutoRoomNumber - AUTO_ROOM_MIN + offset) % AUTO_ROOM_SPAN);
      const candidate = `${AUTO_ROOM_PREFIX}${num}`;
      if (candidate === excludeRoom || activeRooms.has(candidate)) {
        continue;
      }
      nextAutoRoomNumber = num >= AUTO_ROOM_MAX ? AUTO_ROOM_MIN : num + 1;
      return candidate;
    }

    return null;
  }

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

    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const expectedHost = (
        (trustProxy ? pickFirstHeaderValue(req.headers['x-forwarded-host']) : undefined) ??
        req.headers.host ??
        ''
      )
        .trim()
        .toLowerCase();

      let validOrigin = false;
      try {
        const originUrl = new URL(originHeader);
        validOrigin = Boolean(expectedHost) && originUrl.host.toLowerCase() === expectedHost;
      } catch {
        validOrigin = false;
      }

      if (!validOrigin) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    if (peers.size >= MAX_PEERS) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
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
    const staleWs = peer.ws;
    peer.ws = null;
    if (staleWs && staleWs.readyState === WebSocket.OPEN) {
      try {
        staleWs.close(4000, 'Session expired due to inactivity');
      } catch {
        // ignore
      }
    }
    if (peers.get(peer.id) === peer) {
      leaveCurrentRoom(peer);
      peers.delete(peer.id);
    }
  }

  function enterAwayState(peer: ConnectedPeer): void {
    if (!peer.introduced || !peer.clientId || graceHoldMs <= 0) {
      expirePeer(peer);
      return;
    }

    const changed = peer.status !== 'away';
    peer.status = 'away';

    if (changed) {
      broadcastToRoom(
        getActiveRoom(peer),
        {
          type: 'peer-updated',
          peer: toPublicPeer(peer)
        },
        peer.id
      );
    }

    if (!peer.disconnectTimer) {
      const peerToExpire = peer;
      peer.disconnectTimer = setTimeout(() => {
        expirePeer(peerToExpire);
      }, graceHoldMs);
      peer.disconnectTimer.unref();
    }
  }

  function refreshAwayTimer(peer: ConnectedPeer): void {
    if (peer.status !== 'away' || !peer.disconnectTimer || graceHoldMs <= 0) {
      return;
    }
    clearTimeout(peer.disconnectTimer);
    const peerToExpire = peer;
    peer.disconnectTimer = setTimeout(() => {
      expirePeer(peerToExpire);
    }, graceHoldMs);
    peer.disconnectTimer.unref();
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
    const rawIp = trustProxy
      ? (pickFirstHeaderValue(req.headers['x-vercel-forwarded-for']) ??
          pickFirstHeaderValue(req.headers['x-forwarded-for']) ??
          req.socket.remoteAddress)
      : req.socket.remoteAddress;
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
      queuedSignals: [],
      msgCount: 0,
      msgWindowStart: Date.now()
    };

    peers.set(activePeer.id, activePeer);

    ws.on('pong', () => {
      if (activePeer.ws !== ws) return;
      activePeer.alive = true;
      activePeer.missedPongs = 0;
    });

    ws.on('message', (data: RawData) => {
      if (activePeer.ws !== ws || peers.get(activePeer.id) !== activePeer) return;

      const now = Date.now();
      if (now - activePeer.msgWindowStart >= RATE_WINDOW_MS) {
        activePeer.msgWindowStart = now;
        activePeer.msgCount = 1;
      } else {
        activePeer.msgCount += 1;
        if (activePeer.msgCount > RATE_ABUSE_CLOSE_LIMIT) {
          ws.close(1008, 'Rate limit exceeded');
          return;
        }
        if (activePeer.msgCount > RATE_LIMIT_MAX) {
          return;
        }
      }

      let msg: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(data.toString());
        if (!isPlainObject(parsed)) return;
        msg = parsed;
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
        const incomingClientId = sanitizeClientId(msg.clientId);
        const incomingRoom = sanitizeRoomCode(msg.room);
        const incomingStatus: PeerConnectionStatus = msg.status === 'away' ? 'away' : 'online';

        let reattached = false;
        let previousRoom = getActiveRoom(activePeer);
        let wasIntroduced = activePeer.introduced;

        if (incomingClientId) {
          for (const existing of Array.from(peers.values())) {
            const sameScope =
              existing.defaultGroup === defaultGroup ||
              (existing.customRoom !== null && existing.customRoom === incomingRoom);

            if (
              existing.introduced &&
              existing.id !== activePeer.id &&
              existing.clientId === incomingClientId &&
              sameScope
            ) {
              if (incomingStatus === 'online' && existing.disconnectTimer) {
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
              activePeer.ip = ip;
              activePeer.defaultGroup = defaultGroup;
              activePeer.alive = true;
              activePeer.missedPongs = 0;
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
        activePeer.customRoom = incomingRoom;
        activePeer.introduced = true;
        activePeer.status = incomingStatus;

        if (incomingStatus === 'online') {
          if (activePeer.disconnectTimer) {
            clearTimeout(activePeer.disconnectTimer);
            activePeer.disconnectTimer = null;
          }
        } else if (graceHoldMs > 0 && activePeer.clientId && !activePeer.disconnectTimer) {
          const peerToExpire = activePeer;
          activePeer.disconnectTimer = setTimeout(() => {
            expirePeer(peerToExpire);
          }, graceHoldMs);
          activePeer.disconnectTimer.unref();
        }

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

        if (incomingStatus === 'online' && activePeer.queuedSignals.length > 0) {
          const queued = activePeer.queuedSignals.splice(0, activePeer.queuedSignals.length);
          for (const sig of queued) {
            safeSend(ws, sig);
          }
        }
        return;
      }

      if (!activePeer.introduced) return;

      if (type === 'presence') {
        if (msg.status === 'away') {
          enterAwayState(activePeer);
          return;
        }
        if (msg.status === 'online') {
          if (activePeer.disconnectTimer) {
            clearTimeout(activePeer.disconnectTimer);
            activePeer.disconnectTimer = null;
          }
          activePeer.alive = true;
          activePeer.missedPongs = 0;
          const currentRoom = getActiveRoom(activePeer);

          if (activePeer.status !== 'online') {
            activePeer.status = 'online';
            broadcastToRoom(
              currentRoom,
              {
                type: 'peer-updated',
                peer: toPublicPeer(activePeer)
              },
              activePeer.id
            );
          }

          safeSend(ws, {
            type: 'peers-sync',
            room: currentRoom,
            customRoom: activePeer.customRoom,
            peers: getRoomPeers(currentRoom, activePeer.id)
          });

          if (activePeer.queuedSignals.length > 0) {
            const queued = activePeer.queuedSignals.splice(0, activePeer.queuedSignals.length);
            for (const sig of queued) {
              safeSend(ws, sig);
            }
          }
        }
        return;
      }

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
          safeSend(ws, { type: 'error', message: 'Mã phòng không hợp lệ' });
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

      if (type === 'create-auto-room') {
        const nextRoomCode = allocateAutoRoom(activePeer.customRoom);
        if (!nextRoomCode) {
          safeSend(ws, {
            type: 'error',
            message: 'Hiện không còn mã phòng trống, vui lòng tự nhập tên phòng'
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

        const forwarded = sanitizeRelayedMessage(type, msg, activePeer.id);
        if (!forwarded) return;

        refreshAwayTimer(activePeer);
        refreshAwayTimer(target);

        if (safeSend(target.ws, forwarded)) {
          return;
        }

        if (target.status === 'away') {
          if (type === 'transfer-cancel' && typeof forwarded.transferId === 'string') {
            target.queuedSignals = target.queuedSignals.filter(
              (q) =>
                !(
                  (q.type === 'transfer-offer' || q.type === 'transfer-resume-request') &&
                  q.transferId === forwarded.transferId
                )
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
              transferId: forwarded.transferId,
              id: forwarded.id
            });
          }
        }
      }
    });

    const handleDisconnect = () => {
      if (activePeer.ws !== ws) return;
      activePeer.ws = null;
      enterAwayState(activePeer);
    };

    ws.on('close', handleDisconnect);
    ws.on('error', handleDisconnect);
  });

  return wss;
}

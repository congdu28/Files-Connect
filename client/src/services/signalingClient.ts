import type { DeviceType, ServerSignalMessage } from '../types';
import { generateId } from '../utils/device';
import { normalizeRoomName } from '../utils/format';

export interface HelloProfile {
  displayName: string;
  deviceType: DeviceType;
  os: string;
  browser: string;
  room?: string | null;
}

type SignalListener = (msg: ServerSignalMessage) => void;
type StatusListener = (connected: boolean) => void;

const CLIENT_ID_SESSION_KEY = 'files_connect_client_id';
const HEARTBEAT_INTERVAL_MS = 25_000;
const HEARTBEAT_PONG_TIMEOUT_MS = 5_000;
const EMPTY_SYNC_INTERVAL_MS = 15_000;
const DISCONNECT_GRACE_MS = 3_000;

function getOrCreateClientId(): string {
  try {
    const existing = sessionStorage.getItem(CLIENT_ID_SESSION_KEY);
    if (existing && /^[a-zA-Z0-9_-]{16,64}$/.test(existing.trim())) {
      return existing.trim();
    }
    const created = generateId(16);
    sessionStorage.setItem(CLIENT_ID_SESSION_KEY, created);
    return created;
  } catch {
    return generateId(16);
  }
}

export class SignalingClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private pongTimeoutTimer: number | null = null;
  private emptySyncTimer: number | null = null;
  private disconnectGraceTimer: number | null = null;
  private lastResumeCheckAt = 0;
  private currentPresence: 'online' | 'away' = 'online';
  private backoffMs = 500;
  private disposed = false;
  private profile: HelloProfile;
  private readonly clientId: string;
  private peerIds = new Set<string>();
  private messageListeners = new Set<SignalListener>();
  private statusListeners = new Set<StatusListener>();
  private readonly handleVisibilityOrOnline: () => void;
  private readonly handlePageHide: () => void;

  constructor(initialProfile: HelloProfile) {
    this.profile = initialProfile;
    this.clientId = getOrCreateClientId();
    this.currentPresence =
      typeof document !== 'undefined' && document.visibilityState === 'hidden' ? 'away' : 'online';

    this.handlePageHide = () => {
      if (this.disposed) return;
      this.syncPresence('away');
      this.stopHeartbeat();
      if (this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
    };

    this.handleVisibilityOrOnline = () => {
      if (this.disposed) return;
      if (document.visibilityState === 'hidden') {
        // Tell peers we're on a 3-minute away hold and pause background timers
        this.syncPresence('away');
        this.stopHeartbeat();
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        return;
      }

      if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.backoffMs = 400;
        this.connect();
      } else if (this.ws.readyState === WebSocket.OPEN) {
        this.startHeartbeat();
        if (this.currentPresence !== 'online') {
          this.syncPresence('online');
        }
        const now = Date.now();
        if (now - this.lastResumeCheckAt >= 1000) {
          this.lastResumeCheckAt = now;
          this.send({ type: 'refresh-peers' });
          this.sendPing(2500);
        }
      }
    };

    document.addEventListener('visibilitychange', this.handleVisibilityOrOnline);
    window.addEventListener('focus', this.handleVisibilityOrOnline);
    window.addEventListener('online', this.handleVisibilityOrOnline);
    window.addEventListener('pageshow', this.handleVisibilityOrOnline);
    window.addEventListener('pagehide', this.handlePageHide);
  }

  connect(): void {
    if (this.disposed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.backoffMs = 500;
      this.clearDisconnectGrace();
      this.emitStatus(true);
      const status = document.visibilityState === 'hidden' ? 'away' : 'online';
      this.currentPresence = status;
      this.send({
        type: 'hello',
        clientId: this.clientId,
        status,
        ...this.profile
      });
      if (status === 'online') {
        this.startHeartbeat();
      }
    });

    ws.addEventListener('message', (event) => {
      if (this.ws !== ws) return;
      try {
        const msg = JSON.parse(String(event.data)) as ServerSignalMessage;
        if (msg.type === 'pong') {
          this.clearPongTimeout();
          return;
        }
        if (msg.type === 'welcome' || msg.type === 'room-changed' || msg.type === 'peers-sync') {
          this.peerIds = new Set(msg.peers.map((p) => p.id));
          this.profile = { ...this.profile, room: msg.customRoom };
        } else if (msg.type === 'peer-joined') {
          this.peerIds.add(msg.peer.id);
        } else if (msg.type === 'peer-left') {
          this.peerIds.delete(msg.peerId);
        }
        for (const listener of this.messageListeners) {
          listener(msg);
        }
      } catch {
        // ignore malformed packets
      }
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.stopHeartbeat();
      this.ws = null;
      if (this.disconnectGraceTimer === null && !this.disposed) {
        this.disconnectGraceTimer = window.setTimeout(() => {
          this.disconnectGraceTimer = null;
          this.emitStatus(false);
        }, DISCONNECT_GRACE_MS);
      }
      if (document.visibilityState !== 'hidden') {
        this.scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      ws.close();
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      this.sendPing(HEARTBEAT_PONG_TIMEOUT_MS);
    }, HEARTBEAT_INTERVAL_MS);

    this.emptySyncTimer = window.setInterval(() => {
      if (
        this.disposed ||
        document.visibilityState === 'hidden' ||
        !this.ws ||
        this.ws.readyState !== WebSocket.OPEN ||
        this.peerIds.size > 0
      ) {
        return;
      }
      this.send({ type: 'refresh-peers' });
    }, EMPTY_SYNC_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.emptySyncTimer !== null) {
      window.clearInterval(this.emptySyncTimer);
      this.emptySyncTimer = null;
    }
    this.clearPongTimeout();
  }

  private syncPresence(next: 'online' | 'away'): void {
    this.currentPresence = next;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({ type: 'presence', status: next });
    }
  }

  private clearDisconnectGrace(): void {
    if (this.disconnectGraceTimer !== null) {
      window.clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
  }

  private clearPongTimeout(): void {
    if (this.pongTimeoutTimer !== null) {
      window.clearTimeout(this.pongTimeoutTimer);
      this.pongTimeoutTimer = null;
    }
  }

  private sendPing(deadlineMs: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.pongTimeoutTimer !== null) return;

    this.send({ type: 'ping' });
    this.pongTimeoutTimer = window.setTimeout(() => {
      this.pongTimeoutTimer = null;
      const deadWs = this.ws;
      if (!deadWs) return;
      this.ws = null;
      this.stopHeartbeat();
      try {
        deadWs.close();
      } catch {
        // ignore
      }
      if (!this.disposed && document.visibilityState !== 'hidden') {
        this.backoffMs = 300;
        this.connect();
      }
    }, deadlineMs);
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 1.5, 6000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  updateProfile(next: Partial<HelloProfile>): void {
    this.profile = { ...this.profile, ...next };
    if (next.displayName !== undefined) {
      this.send({ type: 'update-profile', displayName: this.profile.displayName });
    }
  }

  joinRoom(roomCode: string): void {
    const clean = normalizeRoomName(roomCode);
    this.profile = { ...this.profile, room: clean };
    this.send({ type: 'join-room', room: clean });
  }

  createAutoRoom(): boolean {
    return this.send({ type: 'create-auto-room' });
  }

  leaveRoom(): void {
    this.profile = { ...this.profile, room: null };
    this.send({ type: 'leave-room' });
  }

  rescan(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.backoffMs = 300;
      this.connect();
      return;
    }

    if (this.currentPresence !== 'online') {
      this.syncPresence('online');
    }
    this.send({ type: 'refresh-peers' });
    this.sendPing(2500);
  }

  send(payload: Record<string, unknown>): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  onMessage(listener: SignalListener): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private emitStatus(connected: boolean): void {
    for (const listener of this.statusListeners) {
      listener(connected);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopHeartbeat();
    this.clearDisconnectGrace();
    document.removeEventListener('visibilitychange', this.handleVisibilityOrOnline);
    window.removeEventListener('focus', this.handleVisibilityOrOnline);
    window.removeEventListener('online', this.handleVisibilityOrOnline);
    window.removeEventListener('pageshow', this.handleVisibilityOrOnline);
    window.removeEventListener('pagehide', this.handlePageHide);
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
